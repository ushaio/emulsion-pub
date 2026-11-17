/**
 * 语义通道的宿主状态，以及两个消费方各自「为什么还不能用」的翻译。
 *
 * ── 索引快照为什么放在模块级存储里 ─────────────────────
 * 底栏的「语义索引」每秒刷新一次进度。这份状态如果长在工作台组件里（useState），
 * **整个浏览区会跟着每秒重渲染一次**——用户看到的就是网格一闪一闪（换目录的往返、
 * 重算可见项、卡片与图片节点重建都跟着来）。所以索引快照放进外部存储，订阅方各取所需：
 *   - 底栏那一段订阅**原始快照**，每秒重渲染的只有它自己（叶子，看不出来）；
 *   - 工作台只订阅**派生布尔**「库里到底有没有向量」，它只在第一次编出向量时翻一次，
 *     之后不再变，浏览区就不会被进度带着走。
 *
 * ── 两个消费方 ─────────────────────────────────────
 *   - `useSemanticSortReadiness`（搜索框旁「语义排序」开关）：插件 + 模型 + 库里确实有向量；
 *   - `embeddingIndexStartReason`（底栏「开始索引」）：只要插件 + 模型就绪就能开始——
 *     「还没有向量」正是要建索引的理由，不是不能建的理由。
 *
 * ── 「库里有没有向量」为什么读 stored ───────────────
 * `processed` 是**进程内那一次运行**的计数，重开 app 之后归零——库里明明已经有几万条
 * 向量，界面却会显示「未建索引」并把语义排序一直禁用着。`stored` 由宿主现读
 * asset_embeddings（见生成类型 EmbeddingIndexSpace），是库文件里的事实。
 *
 * ── 模型那一项为什么要先快照、后校验 ─────────────────
 * 模型状态是宿主进程内的内存快照，从未安装过时是 idle，只有 VerifyLocalEmbeddingModels
 * 真的算过 sha256 之后才会发布新状态；新开一个进程时快照是 idle，而磁盘上的模型其实可能
 * 早就装好了——只按 idle 判定会把「已经下载好」误报成「还没下载」。所以先读内存快照
 * （零成本、立刻返回，界面不闪「不可用」），只有快照既不是 ready 也不是 failed 的时候才
 * 让插件校验一次；校验很重（要读完 300 MiB 量级的模型文件），所以每个进程只认真跑成一次。
 *
 * ── 插件与模型为什么也必须放进外部存储 ─────────────────
 * 这份状态原来长在每个消费方各自的 useState 里，配一个模块级的「只校验一次」闩。可同一页上
 * 有两个消费方：工作台（搜索框旁那枚开关，走 useSemanticSortReadiness）与它渲染的底栏
 * （EmbeddingIndexControl）。子组件的副作用先跑，**抢到闩的那一个拿走了校验结果**，另一个
 * 永远停在首帧读到的旧快照上——现象就是：设置页明明显示模型已就绪，资源库里的语义搜索开关
 * 却一直是灰的，非得再去设置页点一次「校验」（刷掉了进程级缓存）才亮起来。
 * 所以插件与模型也改成外部存储：一轮探测服务所有订阅方。
 *
 * ── 为什么还要订阅宿主的模型状态广播 ───────────────────
 * 下载与校验都跑在宿主侧（设置页、建索引前的自检都会触发），结果以 embedding_models_status
 * 事件下发。订阅它，宿主那边有了新结论就能立刻照亮开关，不必等消费方重新挂载。
 */
import { useEffect, useSyncExternalStore } from 'react'
import { Events } from '@wailsio/runtime'
import {
  embeddingIndexStatus,
  embeddingModelsStatus,
  embeddingRuntimeStatus,
  readCachedEmbeddingIndexStatus,
  readCachedEmbeddingModelsStatus,
  readCachedEmbeddingRuntimeStatus,
  rememberEmbeddingModelsStatus,
  verifyEmbeddingModels,
} from './api'
import type { EmbeddingIndexStatus, EmbeddingModelsStatus, EmbeddingRuntimeStatus } from './api'
import type { LocalLibraryEvent } from '@/features/library/local/types'

