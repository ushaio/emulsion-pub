/**
 * 外部 CLI Agent 的 zine 场景桥。
 *
 * 链路：CLI 的 MCP 客户端 → `emulsion --zine-mcp`（stdio，见 services/zine_mcp.go）
 * → 应用回环 HTTP → 这里（前端）→ 编辑器宿主。
 *
 * 为什么工具执行必须落在前端：zine 项目、当前跨页、授权与撤销栈都在编辑器里，只有
 * 在前端执行才能复用同一条宿主校验管线（authorization → simulate → commit），也才能
 * 让外部 Agent 的改动和内置直改一样成为一个可撤销的改动集。
 *
 * 这里不规定 Agent 的步骤：它读快照、自己决定改什么、提交一个批次。桥只负责「读得
 * 到、改得进、改坏了能撤」。
 */
import {
  createEditorAgentTaskId,
  editorAiMessageMetadataSchema,
  runDirectEditAgentWithRuntime,
  type DeepReadonly,
  type DirectEditAgentRuntime,
  type EditorAiMessageMetadata,
  type ZineDocumentSnapshot,
} from '@mo-gallery/ai-agent'
import { Events } from '@wailsio/runtime'

import { appendLocalEditorAiMessage } from '@/lib/api/editor-ai-local'
import { CompleteZineMCPCall, CreateEditorAiConversation, GetEditorAiConversations } from '@/lib/api/editor-ai-bridge'
import type { EditorAiConversationDto, EditorAiMessageDto } from '@/lib/api/types'
import { useZineStore } from '@/store/zine'

import { createZineDirectEditHost } from './direct-edit-host'
import { publishZineExternalChangeSet, registerZineTaskHost } from './task-registry'
import {
  ZINE_MCP_OPERATIONS_GUIDE,
  ZINE_MCP_OPERATION_TYPES,
} from './mcp-guide'

export const ZINE_MCP_REQUEST_EVENT = 'zine:mcp:request'

const TOOL_READ_SPREAD = 'zine_read_spread'
const TOOL_OPERATIONS_GUIDE = 'zine_operations_guide'
const TOOL_SUBMIT_OPERATIONS = 'zine_submit_operations'

/** Go 侧发来的一次工具调用。 */
export interface ZineMcpCall {
  id: string
  tool: string
  arguments?: Record<string, unknown> | null
}

/** 回给 Agent 的信封：ok=false 会被 stdio 桥翻成 MCP 的 isError。 */
export type ZineMcpEnvelope = { ok: true; result: unknown } | { ok: false; error: string }

/** 一次提交里允许的操作数/摘要行上限与 Go 侧文档、shared schema 保持一致。 */
const MAX_SUBMITTED_OPERATIONS = 500
const MAX_SUBMITTED_SUMMARY_LINES = 100
const MAX_SUBMITTED_SUMMARY_LENGTH = 4000

function encode(envelope: ZineMcpEnvelope): string {
  return JSON.stringify(envelope)
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return fallback
}

/**
 * 当前打开的 zine 目标。外部 Agent 只能作用在用户眼前那一个跨页上：没有打开项目就
 * 没有可读可写的东西，也没有可对齐 { projectId, spreadId } 的授权。
 */
function currentTarget() {
  const state = useZineStore.getState()
  const project = state.project
  if (!project || !state.activeSpreadId) return null
  return { project, projectId: project.id, spreadId: state.activeSpreadId }
}

/**
 * 快照里的图片二进制对文本型 MCP 工具没有用（外部 CLI 读不了图，字节也会把工具结果
 * 撑爆），因此只回结构：几何、文字、以及素材的元数据与 id。
 */
function stripImageBinaries(snapshot: DeepReadonly<ZineDocumentSnapshot>) {
  const spread = (value: DeepReadonly<ZineDocumentSnapshot['currentSpread']>) => ({
    spreadId: value.spreadId,
    index: value.index,
    structure: value.structure,
    summary: value.summary,
  })
  const omittedImages = (snapshot.currentSpread.preview ? 1 : 0)
    + snapshot.adjacentSpreads.filter(item => item.preview).length
    + snapshot.assetCandidates.filter(item => item.thumbnail).length
  return {
    capability: snapshot.capability,
    projectId: snapshot.projectId,
    targetSpreadId: snapshot.targetSpreadId,
    project: snapshot.project,
    currentSpread: spread(snapshot.currentSpread),
    adjacentSpreads: snapshot.adjacentSpreads.map(spread),
    assetCandidates: snapshot.assetCandidates.map(item => ({
      assetId: item.assetId,
      metadata: item.metadata,
    })),
    revision: snapshot.revision,
    // 让 Agent 知道它拿到的是结构而不是像素，别把它们当成「我看过图了」。
    omittedImageBinaries: omittedImages,
  }
}

