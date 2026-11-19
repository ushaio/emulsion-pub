// Toast 去重增强（全局副作用）。
//
// 需求：反复点击同一个按钮时，同一句提示会一次次叠加成一摞 toast。希望「重复的提示不再重复出现，
// 只把已有那条的自动关闭倒计时刷新一下」。
//
// 做法：给 sonner 的 success/info/warning/error/message 注入一个由「类型 + 文案 + 描述」推导出的稳定 id。
// sonner 原生支持按 id 去重：同一个 id 再次创建时不会新增，而是就地更新该 toast，并重新触发它的
// 自动关闭计时器 —— 正好就是「刷新时间」的效果。这里只依赖 sonner 的公开 API，不碰其内部实现。
//
// 注意：调用方显式给了 id、duration=Infinity（常驻），或带动作按钮/回调的提示（合并会丢失各自的
// 生命周期）时，一律不去重，保持原行为。

import { toast, type ExternalToast } from 'sonner'

type ToastKind = 'success' | 'info' | 'warning' | 'error' | 'message'
type ToastFn = (message: any, data?: ExternalToast) => string | number

// 先缓存原始方法，避免被下面的替换递归调用。
const originals: Record<ToastKind, ToastFn> = {
  success: toast.success,
  info: toast.info,
  warning: toast.warning,
  error: toast.error,
  message: toast.message,
}

function toText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  return ''
}

function buildId(kind: ToastKind, message: unknown, description: string): string | undefined {
  const title = toText(message)
  // ReactNode / 函数式标题无法稳定序列化，退回不去重。
  if (!title) return undefined
  return `dedupe:${kind}:${description}\u0000${title}`
}

function dedupeId(kind: ToastKind, message: unknown, data?: ExternalToast): string | undefined {
  if (!data) return buildId(kind, message, '')
  if (data.id !== undefined) return undefined
  if (data.duration === Infinity) return undefined
  if (data.action || data.cancel || data.onDismiss || data.onAutoClose) return undefined
  const description = data.description
  if (description !== undefined && typeof description !== 'string') return undefined
  return buildId(kind, message, description ? String(description) : '')
}

function wrap(kind: ToastKind): ToastFn {
  return (message, data) => {
    const id = dedupeId(kind, message, data)
    if (!id) return originals[kind](message, data)
    return originals[kind](message, { ...data, id })
  }
}

toast.success = wrap('success')
toast.info = wrap('info')
toast.warning = wrap('warning')
toast.error = wrap('error')
toast.message = wrap('message')

export { toast }
