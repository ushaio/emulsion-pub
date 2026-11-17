/**
 * 「运营工作台」的状态与动作。
 *
 * 从原 OpsPage 里原样搬出来的，只做两件事：
 *  1. 把渲染拆走，逻辑留在一处，避免五个页签各写一遍保存/分析；
 *  2. 补上原先被丢掉的上游交代（画像 profile、用量 usage、requestId）。
 *
 * 四步（采集/分析/提炼/蒸馏）的状态刻意不合并：它们的失败方式完全不同，
 * 合成一个 `loading` 会让用户分不清坏在哪一环。手动添加（`adding`）同理单列。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  ClearOpsDraft,
  CollectSignal,
  DeleteOpsRun,
  FetchURLContent,
  GetOpsRun,
  ListOpsRuns,
  LoadOpsDraft,
  SaveOpsBrief,
  SaveOpsDraft,
  SaveOpsRun,
} from '@/lib/api/ops-bridge'
import {
  analyzeItems,
  isWorthSelected,
  type OpsItemAnalysis,
} from '@/lib/ops/analyze'
import { buildShortlist, distillBrief, OPS_SHORTLIST_LIMIT } from '@/lib/ops/distill'
import { extractSignalFromURL, manualSignals } from '@/lib/ops/extract'
import { getErrorMessage } from '@/lib/session/auth-errors'
import { toast } from 'sonner'

import type { OpsDraftDTO, OpsItemDTO } from '@/types/service-models'

import type {
  AddLinkOutcome,
  DraftItem,
  OpsTab,
  ProfilePreset,
  RunSummary,
  SignalInsight,
  Stage,
  TopicStatus,
} from './types'

export const MAX_KEYWORDS = 5
export const DEFAULT_LIMIT = 12
const HISTORY_LIMIT = 30

const TOPIC_STATUS_KEY = 'mo-ops-topic-status'
const PROFILE_PRESETS_KEY = 'mo-ops-profiles'

/**
 * 现场里那些「OpsRun 表上没有对应列」的字段。
 *
 * 存进 `draftMeta` 这一个 JSON 列而不是加一串列：它们只服务于「把界面原样摆回去」，
 * 没有任何一处按其中某个值查询或排序，加列只会让表结构跟着界面细节走。
 *
 * **不存** `stage` / `progress`：刷新之后不可能还在跑，恢复出一个「正在分析」的假象
 * 只会让人等一个不会来的结果。
 */
interface OpsDraftMeta {
  keywordInput: string
  limit: number
  notes: string[]
  insight: SignalInsight | null
  analysisModel: string
  /** 页面正停在某条历史任务上时，这份现场属于它——恢复后「蒸馏」还能写回那条。 */
  runId: string | null
  runTitle: string
}

function readDraftMeta(raw: unknown): OpsDraftMeta {
  const meta = (raw ?? {}) as Partial<OpsDraftMeta>
  return {
    keywordInput: typeof meta.keywordInput === 'string' ? meta.keywordInput : '',
    limit: typeof meta.limit === 'number' && meta.limit > 0 ? meta.limit : DEFAULT_LIMIT,
    notes: Array.isArray(meta.notes)
      ? meta.notes.filter((note): note is string => typeof note === 'string')
      : [],
    insight: (meta.insight ?? null) as SignalInsight | null,
    analysisModel: typeof meta.analysisModel === 'string' ? meta.analysisModel : '',
    runId: typeof meta.runId === 'string' ? meta.runId : null,
    runTitle: typeof meta.runTitle === 'string' ? meta.runTitle : '',
  }
}

/** 当前任务里一条选题的稳定键：优先原链接，没有链接才退回标题。 */
export function topicKey(item: { url: string; title: string }): string {
  return item.url.trim() || item.title.trim()
}

function readJSON<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as unknown
    return (parsed ?? fallback) as T
  } catch {
    // 存的是上一版结构或者被手工改坏了：按空缺处理，不要因为读到脏数据就白屏。
    return fallback
  }
}

