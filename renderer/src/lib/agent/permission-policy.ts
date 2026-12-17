/**
 * Agent 业务权限的纯判断（无 UI / store 依赖），便于单独测试。
 *
 * 运行时闸门见 `permission.ts`：它负责读配置、挂审批卡；这里只回答「这次调用属于
 * 放行、拒绝，还是先问用户」。
 */
import type { AgentToolMutation } from '@/lib/agent-tools/registry'
import type { AgentPermissionMode } from './permission-mode'

export type AgentToolPermissionAction =
  /** 只读或完全访问：直接执行。 */
  | 'allow'
  /** 只读档遇到业务写入：拒绝。 */
  | 'forbid'
  /** 用户确认档遇到没有自带确认的写入：挂审批卡。 */
  | 'ask'
  /** 工具自己带确认（差异浮窗 / 预览卡）：不再叠加第二张卡。 */
  | 'self-confirmed'

/**
 * 纯移动光标不算业务写入：`editor_press_key` 既能输入/删除/执行快捷键，也能只按方向键。
 * 只有不带修饰键的导航键按只读处理，其余一律按写入对待 —— 宁可按写入多问一次，
 * 也不能把 Backspace、Enter 或 Ctrl+Z 当成无害按键。
 */
const NAVIGATION_KEYS = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Home', 'End', 'PageUp', 'PageDown', 'Escape',
])

export function isNavigationKeyPress(args: Record<string, unknown> | null | undefined): boolean {
  if (!args) return false
  if (args.ctrlKey === true || args.altKey === true || args.metaKey === true) return false
  const key = typeof args.key === 'string' ? args.key : ''
  return NAVIGATION_KEYS.has(key)
}

/** 工具声明 + 本次参数共同决定这次调用是不是业务写入。 */
export function resolveAgentToolMutation(
  tool: string,
  args: Record<string, unknown> | null | undefined,
  declared: AgentToolMutation,
): AgentToolMutation {
  if (tool === 'editor_press_key' && isNavigationKeyPress(args)) return 'none'
  return declared
}

/**
 * 三档权限 × 工具变更语义 → 动作。
 *
 * - read-only：任何非只读调用都拒绝；
 * - confirm：只读放行、自带确认的放行、其余写入先问；
 * - full-access：全部放行（业务范围由调用方限制）。
 */
export function agentToolPermissionAction(
  mode: AgentPermissionMode,
  mutation: AgentToolMutation,
): AgentToolPermissionAction {
  if (mutation === 'none') return 'allow'
  if (mode === 'read-only') return 'forbid'
  if (mode === 'full-access') return 'allow'
  if (mutation === 'user-confirmed') return 'self-confirmed'
  return 'ask'
}

const SUMMARY_VALUE_MAX_CHARS = 120
const SUMMARY_MAX_KEYS = 6

export function summarizeArgumentValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') {
    const flat = value.replace(/\s+/g, ' ').trim()
    if (!flat) return '（空）'
    return flat.length > SUMMARY_VALUE_MAX_CHARS
      ? `${flat.slice(0, SUMMARY_VALUE_MAX_CHARS)}…（共 ${value.length} 字符）`
      : flat
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return `${value.length} 项`
  if (typeof value === 'object') return `${Object.keys(value as Record<string, unknown>).length} 个字段`
  return ''
}

/**
 * 审批卡上的参数摘要。只回答「这次具体要改什么」，不把整份正文塞进窄条：
 * 长字符串截断并标明原长，数组与对象只报数量。
 */
export function summarizeAgentToolArguments(
  tool: string,
  args: Record<string, unknown> | null | undefined,
): string {
  const value = args ?? {}
  if (tool === 'zine_submit_operations') {
    const operations = Array.isArray(value.operations) ? value.operations : []
    const kinds = operations
      .map(operation => (operation && typeof operation === 'object'
        ? (operation as { type?: unknown }).type
        : undefined))
      .filter((kind): kind is string => typeof kind === 'string' && kind.length > 0)
    return `即将提交 ${operations.length} 项跨页操作${kinds.length > 0 ? `：${kinds.slice(0, 8).join('、')}${kinds.length > 8 ? '…' : ''}` : ''}`
  }
  const entries = Object.entries(value).filter(([, entry]) => entry !== undefined && entry !== null)
  if (entries.length === 0) return '（无参数）'
  return entries
    .slice(0, SUMMARY_MAX_KEYS)
    .map(([key, entry]) => `${key}: ${summarizeArgumentValue(entry)}`)
    .join(' · ')
}
