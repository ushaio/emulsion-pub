import { useCallback, useEffect, useRef, useSyncExternalStore, type RefObject } from 'react'

import { usePreferences } from '@/store/preferences'

/**
 * 资源库网格的瓦片尺寸（底部缩放滑杆）。
 *
 * 拖动滑杆时，range 的 input 事件按指针移动的频率连续触发。若把尺寸放进某个大页面的
 * React state，每次事件都会重渲染整棵页面树（侧栏、工具栏、详情面板、状态栏……），
 * 并把新尺寸当成 prop 传遍每一张卡片 —— 卡片上的 memo 全部失效，只能跟着重算内联样式。
 * 这就是「拖动卡顿、缩放不跟手」的根源。这里把尺寸拆成两条通道：
 *
 * 1. CSS 变量 `--mo-library-tile`：瓦片尺寸唯一的视觉出口。写变量不经过 React，
 *    浏览器直接重排，画面即时跟手；卡片的 style 因此不再随缩放变化，memo 才真正有效。
 * 2. 按帧合并的外部 store：只有确实需要「数值」的地方（列数、瀑布流分列、虚拟列表
 *    行高、骨架屏列数）才订阅，且每帧最多唤醒一次 React。
 *
 * 持久化也收在这里做防抖写回，调用方不必再各挂一个 effect 去写偏好。
 * 本地资源库与云端照片库共用同一个模块级实例，因此两处天然同步，无需互相回灌。
 */

export const LIBRARY_TILE_MIN = 120
/**
 * 瓦片上限，同时也是滑杆显示的 100%（与 LIBRARY_TILE_BASE 相同）。上限收窄的直接收益是
 * 缩略图像素预算变小：短边 = MAX × 2（DPR），176 对应 352 设备像素，相比最初的
 * 280 / 560 减少约 60.5% 像素。
 */
export const LIBRARY_TILE_MAX = 176
/** 100% 对应的瓦片尺寸（px）。 */
export const LIBRARY_TILE_BASE = 176
/** 唯一的尺寸出口：瓦片的宽高都从该变量取，不要再往卡片传尺寸 prop。 */
export const LIBRARY_TILE_VARIABLE = '--mo-library-tile'

/**
 * 缩略图的短边像素预算（设备像素），与 Go 侧 `local_library` 的 `thumbnailShortEdge` 一致。
 *
 * 后端按「短边缩放」而不是「长边封顶」生成缩略图，这个数字正是那条策略的输入：
 * 瓦片在网格里被约束的维度永远是 tile 尺寸，位图要覆盖的是 tile × DPR。
 * **改 LIBRARY_TILE_MAX 就要同步改 Go 侧的 thumbnailShortEdge**（那里有反向注释），
 * 否则滑杆拉到最大时缩略图又开始被放大。
 */
export const LIBRARY_THUMBNAIL_SHORT_EDGE = LIBRARY_TILE_MAX * 2

export function normalizeLibraryTileSize(value: number) {
  if (!Number.isFinite(value)) return LIBRARY_TILE_BASE
  return Math.min(LIBRARY_TILE_MAX, Math.max(LIBRARY_TILE_MIN, Math.round(value)))
}

/** 停止拖动后写回偏好的延迟。 */
const PERSIST_DELAY_MS = 200

/**
 * 已登记的瓦片变量作用域根。有登记时尺寸只写这些子树，不再写 `documentElement`。
 *
 * `--mo-library-tile` 是可继承的自定义属性：写在文档根上，任何一次变化都会让**整棵文档**
 * 重算 computed style。DOM 一多（侧栏、工具栏、详情面板、各卡片）每帧就要十几毫秒
 * （实测 4000 个无关节点时约 12ms/帧，逼近整帧 16.7ms 预算），拖动必然掉帧、不跟手。
 * 网格把滚动容器登记进来后，重算被收敛到只包卡片的子树（同口径实测约 1.4ms/帧）。
 */
const tileRoots = new Set<HTMLElement>()

function applyLibraryTileVariable(value: number) {
  if (typeof document === 'undefined') return
  const size = `${value}px`
  if (tileRoots.size > 0) {
    for (const root of tileRoots) root.style.setProperty(LIBRARY_TILE_VARIABLE, size)
    return
  }
  // 没有任何网格登记时（例如设置页的尺寸预览、后台故事照片面板）退回文档根，
  // 让这些孤立消费者继续共享同一个尺寸。
  document.documentElement.style.setProperty(LIBRARY_TILE_VARIABLE, size)
}

/**
 * 把一个元素登记为瓦片变量的作用域根：之后尺寸只写它（及其子树），不再写 `documentElement`。
 * 网格传入自己的滚动容器——容器只包卡片，不含侧栏/工具栏等重 DOM，故每帧重算被压到最小子树。
 * 返回注销函数（卸载时调用）。
 */
export function registerLibraryTileRoot(element: HTMLElement | null): () => void {
  if (!element) return () => {}
  tileRoots.add(element)
  element.style.setProperty(LIBRARY_TILE_VARIABLE, `${getLibraryTileSize()}px`)
  return () => {
    tileRoots.delete(element)
    element.style.removeProperty(LIBRARY_TILE_VARIABLE)
  }
}