function writeJSON(key: string, value: unknown): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    // 隐私模式/配额满时静默失败：这只是工作流的便签，丢了不该打断主流程。
    // 返回 false 让调用方自己决定要不要说一声——现场草稿那条路会提示一次。
    return false
  }
}

/** 采集到的条目转成草稿：分析结论一律为空，等「分析」那一步填。 */
function toDraft(item: {
  title?: string
  summary?: string
  url?: string
  platform?: string
  publishedAt?: string
  score?: number
  signals?: unknown
}): DraftItem {
  return {
    title: item.title ?? '',
    summary: item.summary ?? '',
    url: item.url ?? '',
    platform: item.platform ?? '',
    publishedAt: item.publishedAt ?? '',
    score: typeof item.score === 'number' ? item.score : 0,
    signals: item.signals as Record<string, unknown> | undefined,
    analysis: null,
    selected: false,
  }
}

/** 关键词输入 → 数组。中英文逗号、空白都当分隔符，与前端的输入习惯一致。 */
export function parseKeywords(raw: string): string[] {
  return raw
    .split(/[,，\s]+/)
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, MAX_KEYWORDS)
}

/** 页面草稿 → 存档条目。只写页面真的知道的字段，其余交给 Go 侧归一化。 */
function toSavedItem(item: DraftItem, analysis: OpsItemAnalysis | null) {
  return {
    title: item.title,
    summary: item.summary,
    url: item.url,
    platform: item.platform,
    publishedAt: item.publishedAt || undefined,
    score: item.score,
    signals: item.signals,
    worth: analysis?.worth ?? null,
    angle: analysis?.angle ?? '',
    heat: analysis?.heat ?? null,
    selected: analysis ? isWorthSelected(analysis.worth) : item.selected,
  }
}

/** 存档条目 → 页面草稿。历史任务与草稿恢复走同一条路。 */
function fromSavedItems(rows: readonly OpsItemDTO[] | null | undefined): DraftItem[] {
  return (rows ?? []).map((item) => ({
    ...toDraft(item),
    analysis: {
      worth: item.worth ?? null,
      angle: item.angle ?? '',
      heat: item.heat ?? null,
    } as OpsItemAnalysis,
    selected: Boolean(item.selected),
  }))
}

