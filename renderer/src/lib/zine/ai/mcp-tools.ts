/**
 * zine 场景的工具执行体。
 *
 * 从 `mcp-bridge.ts` 里拆出来的原因：桥只该做搬运，工具逻辑属于执行面。拆开之后，
 * 三种消费者共用同一份实现：外部 CLI Agent（事件 → 注册表）、内建模型（直接调
 * `executeZineMcpTool`）、以及注册表的自检对账。
 *
 * 为什么工具执行必须落在前端：zine 项目、当前跨页、授权与撤销栈都在编辑器里，只有
 * 在前端执行才能复用同一条宿主校验管线（authorization → simulate → commit），也才能
 * 让外部 Agent 的改动和内置直改一样成为一个可撤销的改动集。
 *
 * 这里不规定 Agent 的步骤：它读快照、自己决定改什么、提交一个批次。执行体只负责
 * 「读得到、改得进、改坏了能撤」。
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

import { useZineStore } from '@/store/zine'

import { createZineDirectEditHost } from './direct-edit-host'
import { publishZineExternalChangeSet, registerZineTaskHost } from './task-registry'
import { ZINE_MCP_OPERATIONS_GUIDE, ZINE_MCP_OPERATION_TYPES } from './mcp-guide'
import type { ZineAgentTarget } from './request-target'

export const ZINE_TOOL_READ_SPREAD = 'zine_read_spread'
export const ZINE_TOOL_OPERATIONS_GUIDE = 'zine_operations_guide'
export const ZINE_TOOL_SUBMIT_OPERATIONS = 'zine_submit_operations'

export type ZineToolName =
  | typeof ZINE_TOOL_READ_SPREAD
  | typeof ZINE_TOOL_OPERATIONS_GUIDE
  | typeof ZINE_TOOL_SUBMIT_OPERATIONS

/** 回给 Agent 的信封：ok=false 会被 stdio 桥翻成 MCP 的 isError。 */
export type ZineMcpEnvelope = { ok: true; result: unknown } | { ok: false; error: string }

/** 一次提交里允许的操作数/摘要行上限与 Go 侧文档、shared schema 保持一致。 */
const MAX_SUBMITTED_OPERATIONS = 500
const MAX_SUBMITTED_SUMMARY_LINES = 100
const MAX_SUBMITTED_SUMMARY_LENGTH = 4000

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

function requestTarget(target?: ZineAgentTarget) {
  if (!target) throw new Error('没有运行中的影集请求；请在 AI 面板重新发送请求。')
  target.assertCurrent()
  return { projectId: target.projectId!, spreadId: target.spreadId!, assertCurrent: target.assertCurrent }
}

async function readSpread(request?: ZineAgentTarget): Promise<ZineMcpEnvelope> {
  try {
    const target = requestTarget(request)
    const host = createZineDirectEditHost(target.projectId, target.spreadId, target.assertCurrent)
    const snapshot = await host.captureSnapshot()
    target.assertCurrent()
    return { ok: true, result: stripImageBinaries(snapshot) }
  } catch (error) {
    return { ok: false, error: errorMessage(error, '读取 zine 跨页失败') }
  }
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

async function recordChangeSetMessage(
  conversationId: string,
  metadata: EditorAiMessageMetadata,
  content: string,
): Promise<void> {
  const { appendLocalEditorAiMessage } = await import('@/lib/api/editor-ai-local')
  const message = await appendLocalEditorAiMessage(conversationId, {
    role: 'assistant',
    content,
    status: 'completed',
    metadata,
  })
  publishZineExternalChangeSet({
    conversationId,
    message,
  })
}

async function submitOperations(value: Record<string, unknown> | null | undefined, conversationId?: string | null, request?: ZineAgentTarget): Promise<ZineMcpEnvelope> {
  if (!conversationId || conversationId.startsWith('temp-')) {
    return { ok: false, error: '没有已发送消息的 AI 会话，无法保存改动集；请先在 AI 面板发起请求。' }
  }
  const parsed = parseSubmission(value)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  try {
    const target = requestTarget(request)
    const project = useZineStore.getState().project!
    const host = createZineDirectEditHost(target.projectId, target.spreadId, target.assertCurrent)
    const taskId = createEditorAgentTaskId()
    registerZineTaskHost(taskId, host)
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
        projectAssetIds: project.assets.map(asset => asset.id),
      },
      taskId,
    }, createSubmittedBatchRuntime(parsed.value))

    if (result.mode !== 'direct_edit') {
      return { ok: false, error: '批次没有被应用：宿主要求提交操作而不是建议文本。' }
    }
    const metadata = editorAiMessageMetadataSchema.parse({
      type: 'editor_ai_task',
      task: result.metadata,
    })
    const summaryText = result.metadata.summary.join('\n') || '外部 Agent 提交了改动集'
    let recordError: string | undefined
    try {
      await recordChangeSetMessage(conversationId, metadata, summaryText)
    } catch (error) {
      recordError = `改动已应用，但保存改动集消息失败：${errorMessage(error, '未知错误')}。请勿重复提交，可用编辑器撤销。`
    }
    return {
      ok: true,
      result: {
        applied: true,
        ...(recordError ? { recordError } : {}),
        summary: [...result.metadata.summary],
        resultRevision: result.metadata.resultRevision,
        changeEntries: result.metadata.changeSet.entries.length,
        warningCodes: [...result.metadata.warningCodes],
      },
    }
  } catch (error) {
    return { ok: false, error: errorMessage(error, '提交操作批次失败') }
  }
}

/** 工具名 → 执行体。注册表按它登记，未知名字落到可读失败。 */
export const ZINE_TOOL_HANDLERS: Record<
  ZineToolName,
  (args: Record<string, unknown> | null, conversationId?: string | null, target?: ZineAgentTarget) => Promise<ZineMcpEnvelope>
> = {
  [ZINE_TOOL_OPERATIONS_GUIDE]: async () => ({
    ok: true,
    result: { guide: ZINE_MCP_OPERATIONS_GUIDE, operationTypes: [...ZINE_MCP_OPERATION_TYPES] },
  }),
  [ZINE_TOOL_READ_SPREAD]: async (_args, _conversationId, target) => await readSpread(target),
  [ZINE_TOOL_SUBMIT_OPERATIONS]: async (args, conversationId, target) => await submitOperations(args, conversationId, target),
}

/** 执行一次 zine 工具，返回信封（外部桥再 encode 成字符串）。 */
export async function executeZineTool(
  tool: string,
  args?: Record<string, unknown> | null,
  conversationId?: string | null,
  target?: ZineAgentTarget,
): Promise<ZineMcpEnvelope> {
  const handler = (ZINE_TOOL_HANDLERS as Record<
    string,
    ((args: Record<string, unknown> | null, conversationId?: string | null, target?: ZineAgentTarget) => Promise<ZineMcpEnvelope>) | undefined
  >)[tool]
  if (!handler) return { ok: false, error: `未知的 zine 工具：${tool}` }
  return await handler(args ?? null, conversationId, target)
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
  conversationId?: string | null,
  target?: ZineAgentTarget,
): Promise<ZineMcpEnvelope> {
  return await executeZineTool(tool, args ?? null, conversationId, target)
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