function readSpread() {
  const target = currentTarget()
  if (!target) {
    return { ok: false as const, error: 'zine 编辑器当前没有打开项目或跨页；请让用户打开项目后再试。' }
  }
  const host = createZineDirectEditHost(target.projectId, target.spreadId)
  return host.captureSnapshot().then(snapshot => ({
    ok: true as const,
    result: stripImageBinaries(snapshot),
  })).catch((error: unknown) => ({
    ok: false as const,
    error: errorMessage(error, '读取 zine 跨页失败'),
  }))
}

/** 提交参数校验：宿主还会再校验一次，这里只是尽早给出人类可读的错误。 */
function parseSubmission(value: Record<string, unknown> | null | undefined) {
  const baseRevision = typeof value?.baseRevision === 'string' ? value.baseRevision.trim() : ''
  if (!baseRevision) return { ok: false as const, error: '缺少 baseRevision：请先调用 zine_read_spread。' }
  const operations = Array.isArray(value?.operations) ? value.operations : null
  if (!operations || operations.length === 0) {
    return { ok: false as const, error: 'operations 必须是非空数组。' }
  }
  if (operations.length > MAX_SUBMITTED_OPERATIONS) {
    return { ok: false as const, error: `operations 超过上限 ${MAX_SUBMITTED_OPERATIONS}。` }
  }
  if (operations.some(operation => !operation || typeof operation !== 'object' || Array.isArray(operation))) {
    return { ok: false as const, error: 'operations 里每一项都必须是操作对象。' }
  }
  const rawSummary = Array.isArray(value?.summary) ? value.summary : []
  if (rawSummary.length > MAX_SUBMITTED_SUMMARY_LINES) {
    return { ok: false as const, error: `summary 超过上限 ${MAX_SUBMITTED_SUMMARY_LINES} 行。` }
  }
  const summary = rawSummary
    .filter((line): line is string => typeof line === 'string')
    .map(line => line.trim().slice(0, MAX_SUBMITTED_SUMMARY_LENGTH))
    .filter(Boolean)
  if (summary.length !== rawSummary.length) {
    return { ok: false as const, error: 'summary 只能是字符串行。' }
  }
  return { ok: true as const, value: { baseRevision, operations, summary } }
}

/**
 * 把外部 Agent 提交的批次装成一个只产出一次 `operation_batch_created` 的 runtime，
 * 交给共享编排层。这样 authorization 校验、模拟、提交、改动集与撤销全部复用同一条
 * 生产管线，而不是在这里再写一份。
 */
function createSubmittedBatchRuntime(input: {
  baseRevision: string
  operations: readonly unknown[]
  summary: readonly string[]
}): DirectEditAgentRuntime<ZineDocumentSnapshot> {
  return {
    run: async function* (task) {
      yield {
        type: 'operation_batch_created',
        batch: {
          taskId: task.id,
          capability: 'zine',
          baseRevision: input.baseRevision,
          target: { documentId: task.snapshot.projectId, spreadId: task.snapshot.targetSpreadId },
          operations: input.operations,
          summary: input.summary,
        },
      } as never
    },
  } as DirectEditAgentRuntime<ZineDocumentSnapshot>
}

/**
 * 把这次外部改动写成设计助手会话里的一条消息：用户因此能在同一处看到改动集卡片，
 * 也能像内建直改那样整批撤销/重做。写完后把结果播给打开着的设计助手面板（见
 * zine-task-registry 的 publishZineExternalChangeSet），否则用户只能重开面板才看得到
 * ——而改动集卡片正是唯一能整批撤销的入口。
 */
async function recordChangeSetMessage(
  projectId: string,
  metadata: EditorAiMessageMetadata,
  content: string,
): Promise<void> {
  const scopeId = `zine:${projectId}`
  const conversations = await GetEditorAiConversations(scopeId).catch(() => [])
  // 设计助手打开项目时就会建好一条会话，所以最近更新的那条通常就是用户眼前那条；
  // 万一没有（例如面板从未打开），补建一条，改动仍要留下可撤销的记录。
  let conversation: EditorAiConversationDto | null = conversations?.[0] ?? null
  if (!conversation) {
    conversation = await CreateEditorAiConversation({ scopeId, title: '外部 Agent' }).catch(() => null)
  }
  if (!conversation?.id) return
  const parsed = editorAiMessageMetadataSchema.safeParse(metadata)
  const message = await appendLocalEditorAiMessage(conversation.id, {
    role: 'assistant',
    content,
    status: 'completed',
    model: 'external-agent',
    ...(parsed.success ? { metadata: parsed.data } : {}),
  }).catch(() => null)
  if (!message) return
  publishZineExternalChangeSet({
    conversationId: conversation.id,
    conversation,
    message,
  })
}

