/**
 * 「此刻用户面前开着哪个对话」的模块级登记表。
 *
 * 为什么需要：桥上的两条交互式工具（run_command 的审批、ask_user_question 的提问卡）
 * 都必须知道会话 id —— 审批条与提问卡都是按 `conversationId` 过滤后再渲染的，投错会话
 * 就等于永远不显示、一路等到超时。而 MCP 调用只带工具名与参数，没有会话身份：
 * 外部 CLI 拿到的是固定的回环地址，Mastra 的 MCP client 又是进程级复用的。
 *
 * 折中的口径：卡片投到「用户此刻看着的那个对话」。同一个应用、同一个用户，命令要不要
 * 跑、问题怎么答，都是他当场决定的事；不在任何对话里（AI 页关着）时，工具就直接回一句
 * 「没有打开的对话」而不是干等两分钟。
 *
 * 登记用引用计数：页面与浮动窗可能同时挂着，谁后登记谁算当前；一路退到只剩页面时，
 * 页面那个为准。
 */
const mounted = new Map<string, number>()
const order: string[] = []
/** 挂着的对话界面数量（与「有没有会话」无关：新对话的空状态也算开着）。 */
let surfaceCount = 0

/** 登记一个正在显示的对话；返回注销函数（组件卸载 / 会话切换时调用）。 */
export function registerActiveAgentConversation(conversationId: string | null | undefined): () => void {
  const id = typeof conversationId === 'string' ? conversationId.trim() : ''
  surfaceCount += 1
  if (id) {
    mounted.set(id, (mounted.get(id) ?? 0) + 1)
    const existing = order.indexOf(id)
    if (existing >= 0) order.splice(existing, 1)
    order.push(id)
  }

  let released = false
  return () => {
    if (released) return
    released = true
    surfaceCount -= 1
    if (!id) return
    const count = (mounted.get(id) ?? 0) - 1
    if (count > 0) {
      mounted.set(id, count)
      return
    }
    mounted.delete(id)
    const index = order.indexOf(id)
    if (index >= 0) order.splice(index, 1)
  }
}

/** 当前该投卡的会话；没有任何对话挂着时返回 null。 */
export function activeAgentConversationId(): string | null {
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const id = order[index]
    if (id && mounted.has(id)) return id
  }
  return null
}

/** 界面上有没有任何对话页面挂着（用来区分「没开对话」与「开了但没建会话」）。 */
export function hasAgentConversationSurface(): boolean {
  return surfaceCount > 0
}