// ── 索引快照的外部存储 ────────────────────────────────

let indexSnapshot: EmbeddingIndexStatus | null = readCachedEmbeddingIndexStatus()
const indexListeners = new Set<() => void>()

/** 写入新快照并通知订阅方；null 表示「读不到」（资源库没打开一类）。 */
export function publishEmbeddingIndexStatus(next: EmbeddingIndexStatus | null) {
  indexSnapshot = next
  for (const listener of indexListeners) listener()
}

function subscribeIndex(listener: () => void) {
  indexListeners.add(listener)
  return () => { indexListeners.delete(listener) }
}

// 快照引用只在 publish 时换。useSyncExternalStore 要求同一次渲染里多次读到同一个引用，
// 每次都新建对象会被判成「快照不稳定」并无限重渲染。
function readIndexSnapshot(): EmbeddingIndexStatus | null {
  return indexSnapshot
}

/** 库里已有的向量总数（宿主现读 asset_embeddings，跨进程有效）。 */
export function storedVectorCount(index: EmbeddingIndexStatus | null): number {
  if (!index) return 0
  if (typeof index.stored === 'number' && index.stored > 0) return index.stored
  // 老宿主没有 stored 字段时退到逐空间相加；再退到本次运行的入库数。
  const spaces = index.spaces ?? []
  if (spaces.length > 0) return spaces.reduce((total, space) => total + (space.count || 0), 0)
  return index.indexed ?? 0
}

/** 派生布尔：只在「从 0 变成有向量」时改变，所以订阅它的工作台不会被每秒进度带着渲染。 */
export function hasStoredEmbeddingVectors(): boolean {
  return storedVectorCount(indexSnapshot) > 0
}

/** 原始快照（每秒都会变）：只给底栏那一段叶子用。 */
export function useEmbeddingIndexStatus(): EmbeddingIndexStatus | null {
  return useSyncExternalStore(subscribeIndex, readIndexSnapshot)
}

/** 重新读一次索引状态并发布；发起 / 停止 / 进页面时调用。 */
export async function refreshEmbeddingIndexStatus(): Promise<void> {
  publishEmbeddingIndexStatus(await embeddingIndexStatus().catch(() => null))
}

/** 刚发起时等 running 用的重试节奏与上限。 */
const INDEX_START_POLL_MS = 250
const INDEX_START_TIMEOUT_MS = 10_000

/**
 * 发起之后等这一轮真正进入 running，然后才交还给界面。
 *
 * 为什么需要：`StartEmbeddingIndex` 只是把 goroutine 拉起来、返回**当时**的快照 —— 那一刻
 * 它还没读插件声明、也没列资产，state 仍是 idle（或上一轮留下的 completed）。前端紧接着
 * 读一次同样读不到 running，而「每秒轮询」只在 running 的时候才开，于是界面停在「开始索引」
 * 不动，用户得再点一次（第二次点的时候 goroutine 早已把状态写成 running）才看到进度条。
 *
 * baselineStartedAt 是发起前那一轮的 startedAt：completed 只有在它变了的时候才算这一轮的结论，
 * 否则会把上一轮的 completed 当成「已经跑完了」而提前退出。
 */
export async function awaitEmbeddingIndexRunning(baselineStartedAt?: string | null): Promise<void> {
  const deadline = Date.now() + INDEX_START_TIMEOUT_MS
  while (Date.now() < deadline) {
    const status = await embeddingIndexStatus().catch(() => null)
    if (!status) return
    publishEmbeddingIndexStatus(status)
    if (status.state === 'running' || status.state === 'failed' || status.state === 'canceled') return
    if (status.state === 'completed' && status.startedAt !== baselineStartedAt) return
    await new Promise((resolve) => { window.setTimeout(resolve, INDEX_START_POLL_MS) })
  }
}

// ── 运行时与模型：同样是进程级外部存储 ────────────────

export interface SemanticChannelState {
  runtime: EmbeddingRuntimeStatus | null
  models: EmbeddingModelsStatus | null
  /** 正在读状态或校验模型：界面按「进行中」呈现，而不是「不可用」。 */
  probing: boolean
}