/** 声明式登记：把 ref 指向的元素登记为作用域根（挂载后自动登记，卸载/换元素自动注销）。 */
export function useLibraryTileRoot(ref: RefObject<HTMLElement | null>) {
  useEffect(() => registerLibraryTileRoot(ref.current), [ref])
}

const listeners = new Set<() => void>()
/** 0 表示尚未从偏好初始化。 */
let tileSize = 0
let notifyFrame = 0
let persistTimer = 0
let initialized = false

function notify() {
  for (const listener of [...listeners]) listener()
}

/** 拖动期间按帧合并：一帧内无论写入多少次，React 只被唤醒一次。 */
function scheduleNotify() {
  if (typeof window === 'undefined') {
    notify()
    return
  }
  if (notifyFrame !== 0) return
  notifyFrame = window.requestAnimationFrame(() => {
    notifyFrame = 0
    notify()
  })
}

function schedulePersist() {
  if (typeof window === 'undefined') return
  if (persistTimer !== 0) window.clearTimeout(persistTimer)
  persistTimer = window.setTimeout(() => {
    persistTimer = 0
    // 拖动结束：把最终尺寸再同步到文档根一次。拖动期间只写已登记的网格子树（快、跟手），
    // 未登记的孤立消费者（设置页预览以外的后台故事照片面板等）留到这一刻统一拿到最新值——
    // 只重算一次，不拖累拖动。
    if (typeof document !== 'undefined')
      document.documentElement.style.setProperty(LIBRARY_TILE_VARIABLE, `${tileSize}px`)
    // 写回前再比对一次：拖动途中偏好可能已被别处改掉，避免用旧值覆盖。
    if (usePreferences.getState().photoGridSize === tileSize) return
    usePreferences.getState().setPhotoGridSize(tileSize)
  }, PERSIST_DELAY_MS)
}

function ensureInitialized() {
  if (initialized) return
  initialized = true
  // 初始值取自持久化偏好。persist:false 是为了不把刚读出来的值又写回去。
  const saved = usePreferences.getState().photoGridSize
  setLibraryTileSize(saved, { persist: false })
  // 旧存档可能停在已下线的高于新上限的尺寸（历史上限 280，上一版 240）。这里把它收敛一次，
  // 免得偏好里长期留着一个 UI 永远不会显示的数值；只改这一个字段，不动其它偏好。
  if (saved !== tileSize) usePreferences.getState().setPhotoGridSize(tileSize)
  // 偏好被别处改动（另一入口、偏好重置）时跟随，保证本地与云端始终一致。
  usePreferences.subscribe((state) => {
    if (state.photoGridSize === tileSize) return
    setLibraryTileSize(state.photoGridSize, { persist: false })
  })
}

/**
 * 设置瓦片尺寸。同值调用会被忽略（避免无意义的重渲染与写盘）。
 * 传 `persist: false` 表示这是从偏好灌进来的值，不要再写回去。
 */
export function setLibraryTileSize(value: number, options?: { persist?: boolean }) {
  ensureInitialized()
  const next = normalizeLibraryTileSize(value)
  if (next === tileSize) return
  tileSize = next
  // 先落 CSS 变量：视觉不排队等 React，拖动期间每一帧都能立刻反映到网格布局上。
  applyLibraryTileVariable(next)
  if (options?.persist !== false) schedulePersist()
  scheduleNotify()
}

export function getLibraryTileSize() {
  ensureInitialized()
  return tileSize
}

export function subscribeLibraryTileSize(listener: () => void) {
  ensureInitialized()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 订阅瓦片尺寸；返回值每帧最多变化一次。 */
export function useLibraryTileSize() {
  return useSyncExternalStore(subscribeLibraryTileSize, getLibraryTileSize, getLibraryTileSize)
}

/**
 * 订阅「由瓦片尺寸推导出的值」，推导结果不变时不触发重渲染。
 *
 * 网格真正需要的从来不是那个连续尺寸，而是它推出来的列数（一个整数）。列数只在跨过
 * 分列边界时才变，于是拖动过程中即使连续几十帧改尺寸，网格也只在真正换列的那几帧重渲染。
 * derive 会读取最新的 props/state，所以容器宽度变化时也能立即得到正确结果。
 */
export function useLibraryTileDerived<T>(
  derive: (tile: number) => T,
  isEqual?: (previous: T, next: T) => boolean,
) {
  const deriveRef = useRef(derive)
  deriveRef.current = derive
  const isEqualRef = useRef(isEqual)
  isEqualRef.current = isEqual
  const cacheRef = useRef<{ ready: boolean; value: T }>({ ready: false, value: undefined as T })

  const getSnapshot = useCallback(() => {
    const next = deriveRef.current(getLibraryTileSize())
    const cache = cacheRef.current
    const equal = isEqualRef.current ?? Object.is
    // 值未变时返回同一个引用，useSyncExternalStore 便不会安排重渲染。
    if (cache.ready && equal(cache.value, next)) return cache.value
    cache.ready = true
    cache.value = next
    return next
  }, [])

  return useSyncExternalStore(subscribeLibraryTileSize, getSnapshot, getSnapshot)
}

ensureInitialized()
