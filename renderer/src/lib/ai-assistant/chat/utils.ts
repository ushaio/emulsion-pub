import {GetAiHttpPort} from '@/../bindings/mo-gallery-desktop/app'
import type { EditorAiUsage } from '@mo-gallery/ai-agent'
import type { EditorAiMessageDto, StoryAiModelOption } from '@/lib/api/types'
import type { AiConfig } from '@/pages/settings/ai/config'

// Local AI HTTP service port
let aiHttpPort = 0

export async function ensureAiPort() {
  if (!aiHttpPort) {
    aiHttpPort = await GetAiHttpPort()
  }
  return aiHttpPort
}

export function createLocalMessageId(role: 'user' | 'assistant'): string {
  return `local-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export function deriveConversationTitle(prompt: string): string {
  return prompt.replace(/\s+/g, ' ').trim().slice(0, 40)
}

export function supportsChat(model: StoryAiModelOption): boolean {
  return !model.capabilities || model.capabilities.includes('chat')
}

export function supportsImageGeneration(model: StoryAiModelOption): boolean {
  return model.capabilities?.includes('image') === true
}

export function selectAvailableModel(models: StoryAiModelOption[], preferred: string | undefined): string {
  return models.some(model => model.id === preferred) ? preferred ?? '' : models[0]?.id ?? ''
}

export function formatConversationDate(dateStr: string): string {
  const date = new Date(dateStr)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function getGenerationDurationMs(metadata: unknown): number | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null
  const durationMs = (metadata as { durationMs?: unknown }).durationMs
  return typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : null
}

function readTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined
}

export function getGenerationUsage(metadata: unknown): EditorAiUsage | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null
  const rawUsage = (metadata as { usage?: unknown }).usage
  if (!rawUsage || typeof rawUsage !== 'object' || Array.isArray(rawUsage)) return null
  const usage = rawUsage as Record<string, unknown>
  const parsed: EditorAiUsage = {
    inputTokens: readTokenCount(usage.inputTokens),
    outputTokens: readTokenCount(usage.outputTokens),
    reasoningTokens: readTokenCount(usage.reasoningTokens),
    cacheReadTokens: readTokenCount(usage.cacheReadTokens),
  }
  return Object.values(parsed).some(value => value !== undefined) ? parsed : null
}

export function withGenerationDuration(metadata: EditorAiMessageDto['metadata'], durationMs: number): EditorAiMessageDto['metadata'] {
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    return { ...metadata, durationMs }
  }
  return { durationMs }
}

export function formatGenerationDuration(durationMs: number): string {
  return durationMs < 1000 ? `${Math.round(durationMs)} ms` : `${(durationMs / 1000).toFixed(1)} s`
}

export function formatTokenCount(tokens: number): string {
  return new Intl.NumberFormat().format(tokens)
}

/**
 * 一条消息的「上下文水位」分母。
 *
 * 消息里只记了模型名（`message.model`），没有 provider —— 同一个模型名可能挂在多个
 * provider 下，所以按已保存配置扫一遍 `context_windows[模型名]`，取第一个命中。窗口
 * 没配就返回 undefined：宁可只显示 token 数，也不编一个假分母。
 */
export function resolveContextWindow(config: AiConfig | null | undefined, model: string | undefined): number | undefined {
  if (!config || !model) return undefined
  for (const provider of Object.values(config.providers ?? {})) {
    const window = provider?.context_windows?.[model]
    if (typeof window === 'number' && Number.isFinite(window) && window > 0) return window
  }
  return undefined
}

/** 状态行里的紧凑写法：33,364 → 33.4k。逐条消息的元信息仍用 `formatTokenCount`。 */
export function formatCompactTokenCount(tokens: number): string {
  if (tokens < 1000) return String(tokens)
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(tokens < 10_000 ? 2 : 1)}k`
  return `${(tokens / 1_000_000).toFixed(2)}M`
}

/** 一次会话（一个 conversationId 下的全部消息）的用量汇总，给输入框下方的状态行用。 */
export type AiSessionUsageSummary = {
  /** 带用量记录的回答条数（流式未落库的那条不算）。 */
  turns: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  /** 输入 + 输出，也就是这一次会话真正过模型的 token 量。 */
  totalTokens: number
  /** 累计生成耗时，只累加带 durationMs 的回答。 */
  durationMs: number
  /** 缓存命中率 = 缓存读取 / 输入；没有输入时为 null（显示成「—」而不是 0%）。 */
  cacheHitRate: number | null
  /** 平均输出速度（token/s），按累计输出与累计耗时算；耗时为 0 时为 null。 */
  tokensPerSecond: number | null
}

export const EMPTY_SESSION_USAGE: AiSessionUsageSummary = {
  turns: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  totalTokens: 0,
  durationMs: 0,
  cacheHitRate: null,
  tokensPerSecond: null,
}

/**
 * 汇总整个会话的用量。
 *
 * 只统计 assistant 消息：用户消息没有 usage，工具结果也没有。`inputTokens` 是含缓存的
 * 总输入（本地服务端返回的 prompt tokens），所以命中率用 `cacheRead / input` 而不是
 * `cacheRead / (input + cacheRead)` —— 后者会把命中率算出超过 100%。
 */
export function summarizeSessionUsage(messages: EditorAiMessageDto[]): AiSessionUsageSummary {
  let turns = 0
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let durationMs = 0

  for (const message of messages) {
    if (message.role !== 'assistant') continue
    const usage = getGenerationUsage(message.metadata)
    if (!usage) continue
    turns += 1
    inputTokens += usage.inputTokens ?? 0
    outputTokens += usage.outputTokens ?? 0
    cacheReadTokens += usage.cacheReadTokens ?? 0
    durationMs += getGenerationDurationMs(message.metadata) ?? 0
  }

  if (turns === 0) return EMPTY_SESSION_USAGE

  return {
    turns,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    totalTokens: inputTokens + outputTokens,
    durationMs,
    cacheHitRate: inputTokens > 0 ? Math.min(1, cacheReadTokens / inputTokens) : null,
    tokensPerSecond: durationMs > 0 ? outputTokens / (durationMs / 1000) : null,
  }
}