export interface SemanticSortReadiness {
  /** 语义通道现在是否可用：可用时开关能打开，查询里也才真的带上 semantic 条件。 */
  ready: boolean
  /** 不能开启的原因，直接给用户看；ready 时为 undefined。 */
  reason?: string
  /** 正在读状态或校验模型：界面按「进行中」呈现，而不是「不可用」。 */
  probing: boolean
}

/** 已经能下定论的模型状态：读到它们就不必再碰磁盘。 */
const conclusiveModelStates = new Set<string>(['ready', 'failed'])
/** 宿主正在校验 / 下载：不要插一脚，它自己会把结果广播出来。 */
const busyModelStates = new Set<string>(['checking', 'downloading'])

let channelSnapshot: SemanticChannelState = {
  runtime: readCachedEmbeddingRuntimeStatus(),
  models: readCachedEmbeddingModelsStatus(),
  probing: false,
}
const channelListeners = new Set<() => void>()

/** 写入新状态并通知订阅方；没有实际变化时不换引用（useSyncExternalStore 靠它判重）。 */
function publishSemanticChannelState(patch: Partial<SemanticChannelState>) {
  const next: SemanticChannelState = { ...channelSnapshot, ...patch }
  if (
    next.runtime === channelSnapshot.runtime &&
    next.models === channelSnapshot.models &&
    next.probing === channelSnapshot.probing
  ) {
    return
  }
  channelSnapshot = next
  for (const listener of channelListeners) listener()
}

function subscribeChannel(listener: () => void) {
  channelListeners.add(listener)
  return () => { channelListeners.delete(listener) }
}

// 同样只在 publish 时换引用。useSyncExternalStore 要求一次渲染里多次读到同一个引用。
function readChannelSnapshot(): SemanticChannelState {
  return channelSnapshot
}

/**
 * 「模型校验过一次」的闩。只有**真拿到结论**（校验调用跑成，或快照落到 ready / failed）
 * 才算用掉：启动时插件运行时还没起来、库还没打开一类的失败不落闩，下一次挂载可以再试。
 * 否则一次赶早的失败会把开关永久锁死——那是这个 bug 的另一半。
 */
let modelsProbeConclusive = false

let channelEventsSubscribed = false

/**
 * 订阅宿主的模型状态广播（kind = embedding_models_status）。重复调用只订阅一次。
 * 载荷只当「有新结论」的信号，原样收下并回填进程级缓存。
 */
function subscribeChannelEvents() {
  if (channelEventsSubscribed) return
  channelEventsSubscribed = true
  try {
    Events.On('local-library:event', (event) => {
      const payload = event.data as LocalLibraryEvent | undefined
      if (payload?.kind !== 'embedding_models_status') return
      const models = payload.embeddingModels
      if (!models) return
      rememberEmbeddingModelsStatus(models)
      if (conclusiveModelStates.has(models.state)) modelsProbeConclusive = true
      publishSemanticChannelState({ models, probing: false })
    })
  } catch {
    // 浏览器开发模式没有桥接：探测那一路照常工作。
  }
}

async function runChannelProbe(): Promise<void> {
  subscribeChannelEvents()
  // 三份快照并行读：任一失败都不影响其余两项的判定。索引那一份读出来后直接发布到
  // 外部存储（工作台订阅的是它的派生布尔，不是它本身）。
  const [runtime, models, index] = await Promise.all([
    embeddingRuntimeStatus().catch(() => null),
    embeddingModelsStatus().catch(() => null),
    embeddingIndexStatus().catch(() => null),
  ])
  publishEmbeddingIndexStatus(index)
  publishSemanticChannelState({ runtime, models })

  // 运行时不可用时校验磁盘模型没有意义，只会白读一遍文件。
  if (runtime?.available !== true) return
  // 快照已经能下定论，或宿主正在下载 / 校验时不再插一脚。
  if (models && (conclusiveModelStates.has(models.state) || busyModelStates.has(models.state))) {
    if (conclusiveModelStates.has(models.state)) modelsProbeConclusive = true
    return
  }
  if (modelsProbeConclusive) return

  publishSemanticChannelState({ probing: true })
  let settled = false
  try {
    await verifyEmbeddingModels()
    // 调用本身跑成就算一种结论：哪怕编码器声明零个模型、状态停在 idle，也不必每次挂载都重跑。
    settled = true
  } catch {
    // 模型不齐时宿主也返回错误——那是不是结论，看下面回读到的快照。
  }
  const verified = await embeddingModelsStatus().catch(() => null)
  if (settled || (verified && conclusiveModelStates.has(verified.state))) modelsProbeConclusive = true
  publishSemanticChannelState({ models: verified, probing: false })
}