async function submitOperations(value: Record<string, unknown> | null | undefined) {
  const parsed = parseSubmission(value)
  if (!parsed.ok) return { ok: false as const, error: parsed.error }
  const target = currentTarget()
  if (!target) {
    return { ok: false as const, error: 'zine 编辑器当前没有打开项目或跨页；请让用户打开项目后再试。' }
  }

  const host = createZineDirectEditHost(target.projectId, target.spreadId)
  const taskId = createEditorAgentTaskId()
  registerZineTaskHost(taskId, host)
  try {
    const result = await runDirectEditAgentWithRuntime({
      // 这一轮没有模型调用：批次由外部 Agent 自己产生，endpoint 只是协议占位。
      endpoint: { baseURL: '' },
      model: 'external-agent',
      instruction: parsed.value.summary.join('; ') || '外部 Agent 提交的改动',
      taskType: 'instruction',
      host,
      modelCapabilities: { vision: false, structuredOutput: true, toolCalling: true },
      authorization: {
        // 删除仍未授权：让 Agent 自己删元素是用户没同意过的破坏性动作。
        allowDelete: false,
        deleteTargetIds: [],
        targetSpreadId: target.spreadId,
        projectAssetIds: target.project.assets.map(asset => asset.id),
      },
      taskId,
    }, createSubmittedBatchRuntime(parsed.value))

    if (result.mode !== 'direct_edit') {
      return { ok: false as const, error: '批次没有被应用：宿主要求提交操作而不是建议文本。' }
    }
    const metadata = editorAiMessageMetadataSchema.parse({
      type: 'editor_ai_task',
      task: result.metadata,
    })
    const summaryText = result.metadata.summary.join('\n') || '外部 Agent 提交了改动集'
    void recordChangeSetMessage(target.projectId, metadata, summaryText)
    return {
      ok: true as const,
      result: {
        applied: true,
        summary: [...result.metadata.summary],
        resultRevision: result.metadata.resultRevision,
        changeEntries: result.metadata.changeSet.entries.length,
        warningCodes: [...result.metadata.warningCodes],
      },
    }
  } catch (error: unknown) {
    return { ok: false as const, error: errorMessage(error, '提交操作批次失败') }
  }
}

async function handleCall(call: ZineMcpCall): Promise<ZineMcpEnvelope> {
  switch (call.tool) {
    case TOOL_OPERATIONS_GUIDE:
      return {
        ok: true,
        result: { guide: ZINE_MCP_OPERATIONS_GUIDE, operationTypes: [...ZINE_MCP_OPERATION_TYPES] },
      }
    case TOOL_READ_SPREAD:
      return await readSpread()
    case TOOL_SUBMIT_OPERATIONS:
      return await submitOperations(call.arguments)
    default:
      return { ok: false, error: `未知的 zine 工具：${call.tool}` }
  }
}

/**
 * 内建模型直接执行同一个工具。
 *
 * 外部 CLI 走「stdio → 回环 HTTP → 事件」那条链路，内建模型没有事件可等，所以这里
 * 把同一个执行体直接暴露出来。两边共用一套校验与提交管线，换 Agent 不会换行为。
 */
export async function executeZineMcpTool(
  tool: string,
  args?: Record<string, unknown> | null,
): Promise<ZineMcpEnvelope> {
  return await handleCall({ id: 'builtin', tool, arguments: args ?? null })
}

/** 当前是否有一个可读写的影集目标（项目 + 跨页）。 */
export function hasZineTarget(): boolean {
  return currentTarget() !== null
}

/** 当前目标项目的可读名称，供提示词说明「改的是哪一个」。 */
export function currentZineTargetLabel(): string {
  const target = currentTarget()
  if (!target) return ''
  return target.project.title?.trim() || target.project.id
}

/**
 * 注册桥。返回取消订阅函数；应用启动时注册一次即可（与编辑器自动化桥同样的做法）。
 */
export function initializeZineMcpBridge(): () => void {
  return Events.On(ZINE_MCP_REQUEST_EVENT, (event: { data?: ZineMcpCall } | ZineMcpCall) => {
    const call = (event as { data?: ZineMcpCall })?.data ?? (event as ZineMcpCall)
    if (!call?.id) return
    void handleCall({ id: call.id, tool: call.tool, arguments: call.arguments ?? null })
      .then(envelope => CompleteZineMCPCall(call.id, encode(envelope)))
      .catch(error => CompleteZineMCPCall(call.id, encode({ ok: false, error: errorMessage(error, 'zine 工具执行失败') })))
  })
}
