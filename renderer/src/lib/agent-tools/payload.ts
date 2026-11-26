/**
 * 工具回填载荷的构造与解析。
 *
 * 桥的协议很老但很稳：执行器返回的字符串就是模型读到的东西，失败包一层
 * `{"ok":false,"error":"…"}`，Go 侧 `mcpToolResult` 只在见到这个信封时才翻成 isError。
 * 这些函数放在这里，是为了让三条桥（desktop / zine / editor）共用同一套措辞，
 * 而不是各自再写一遍 JSON.stringify。
 */

/** 失败信封：Go 侧会把它翻成 isError，把这句话原样交给模型。 */
export function errorEnvelope(message: string): string {
  return JSON.stringify({ ok: false, error: message })
}

export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return fallback
}