/** 同一时刻只跑一轮探测：多个消费方共享同一个 Promise，重挂载不会重复校验磁盘。 */
let channelProbe: Promise<void> | null = null

/**
 * 读一遍插件 / 模型 / 索引，必要时校验模型。重复调用共享同一轮。
 * 每个消费方挂载时调一次即可，结果通过外部存储发给所有订阅方。
 */
export function probeSemanticChannel(): Promise<void> {
  if (!channelProbe) {
    channelProbe = runChannelProbe().finally(() => { channelProbe = null })
  }
  return channelProbe
}

/**
 * 订阅运行时 / 模型状态。首帧直接用进程级缓存：重新挂载时不会先闪一下「运行时不可用」。
 *
 * 关键点：**这份状态不再属于某一个组件**。以前每个订阅方各持一份 useState，配一个
 * 进程级的「只校验一次」闩，抢到闩的那个拿走结果、其余永远停在旧快照上（见文件头）。
 */
export function useSemanticChannelState(): SemanticChannelState {
  const state = useSyncExternalStore(subscribeChannel, readChannelSnapshot)
  useEffect(() => { void probeSemanticChannel() }, [])
  return state
}

/**
 * 「语义排序」开关的就绪判定。它**不轮询**：订阅的是外部存储里那个派生布尔，索引跑完
 * 那一刻它会自己翻成可用，而每秒一次的进度更新不会把工作台（连同浏览区）带着重渲染。
 */
export function useSemanticSortReadiness(): SemanticSortReadiness {
  const state = useSemanticChannelState()
  const hasVectors = useSyncExternalStore(subscribeIndex, hasStoredEmbeddingVectors)
  const reason = semanticSortReason(state, hasVectors)
  return { ready: reason === undefined, reason, probing: state.probing }
}

/** 运行时与模型这两道「全局」前置条件；建索引与语义排序都先过它。 */
function channelBaseReason(state: SemanticChannelState): string | undefined {
  const { runtime, models, probing } = state
  // 编码器随桌面端发布，没有「没装」也没有「被关掉」：读不到只可能是这一瞬间还没读到。
  if (!runtime) return '正在读取语义检索运行时…'
  if (!runtime.available) return runtime.reason || '语义检索运行时不可用（这份安装里少了编码器文件）'
  if (probing) return '正在校验语义向量模型…'
  if (!models) return '正在读取语义向量模型状态…'
  if (models.state === 'downloading') return '语义向量模型正在下载…'
  if (models.state === 'checking') return '正在校验语义向量模型…'
  if (models.state !== 'ready') return '先在 设置 → 系统 → 语义检索 里下载模型'
  return undefined
}

/** 发起一轮索引用：只要运行时与模型就位，剩下的交给用户选范围与网格。 */
export function embeddingIndexStartReason(state: SemanticChannelState): string | undefined {
  return channelBaseReason(state)
}

function semanticSortReason(state: SemanticChannelState, hasVectors: boolean): string | undefined {
  const base = channelBaseReason(state)
  if (base !== undefined) return base
  // 库里一行向量都没有时语义帮不上忙；看的是库文件里现存多少条（stored），所以重开 app
  // 之后这个判定依然是对的。
  if (!hasVectors) return '先在资源库底部建索引（跑完之前语义帮不上忙）'
  return undefined
}
