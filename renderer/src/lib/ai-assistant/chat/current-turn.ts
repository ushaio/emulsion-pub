/**
 * 本轮对话的「现场」：这一轮是不是生图模式、附件图片的回环引用、本轮已经成功出过几张图。
 *
 * 为什么需要：桥上的执行器（MCP 工具调用）只看得到参数，看不到 /ai/agent/run 传来的
 * 图片、也不知道渲染层是怎么定义这一轮的。而这几件事恰好都是渲染层的决定：
 *   - **生图模式**：内建循环只在生图模式下装 generate_image 工具；Mastra 的 MCP 工具表是
 *     静态的（一个 server 一份白名单），没法按轮次增删，所以由执行器自己按这里的标记拒绝；
 *   - **参考图**：图生图要用本轮附件（或上一轮附件）的回环引用，否则模型只能对着照片
 *     写文字、生图模型照着文字重排 —— 看着就是文生图；
 *   - **限次**：每次生图都花用户的钱，内建那边一轮只放行一张，这里要能数到同一个口径。
 *
 * 生命周期：渲染层发起一轮时 `beginAgentTurn(...)` 写入，下一次发起时覆盖。刻意不在
 * 轮次结束时清掉图片 —— 槽位问答会把一次生图拆成两轮，照片只在第一轮，第二轮按内建的
 * 同一个回落口径继续用它们（新附件出现才会替换）。
 */
type TurnState = {
  /** 本轮是否处在生图模式（用户明确切过去了）。 */
  imageMode: boolean
  /** 已持久化的附件回环引用（http://127.0.0.1:<port>/ai/input-image/<id>），没有则沿用上一轮。 */
  images: string[]
  /** 本轮成功出图的数量：超过 0 就不再放行第二张。 */
  imagesGenerated: number
}

const turns = new Map<string, TurnState>()

export function beginAgentTurn(input: {
  conversationId: string
  imageMode: boolean
  images: readonly string[]
}): void {
  const id = input.conversationId?.trim()
  if (!id) return
  const previous = turns.get(id)
  turns.set(id, {
    imageMode: input.imageMode === true,
    images: input.images.length > 0 ? [...input.images] : (previous?.images ?? []),
    imagesGenerated: 0,
  })
}

/** 这一轮的现场；没登记过（比如外部 CLI 直接从终端调进来）时返回 null。 */
export function currentAgentTurn(conversationId: string): Readonly<TurnState> | null {
  return turns.get(conversationId) ?? null
}

/** 记一次成功出图：本轮之后再调就直接回「已经画过一张」。 */
export function noteImageGenerated(conversationId: string): void {
  const state = turns.get(conversationId)
  if (state) state.imagesGenerated += 1
}
