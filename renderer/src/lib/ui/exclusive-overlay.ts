/**
 * 同一时刻只允许一个「菜单型」浮层开着。
 *
 * Radix 的 DismissableLayer 只在**点击外部**时关闭自己 —— 但用户从触发器 A 点到
 * 触发器 B 时，A 的关闭与 B 的打开是同一次点击里的两件事，谁先谁后取决于各层
 * 监听器的注册顺序；浮层被程序化打开（预览稿、恢复状态、测试）时更是完全没有
 * 外部点击。结果就是上传设置那一栏里「存储源 / 路径前缀 / 压缩格式」三个下拉
 * 可以同时展开，互相压在一起（2026-11-14 报的那个截图）。
 *
 * 这里给浮层原语加一张登记表：任何声明了 `exclusive` 的 Popover 打开时先关掉
 * 表里那个，再把自己登记进去。不是弹窗（Dialog）语义，只关浮层本身，调用方
 * 的 `onOpenChange(false)` 照常收到回调，受控 / 非受控两条路都走同一个出口。
 */

interface ExclusiveEntry {
  id: symbol
  /** 关掉自己：由 Popover 转成 onOpenChange(false)，受控与非受控都能收口。 */
  close: () => void
}

/** 当前唯一开着的那个；null = 没有浮层展开。 */
let active: ExclusiveEntry | null = null

/** 打开自己前先关掉别人。 */
export function claimExclusiveOverlay(entry: ExclusiveEntry): void {
  // 先关后登记：被关掉那个的 effect 清理会跑在之后，那时 active 已经是新主人，
  // releaseExclusiveOverlay 的 id 校验会把它当成过期回调直接忽略。
  if (active && active.id !== entry.id) active.close()
  active = entry
}

/** 关闭自己（只在自己还是当前主人时清空，避免关掉后开的新浮层被误清）。 */
export function releaseExclusiveOverlay(id: symbol): void {
  if (active?.id === id) active = null
}

/** 测试用：读当前主人 id（无主返回 null）。 */
export function currentExclusiveOverlayId(): symbol | null {
  return active?.id ?? null
}

/** 测试用：清空登记表，避免用例之间互相污染。 */
export function resetExclusiveOverlayForTests(): void {
  active = null
}