function newPresetId(): string {
  return `preset-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
}

export function useOpsWorkspace() {
  const [tab, setTab] = useState<OpsTab>('radar')

  // 现场在 SQLite 里，读回来是异步的，没法像以前那样在 useState 初始化时同步拿到。
  // 于是：先按干净开局的默认值起步，挂载后 hydrate 一次。
  //
  // `hydrated` 之前的写盘必须掐掉——首帧那份空状态如果先写回去，数据库里的现场
  // 就在 hydrate 读到它之前被自己盖掉了。
  const [hydrated, setHydrated] = useState(false)

  const [keywordInput, setKeywordInput] = useState('')
  const [profile, setProfile] = useState('')
  const [limit, setLimit] = useState(DEFAULT_LIMIT)

  const [stage, setStage] = useState<Stage>('idle')
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [items, setItems] = useState<DraftItem[]>([])
  const [notes, setNotes] = useState<string[]>([])
  const [insight, setInsight] = useState<SignalInsight | null>(null)
  const [runId, setRunId] = useState<string | null>(null)
  const [runTitle, setRunTitle] = useState('')

  const [brief, setBrief] = useState('')
  const [briefModel, setBriefModel] = useState('')
  const [analysisModel, setAnalysisModel] = useState('')

  const [history, setHistory] = useState<RunSummary[]>([])
  const [historyError, setHistoryError] = useState('')

  const [topicStatus, setTopicStatus] = useState<Record<string, TopicStatus>>(
    () => readJSON<Record<string, TopicStatus>>(TOPIC_STATUS_KEY, {}),
  )
  const [presets, setPresets] = useState<ProfilePreset[]>(
    () => readJSON<ProfilePreset[]>(PROFILE_PRESETS_KEY, []),
  )

  const keywords = useMemo(() => parseKeywords(keywordInput), [keywordInput])
  const busy = stage !== 'idle'

  useEffect(() => {
    writeJSON(TOPIC_STATUS_KEY, topicStatus)
  }, [topicStatus])

  useEffect(() => {
    writeJSON(PROFILE_PRESETS_KEY, presets)
  }, [presets])

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  /**
   * hydrate 判定用的当下快照。
   *
   * 从挂载到 `LoadOpsDraft()` 返回之间有一段空窗（本地库也就几毫秒，但按钮已经能点）。
   * 用户在空窗里点了采集或粘了链接，手上就已经是新东西了，这时候拿旧现场覆盖过去
   * 就是把他刚做的事抹掉。所以 hydrate 前先看一眼「页面是不是还是空的」。
   */
  const liveRef = useRef({ itemCount: 0, stage: 'idle' as Stage })
  liveRef.current = { itemCount: items.length, stage }

  /**
   * 当前这份现场在库里的 id。
   *
   * 只走 ref 不进 state：它不参与渲染，而且写盘跑在定时器/串行队列里，读 state 会
   * 读到闭包创建时的旧值——那正好是「拿着上一份的 id 去覆盖」的来源。
   */
  const draftIdRef = useRef<string | null>(null)
  const setDraftIdSync = useCallback((next: string | null) => {
    draftIdRef.current = next
  }, [])

  /**
   * 页面上这批内容是不是「还没归档的现场」。
   *
   * 点「分析」会把这批原地归档（同一条记录 `draft` 翻成 false）。归档之后页面上还摆着
   * 这 12 条，如果继续照常写草稿，就会在库里多出一份和历史完全一样的东西，下次启动
   * 还会提示「已恢复上次没归档的素材」——而它明明已经归档了。
   *
   * 这个判据刻意用 ref 不用 state：它和一批 setState 同时翻转，走 state 会让写盘
   * effect 多跑一轮，并在中间那一轮把已归档的内容存成草稿。
   *
   * 置 true：恢复到现场、采集成功、手动加了一条、打开一条历史任务准备继续改。
   * 置 false：分析成功（已归档）、清空现场。
   */
  const liveDraftRef = useRef(false)

  // 打开页面先把现场读回来。失败不挡页面：用户照样能采、能加，只是这次没有恢复。
  useEffect(() => {
    let cancelled = false
    void (async () => {
      let draft: OpsDraftDTO | null = null
      try {
        draft = await LoadOpsDraft()
      } catch (error) {
        if (!cancelled && mountedRef.current) {
          toast.error(`上次的现场没能恢复：${getErrorMessage(error)}`)
        }
      }
      if (cancelled || !mountedRef.current) return

      if (draft) {
        const meta = readDraftMeta(draft.meta)
        // 空窗里用户已经动手了，就别拿旧现场盖掉他手上的新东西。
        if (liveRef.current.itemCount === 0 && liveRef.current.stage === 'idle') {
          const restored = fromSavedItems(draft.items)
          liveDraftRef.current = true
          setDraftIdSync(draft.id)
          setKeywordInput(meta.keywordInput || (draft.keywords ?? []).join(', '))
          setProfile(draft.profile ?? '')
          setLimit(meta.limit)
          setItems(restored)
          setNotes(meta.notes)
          setInsight(meta.insight)
          setRunId(meta.runId)
          setRunTitle(meta.runTitle || draft.title)
          setBrief(draft.brief ?? '')
          setBriefModel(draft.briefModel ?? '')
          setAnalysisModel(meta.analysisModel)
          // 恢复过一次就说一声，否则用户会以为这批是刚采的。
          if (restored.length > 0) toast.info(`已恢复上次没归档的 ${restored.length} 条素材`)
        } else {
          // 旧现场被新动作顶掉了：它不是这次要用的东西，留着只会下次又冒出来。
          // 走同一条串行队列，免得清库和新现场的写入互相超车。
          saveChainRef.current = saveChainRef.current.then(() => ClearOpsDraft()).catch(() => {})
        }
      }
      setHydrated(true)
    })()
    return () => {
      cancelled = true
    }
  }, [setDraftIdSync])

  /**
   * 写盘失败只说一次。
   *
   * 静默失败的后果跟「刷新就没了」一模一样，而且更难查：用户会以为已经在存了。
   * 但每次改动都失败（磁盘满、库被占用）时逐条弹会刷满屏幕，所以只提醒第一下。
   */
  const warnedRef = useRef(false)
  /**
   * 延迟写盘的句柄。
   *
   * 依赖里有 `profile` 和 `keywordInput`——不防抖的话在画像输入框里每敲一个字都要
   * 整批重写一遍条目（20 条 × 最多 4000 字摘要）。300ms 足够盖住连续输入，又不至于
   * 让「打完字立刻关窗」丢内容。
   *
   * 故意**不**在 effect 的清理函数里取消它：路由切走时组件会卸载，清理函数一跑，
   * 最后一次编辑就永远写不进去了。留在队列里的那个闭包持有的是当次的快照，晚到也正确。
   */
  const saveTimerRef = useRef<number | null>(null)
  /**
   * 写盘的串行队列。
   *
   * IPC 是异步的，两次相邻保存可能乱序到达——后发的先落地，库里就留下了旧内容。
   * 串起来让每次写都在上一次完成之后才开始，最后一次改动必然最后落盘。
   */
  const saveChainRef = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    if (!hydrated) return
    // 先掐掉还没到点的写盘：分析成功归档之后，那个定时器里还握着一份「待存成草稿」
    // 的旧快照，放任它触发就会在归档之后又造出一份一模一样的草稿。
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    // 页面上摆的是已归档的那一份（刚分析完、或者正在看某条历史任务）：不再往库里
    // 存一份一模一样的草稿。清空/归档已经各自把库清干净了，这里什么都不用做。
    if (!liveDraftRef.current) return

    const meta: OpsDraftMeta = {
      keywordInput,
      limit,
      notes,
      insight,
      analysisModel,
      runId,
      runTitle,
    }
    const batch = {
      title: runTitle || keywords.join(' · '),
      keywords,
      profile: profile.trim(),
      brief,
      briefModel,
      meta,
      items: items.map((item) => toSavedItem(item, item.analysis)),
    }
    // 什么都没写、也什么都没采：不留一份空壳。否则下次启动会读回一个 0 条、却拖着
    // 上次关键词和画像的现场，比干净开局更让人困惑。
    const empty =
      items.length === 0 &&
      !brief &&
      !runTitle.trim() &&
      !keywordInput.trim() &&
      !profile.trim()

    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null
      saveChainRef.current = saveChainRef.current
        .then(async () => {
          if (empty) {
            await ClearOpsDraft()
            if (mountedRef.current && draftIdRef.current !== null) setDraftIdSync(null)
            return
          }
          const saved = await SaveOpsDraft({ id: draftIdRef.current ?? undefined, ...batch })
          if (mountedRef.current && saved?.id) setDraftIdSync(saved.id)
        })
        .catch((error: unknown) => {
          if (!mountedRef.current || warnedRef.current) return
          warnedRef.current = true
          toast.warning(`这批素材没能存到本机（${getErrorMessage(error)}）。刷新会丢，先别关窗口。`)
        })
    }, 300)
  }, [
    analysisModel,
    brief,
    briefModel,
    hydrated,
    insight,
    items,
    keywordInput,
    keywords,
    limit,
    notes,
    profile,
    runId,
    runTitle,
    setDraftIdSync,
  ])

  const refreshHistory = useCallback(async () => {
    try {
      const rows = await ListOpsRuns(HISTORY_LIMIT)
      setHistory(
        (rows ?? []).map((row) => ({
          id: row.id,
          title: row.title,
          itemCount: row.itemCount,
          selected: row.selected,
          hasBrief: row.hasBrief,
          updatedAt: row.updatedAt,
        })),
      )
      setHistoryError('')
    } catch (error) {
      setHistoryError(getErrorMessage(error))
    }
  }, [])

  useEffect(() => {
    void refreshHistory()
  }, [refreshHistory])

  const shortlist = useMemo(
    () =>
      buildShortlist(
        items.map((item) => ({ ...item, analysis: item.analysis })),
        OPS_SHORTLIST_LIMIT,
      ),
    [items],
  )

  const selectedCount = items.filter((item) => item.selected).length
  const analyzedCount = items.filter((item) => item.analysis?.worth != null).length
  const recommendedCount = items.filter((item) => isWorthSelected(item.analysis?.worth ?? null)).length

  const resetDraft = useCallback(() => {
    setItems([])
    setNotes([])
    setInsight(null)
    setBrief('')
    setBriefModel('')
    setAnalysisModel('')
    setRunId(null)
    setRunTitle('')
    setProgress(null)
    // 上面那批 setState 落定后，写盘 effect 会看到空批次而调 ClearOpsDraft()；
    // 这里再显式清一次，是为了让「清空」这个动作本身就有明确后果，不完全依赖
    // 后续渲染时机。同时掐掉还没到点的延迟写盘：否则它会在清库之后把旧的一批又写回来。
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    setDraftIdSync(null)
    liveDraftRef.current = false
    // 排进同一条串行队列：采集紧接着会写一份新现场，清库要是晚到一步，就会把刚
    // 写进去的新现场删掉。串起来保证「先清后写」。
    saveChainRef.current = saveChainRef.current
      .then(() => ClearOpsDraft())
      .catch(() => {
        // 清库失败不该打断「清空」这个动作本身：页面已经空了，下次写盘会再试一次。
      })
  }, [setDraftIdSync])

  /**
   * 采集。
   *
   * 与改造前的差别：**成功之后**才清掉上一批结果。原来一按下按钮就 reset，
   * 请求失败（没网、官网没接服务）会把用户正在看的一整批素材连带简报一起清空，
   * 而他其实什么都还没拿到。
   */
  const collect = useCallback(async () => {
    if (keywords.length === 0) {
      toast.error('先填至少一个关键词')
      return
    }
    setStage('collecting')
    try {
      const result = await CollectSignal({ keywords, profile: profile.trim(), limit })
      if (!result) throw new Error('采集没有返回结果')

      resetDraft()
      const collected = (result.items ?? []).map(toDraft)
      // 采集成功 = 手上有新的一批未归档内容：从这里开始照常写草稿。
      liveDraftRef.current = true
      setItems(collected)
      setRunTitle(keywords.join(' · '))
      setInsight({
        requestId: result.requestId ?? '',
        cached: Boolean(result.cached),
        degraded: result.degraded ?? [],
        profile: result.profile ?? null,
        usage: result.usage ?? null,
      })

      const messages: string[] = []
      if ((result.degraded ?? []).length > 0) {
        messages.push(`有检索源没取到结果：${(result.degraded ?? []).join('、')}。这次的条目可能不全。`)
      }
      if (result.cached) messages.push('这份结果来自服务端缓存，不是刚抓的。')
      setNotes(messages)
      if (collected.length === 0) {
        toast.warning('这次没采集到条目，换个关键词试试')
      } else {
        toast.success(`采集到 ${collected.length} 条素材`)
      }
    } catch (error) {
      toast.error(`采集失败：${getErrorMessage(error)}`)
    } finally {
      setStage('idle')
    }
  }, [keywords, limit, profile, resetDraft])

  /**
   * 手动添加一条素材：抓链接正文 → 本机模型提炼 → 追加进当前这批。
   *
   * 与「采集」的关键差别是**不清空已有结果**：采集是换一批，手动添加是往里加一条。
   * 用户在采回来的 12 条里补一篇自己刚好看到的文章，是这个功能最常见的用法，
   * 清空就把它变成了「换一批」。
   *
   * 不在这一步单独存档：加进来的条目跟采集条目一起进现场的草稿（`SaveOpsDraft`），
   * 点「分析」时再整批归档。多写一条独立存档反而会让历史里出现一堆只有一条内容的
   * 碎片任务。
   *
   * 这个版本**不弹 toast**，只回结构化结果 —— 它会同时被界面按钮和 AI 工具调用，
   * 而 AI 的调用结果要回到对话里，不该在用户眼前炸一串提示。界面那层由
   * `addManualLink` 包一遍再弹。
   */
  const addLink = useCallback(
    async (rawURL: string): Promise<AddLinkOutcome> => {
      const target = rawURL.trim()
      if (!target) return { ok: false, reason: '先粘贴一个链接' }
      setStage('adding')
      try {
        const page = await FetchURLContent(target)
        if (!page) throw new Error('抓取没有返回结果')
        if (!page.content?.trim()) {
          throw new Error('这个链接没抓到正文，可能需要登录或者是纯图片页')
        }

        const extracted = await extractSignalFromURL({
          url: page.url || target,
          content: page.content,
          pageTitle: page.title,
          siteName: page.siteName,
          publishedAt: page.publishedAt,
          // 抓取时顺手收下的配图候选：模型只在里面挑，不会自己编地址。
          images: (page.images ?? []).map((image) => ({
            url: image.url,
            alt: image.alt,
            width: image.width,
            height: image.height,
          })),
          profile: profile.trim(),
        })

        const draft: DraftItem = {
          title: extracted.title,
          summary: extracted.summary,
          url: page.url || target,
          platform: extracted.platform,
          publishedAt: extracted.publishedAt,
          // 手动添加的条目没有服务端原始分，用 0 表示「不参与原始顺序的排序」，
          // 界面上会显示成「手动添加」而不是「原始分 0」。
          score: 0,
          signals: manualSignals({
            url: page.url || target,
            chars: page.content.length,
            truncated: Boolean(page.truncated),
            model: extracted.model,
            cover: extracted.cover,
            images: extracted.images,
          }),
          analysis: null,
          selected: false,
        }

        // 去重查的是**当前快照**，不走 setItems 的 updater：updater 里的副作用要等
        // React 渲染时才执行，用它回填一个「有没有重复」的布尔值，读到的永远是初始值。
        // 这里对 items 只可能有两种并发：采集与添加互斥（stage 非 idle 时按钮全禁用），
        // 所以拿闭包里的快照判断是安全的。
        if (items.some((item) => topicKey(item) === topicKey(draft))) {
          return { ok: false, reason: '这条链接已经在列表里了' }
        }

        const index = items.length
        // 手动加进来的这条也是「还没归档的现场」：哪怕之前是空页面，从这里开始要存。
        liveDraftRef.current = true
        setItems((current) => [...current, draft])
        if (!runTitle.trim()) setRunTitle(draft.title)
        return {
          ok: true,
          index,
          title: draft.title,
          summary: draft.summary,
          platform: draft.platform,
        }
      } catch (error) {
        return { ok: false, reason: getErrorMessage(error) }
      } finally {
        setStage('idle')
      }
    },
    [items, profile, runTitle],
  )

  /** 界面用的加法：包一层提示，回「加没加上」给弹层决定关不关。 */
  const addManualLink = useCallback(
    async (rawURL: string) => {
      const outcome = await addLink(rawURL)
      if (outcome.ok) {
        toast.success('已添加一条素材')
        return true
      }
      // 警告与错误的区别只在语气：重复是用户自己的操作、抓取失败是外部原因。
      if (outcome.reason.includes('已经在列表里')) toast.warning(outcome.reason)
      else toast.error(`添加失败：${outcome.reason}`)
      return false
    },
    [addLink],
  )

  /** 分析。分析完就落盘：这是最有价值的一步，用户很少会点「保存」。 */
  const analyze = useCallback(async () => {
    if (items.length === 0) return
    setStage('analyzing')
    setProgress({ done: 0, total: items.length })
    try {
      const outcome = await analyzeItems(profile.trim(), items, (done, total) => {
        setProgress({ done, total })
      })
      setItems((current) =>
        current.map((item, index) => {
          const analysis = outcome.results[index] ?? null
          return {
            ...item,
            analysis,
            selected: analysis ? isWorthSelected(analysis.worth) : false,
          }
        }),
      )
      setAnalysisModel(outcome.model)
      if (outcome.note) setNotes((current) => [...current, outcome.note])

      const saved = await SaveOpsRun({
        // 带着草稿 id 回来：`SaveOpsRun` 会把它原地转成归档（draft 置 false），
        // 所以「采了一批 → 还没分析时刷新」和「分析后进历史」用的是同一条记录，
        // 不会出现一份多余的残留现场。
        id: draftIdRef.current ?? runId ?? undefined,
        title: runTitle || keywords.join(' · '),
        keywords,
        profile: profile.trim(),
        // 上游归纳出的画像与请求号一起存档：日后回看「当时它把我理解成什么」才有据可查。
        derivedProfile: insight?.profile
          ? (insight.profile as unknown as Record<string, unknown>)
          : undefined,
        requestId: insight?.requestId || undefined,
        degraded: outcome.degraded ? [outcome.note || '部分问题降级'] : [],
        items: items.map((item, index) => toSavedItem(item, outcome.results[index] ?? null)),
      })
      // 归档之后这份现场就不存在了：清掉 id，下次写盘要新建一条，
      // 否则会拿着一个已归档的 id 去写草稿（Go 侧会直接报错拒绝）。
      setDraftIdSync(null)
      // 页面上这 12 条现在是「档案里那一份」，不再是待恢复的现场。不关掉这个开关，
      // 写盘 effect 会在下一轮把刚归档的内容原样存成一份草稿。
      // 同时掐掉在途的写盘定时器——它握着的正是归档前那份快照。
      liveDraftRef.current = false
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      setRunId(saved.id)
      setRunTitle(saved.title)
      await refreshHistory()
      toast.success('分析完成，结果已存到本机')
    } catch (error) {
      toast.error(`分析失败：${getErrorMessage(error)}`)
    } finally {
      setProgress(null)
      setStage('idle')
    }
  }, [items, keywords, profile, refreshHistory, runId, runTitle, insight, setDraftIdSync])

  /** 蒸馏：只喂精选，写完直接存盘（蒸馏常发生在采完很久之后）。 */
  const distill = useCallback(async () => {
    if (shortlist.length === 0) {
      toast.error('先做一次分析，再蒸馏')
      return
    }
    setStage('distilling')
    try {
      const outcome = await distillBrief({
        profile: profile.trim(),
        keywords,
        entries: shortlist.map((item) => ({
          title: item.title,
          summary: item.summary,
          url: item.url,
          platform: item.platform,
          worth: item.analysis?.worth ?? null,
          angle: item.analysis?.angle ?? '',
          heat: item.analysis?.heat ?? null,
        })),
        analysisNote: notes.join(' '),
      })
      setBrief(outcome.markdown)
      setBriefModel(outcome.model)
      if (runId) {
        try {
          await SaveOpsBrief(
            runId,
            { markdown: outcome.markdown, model: outcome.model, generatedAt: new Date().toISOString() },
            outcome.model,
          )
          await refreshHistory()
        } catch (error) {
          toast.error(`简报没能存下来：${getErrorMessage(error)}`)
        }
      }
      // 蒸馏的目的就是看简报：直接把用户送到能读、能复制的那一页。
      setTab('topics')
      toast.success('选题简报已生成')
    } catch (error) {
      toast.error(`蒸馏失败：${getErrorMessage(error)}`)
    } finally {
      setStage('idle')
    }
  }, [keywords, notes, profile, refreshHistory, runId, shortlist])

  const openRun = useCallback(
    async (id: string) => {
      if (busy) return
      try {
        const run = await GetOpsRun(id)
        setItems(fromSavedItems(run.items))
        setKeywordInput((run.keywords ?? []).join(', '))
        setProfile(run.profile ?? '')
        setRunId(run.id)
        // 页面上现在摆的是某条历史任务，不是「还没归档的现场」：清掉草稿 id 并关掉
        // 写盘开关，免得下一次编辑把这条已归档的任务当成草稿再存一遍。
        // 用户接着手动加一条素材时，`addLink` 会重新打开开关。
        setDraftIdSync(null)
        liveDraftRef.current = false
        setRunTitle(run.title)
        setBrief(typeof run.brief?.markdown === 'string' ? run.brief.markdown : '')
        setBriefModel(run.briefModel ?? '')
        const derived = (run.derivedProfile ?? null) as unknown as SignalInsight['profile']
        setInsight(
          derived || run.requestId
            ? {
                requestId: run.requestId ?? '',
                cached: false,
                degraded: [],
                profile: derived,
                // 用量没有存档：历史任务只还原「当时的画像」，不伪造一份 token 账。
                usage: null,
              }
            : null,
        )
        const degraded = run.degraded ?? []
        setNotes(degraded.length > 0 ? [`上次分析时：${degraded.join('、')}`] : [])
        setProgress(null)
        setTab('radar')
      } catch (error) {
        toast.error(`打开失败：${getErrorMessage(error)}`)
      }
    },
    [busy, setDraftIdSync],
  )

  const deleteRun = useCallback(
    async (id: string) => {
      try {
        await DeleteOpsRun(id)
        if (runId === id) resetDraft()
        await refreshHistory()
      } catch (error) {
        toast.error(`删除失败：${getErrorMessage(error)}`)
      }
    },
    [refreshHistory, resetDraft, runId],
  )

  const toggleSelected = useCallback((index: number) => {
    setItems((current) =>
      current.map((item, position) =>
        position === index ? { ...item, selected: !item.selected } : item,
      ),
    )
  }, [])

  /** 把可见的那批一次性设为选中/取消。传 index 列表而不是布尔值，筛选后的「全选」才对。 */
  const setSelection = useCallback((indexes: number[], selected: boolean) => {
    const target = new Set(indexes)
    setItems((current) =>
      current.map((item, position) => (target.has(position) ? { ...item, selected } : item)),
    )
  }, [])

  const setStatus = useCallback((key: string, status: TopicStatus) => {
    if (!key) return
    setTopicStatus((current) => ({ ...current, [key]: status }))
  }, [])

  const savePreset = useCallback((name: string) => {
    const text = profile.trim()
    if (!text) {
      toast.error('先把账号定位写下来，再存成预设')
      return
    }
    const label = name.trim() || `预设 ${new Date().toLocaleDateString()}`
    setPresets((current) => [
      { id: newPresetId(), name: label, text, savedAt: new Date().toISOString() },
      ...current,
    ])
    toast.success(`已保存预设「${label}」`)
  }, [profile])

  const removePreset = useCallback((id: string) => {
    setPresets((current) => current.filter((preset) => preset.id !== id))
  }, [])

  const applyPreset = useCallback((preset: ProfilePreset) => {
    setProfile(preset.text)
    toast.success(`已套用「${preset.name}」`)
  }, [])

  return {
    // 页签
    tab,
    setTab,
    // 采集参数
    keywordInput,
    setKeywordInput,
    profile,
    setProfile,
    limit,
    setLimit,
    keywords,
    // 流程状态
    stage,
    busy,
    progress,
    items,
    notes,
    insight,
    runId,
    runTitle,
    // 分析 / 简报
    shortlist,
    brief,
    briefModel,
    analysisModel,
    selectedCount,
    analyzedCount,
    recommendedCount,
    // 历史
    history,
    historyError,
    refreshHistory,
    // 本地工作流
    topicStatus,
    setStatus,
    presets,
    savePreset,
    removePreset,
    applyPreset,
    // 动作
    resetDraft,
    collect,
    addManualLink,
    addLink,
    analyze,
    distill,
    openRun,
    deleteRun,
    toggleSelected,
    setSelection,
  }
}

export type OpsWorkspace = ReturnType<typeof useOpsWorkspace>
