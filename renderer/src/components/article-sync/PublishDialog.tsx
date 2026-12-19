'use client'

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ChevronRight, Cloud, EyeOff, Globe, Link2, Loader2, UploadCloud } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getDraftRecord } from '@/lib/db/client-db'
import { getErrorMessage } from '@/lib/session/auth-errors'
import { cn, formatRelativeTimeLabel } from '@/lib/utils'
import {
  PendingUploadsError,
  PublishConflictError,
  getRemoteRef,
  getRemotePhotoIds,
  hasLocalChangesOn,
  hasPendingUploadsRunner,
  pendingUploadIdsOf,
  runPendingUploads,
  type RemoteTarget,
  type Visibility,
} from '@/lib/article-sync/index'
import { useArticleSync } from '@/store/article-sync'
import { SyncDrawer } from './SyncDrawer'
import { PublishMountSection } from './PublishMountSection'

type VisibilityMap = Partial<Record<RemoteTarget, Visibility>>

/**
 * 发布方式：主平台 + 是否再对官网做「次」备份（每次发布临时选，不按文章记忆）。
 *
 * - `site`：只发个人站点（图片存站点）。
 * - `site_mo_backup`：先发个人站点，再把文章备份到官网；正文复用站点上的完整图片链接，
 *   官网不存图、photoIds 留空，只保存文章 id 供后续再同步。
 * - `mo`：只发官网，图片上传到官网图床。
 * - `both`：站点与官网各发一份、各自存图，互不影响。
 *
 * 「主/次」语义：主 = `site`（次 = 官网备份）；主 = `mo` 时次不可选（即只发官网）；
 * 两者都 = 两边分别独立发。故：次 = 官网备份、两者都 都要求已连接自部署站点。
 */
type PublishPlatform = 'site' | 'site_mo_backup' | 'mo' | 'both'
/** 官网那一份的图片来源：`site` = 复用自部署站点图（官网不存图）；`own` = 官网图床。 */
type MoImageSource = 'own' | 'site'

const PLATFORM_ORDER: PublishPlatform[] = ['site', 'site_mo_backup', 'mo', 'both']

/** 某个发布方式要写哪些目标。 */
const PLATFORM_TARGETS: Record<PublishPlatform, RemoteTarget[]> = {
  site: ['site'],
  site_mo_backup: ['site', 'mo'],
  mo: ['mo'],
  both: ['site', 'mo'],
}

/** 官网这一份的图片来源：只有「个人站点 + 官网备份」复用站点图，其余走官网图床。 */
function moImageSourceOf(platform: PublishPlatform | null): MoImageSource {
  return platform === 'site_mo_backup' ? 'site' : 'own'
}

/** 某个发布方式当前还缺哪些平台的连接（按目标顺序）；空数组 = 可以发布。 */
function missingTargetsOf(platform: PublishPlatform, availableTargets: RemoteTarget[]): RemoteTarget[] {
  return PLATFORM_TARGETS[platform].filter((target) => !availableTargets.includes(target))
}

/**
 * 连接站点弹窗要压过发布抽屉（`SyncDrawer` 是 z-[130]）：抽屉保持打开，
 * 连接成功后它随 `availableTargets` 更新，用户刚才点的发布方式仍处于选中态。
 */
const CONNECT_DIALOG_LAYER_Z = 140

/**
 * 打开时的默认方式：按已连接的目标与已发布过的目标推断；一个目标都没连时先不选，
 * 由用户点某个发布方式（缺站点连接会直接弹出连接站点窗口）再继续。
 */
function defaultPlatform(
  draft: Record<string, unknown> | null,
  canSite: boolean,
  canMo: boolean,
): PublishPlatform | null {
  if (!canSite && !canMo) return null
  if (!(canSite && canMo)) return canSite ? 'site' : 'mo'
  const siteRef = getRemoteRef(draft, 'site')
  const moRef = getRemoteRef(draft, 'mo')
  if (siteRef && moRef) {
    // 两个目标都有副本时，靠官网那一份的 `imageSource` 分清上次是「备份」还是「两边都发」：
    // `site` = 官网正文引用站点图（备份），`own` = 官网图床（两边各自存图）。
    return moRef.imageSource === 'site' ? 'site_mo_backup' : 'both'
  }
  if (siteRef) return 'site'
  if (moRef) return 'mo'
  return 'site_mo_backup'
}

/**
 * 发布确认弹窗：先选**发布方式**（主 / 次 / 两者都），再按该方式涉及的平台逐个设置可见性，
 * 然后依次发布。发布是唯一产生远端写的动作；编辑期不写远端。
 * - 可见性默认取该目标上次发布时的 `isPublished`（没发布过默认公开），避免把一篇「不可见」
 *   的文章重发时误设成公开。
 * - 发布方式始终四种都显示：依赖未连接平台的方式不会被隐藏，卡片上直接标出缺
 *   「个人站点未连接 / MO 云未登录」；点需要站点的方式会就地弹出连接站点弹窗，
 *   连接成功后随连接状态更新为可用，并保留刚才选中的方式。
 * - 正文里还有未上传占位图、且编辑器注册了补传入口时，主按钮直接变成「上传 N 张图并发布」；
 *   预判不到（或草稿变了）时仍由 `PendingUploadsError` 兜底。
 * - 某个目标命中冲突门禁（`PublishConflictError`）只影响它自己：交给调用方打开冲突面板，
 *   其余目标照常发布。
 */
/** 一个目标当前的落地情况：有没有远端副本、那一份是不是对外可见、本地在那之后又改过没有。 */
interface TargetState {
  status: 'published' | 'invisible' | 'unpublished'
  /** 上次同步到该目标的时刻（0 = 没同步过）。 */
  syncedAt: number
  dirty: boolean
}

function targetStateOf(record: Record<string, unknown> | null, target: RemoteTarget): TargetState {
  const ref = getRemoteRef(record, target)
  if (!ref) return { status: 'unpublished', syncedAt: 0, dirty: false }
  return {
    status: ref.isPublished ? 'published' : 'invisible',
    syncedAt: ref.syncedAt ?? 0,
    dirty: hasLocalChangesOn(record, target),
  }
}

/**
 * 官网那份是不是「从站点拷过去」的备份。
 *
 * 权威来源是 `RemoteRef.imageSource`：发布时按「官网备份 → 图片只传站点、官网不存图」这个事实
 * 写进基线（见 publish.ts 的 backup 分支），`own` / `site` 二选一，直接读它最准。
 *
 * 只有老记录（该字段上线之前发布的）才退回推断：官网侧没有任何自己的图片映射、而站点侧有，
 * 就认为是站点派生来的备份。纯文字稿两边都是空映射，这种情况判不出来，按「各自独立」画 ——
 * 这正是加字段的原因，推断只能兜底，不能当结论。
 */
function isMoBackupOfSite(record: Record<string, unknown> | null): boolean {
  const moRef = getRemoteRef(record, 'mo')
  if (moRef?.imageSource === 'site') return true
  if (moRef?.imageSource === 'own') return false
  return (
    Object.keys(getRemotePhotoIds(record, 'mo')).length === 0 &&
    Object.keys(getRemotePhotoIds(record, 'site')).length > 0
  )
}

/**
 * 「已发布到哪里」的节点图 —— 用画布节点表示**现状**，不是用来选发布方式的。
 *
 * 每个目标画成一个节点，三种状态用三种形态说话：
 *   · 已发布：实心节点（`bg-primary`），一眼看到「这篇在那有东西」；
 *   · 不可见：描边节点 + EyeOff —— 发过，但别人看不到（远端是草稿态）；
 *   · 未发布：虚线空壳 + 灰字，只是告诉人「这里还没有」，不抢注意力。
 * 关系用连线表达：官网那份若是从站点拷过去的备份（正文引用站点的图、官网侧没有自己的
 * 图片映射），就在站点 → 官网之间画一条虚线箭头；两边各自发则两个节点并排、不连线。
 */
function GraphNode({
  target,
  state,
  t,
  port,
}: {
  target: RemoteTarget
  state: TargetState
  t: (key: string) => string
  /** 有连线时节点朝哪一侧露一个端口（画布节点的小圆点），没有连线就不画。 */
  port?: 'in' | 'out'
}) {
  const Icon = target === 'mo' ? Cloud : Globe
  const label = target === 'mo' ? t('admin.articleSync.node_mo') : t('admin.articleSync.target_site')
  const statusText =
    state.status === 'published'
      ? t('admin.articleSync.target_published')
      : state.status === 'invisible'
        ? t('admin.articleSync.target_invisible')
        : t('admin.articleSync.target_unpublished')
  const filled = state.status === 'published'
  return (
    <span
      className={cn(
        'relative flex w-[108px] shrink-0 flex-col gap-0.5 rounded-md border px-2.5 py-2 shadow-sm',
        filled && 'border-primary bg-primary text-primary-foreground',
        state.status === 'invisible' && 'border-foreground/45 bg-card text-foreground',
        state.status === 'unpublished' && 'border-dashed border-border bg-card/80 text-muted-foreground shadow-none',
      )}
    >
      {/* 节点的标题行与状态行分开，像画布节点那样「名字大、meta 小」，而不是把状态另挂到节点外面。 */}
      <span className="flex min-w-0 items-center gap-1.5 text-label-sm font-medium">
        {state.status === 'invisible' ? (
          <EyeOff className={cn('size-3.5 shrink-0', filled ? 'opacity-80' : 'opacity-70')} />
        ) : (
          <Icon className={cn('size-3.5 shrink-0', filled ? 'opacity-80' : 'opacity-60')} />
        )}
        <span className="truncate">{label}</span>
      </span>
      <span
        className={cn(
          'truncate text-nano leading-tight',
          filled ? 'text-primary-foreground/70' : 'text-muted-foreground',
        )}
      >
        {statusText}
        {state.syncedAt > 0 ? ` · ${formatRelativeTimeLabel(state.syncedAt, t)}` : ''}
        {state.dirty ? ` · ${t('admin.articleSync.local_modified')}` : ''}
      </span>
      {port === 'out' ? (
        <span className="absolute -right-[3px] top-1/2 size-1.5 -translate-y-1/2 rounded-full bg-foreground/50" />
      ) : null}
      {port === 'in' ? (
        <span className="absolute -left-[3px] top-1/2 size-1.5 -translate-y-1/2 rounded-full bg-foreground/50" />
      ) : null}
    </span>
  )
}

/** 节点之间的派生连线：虚线 + 箭头 + 一句动作说明（「备份」），两端各接一个节点端口。 */
function GraphEdge({ label }: { label: string }) {
  return (
    <span className="mx-1 flex w-10 shrink-0 flex-col items-center gap-0.5">
      <span className="text-nano leading-none text-muted-foreground">{label}</span>
      <span className="flex items-center">
        <span className="h-px w-6 border-t border-dashed border-foreground/50" />
        <ChevronRight className="-ml-1 size-3 text-foreground/60" />
      </span>
    </span>
  )
}

export function PublishDialog({
  isOpen,
  draftKey,
  availableTargets,
  onClose,
  onConflict,
  onOpenConnect,
  t,
}: {
  isOpen: boolean
  draftKey: string | null
  availableTargets: RemoteTarget[]
  onClose: () => void
  onConflict: (key: string, target: RemoteTarget) => void
  /** 没有可用目标时打开「连接站点」弹窗的入口；`layerZ` 为当前浮层层级（缺省走弹窗默认层级）。 */
  onOpenConnect?: (layerZ?: number) => void
  t: (key: string) => string
}) {
  const publishDraft = useArticleSync((state) => state.publishDraft)
  const publishBusy = useArticleSync((state) => state.publishBusy)
  const publishProgress = useArticleSync((state) => state.publishProgress)
  /** 打开时读到的本地草稿（取每目标基线、预判待传图片）。 */
  const [record, setRecord] = useState<Record<string, unknown> | null>(null)
  /** 本次发布方式（主 / 次 / 两者都）；每次打开按已发布状态给默认值。 */
  const [platform, setPlatform] = useState<PublishPlatform | null>(null)
  /**
   * 用户亲手点过的发布方式。连接状态变化（比如刚连上个人站点）会重跑读取草稿的 effect，
   * 这时保留他点的那个，而不是被「按当前连接推断」的默认值换掉。
   */
  const chosenPlatformRef = useRef<PublishPlatform | null>(null)
  const loadedDraftKeyRef = useRef<string | null>(null)
  const [visibilityByTarget, setVisibilityByTarget] = useState<VisibilityMap>({})
  /** 兜底：发布时才发现的待传占位图数量（非 null = 主按钮切到「上传并发布」）。 */
  const [fallbackPendingCount, setFallbackPendingCount] = useState<number | null>(null)
  /** 依次发布时，当前正在发的那个目标。 */
  const [activeTarget, setActiveTarget] = useState<RemoteTarget | null>(null)

  const busy = publishBusy || activeTarget !== null
  const canSite = availableTargets.includes('site')
  const canMo = availableTargets.includes('mo')
  const targetLabel = (target: RemoteTarget) =>
    target === 'mo' ? t('admin.articleSync.target_mo') : t('admin.articleSync.target_site')

  // 打开 / 换文章时重读草稿并按基线重算默认值；上一次的提问与选择一并丢掉。
  useEffect(() => {
    setFallbackPendingCount(null)
    if (!isOpen || !draftKey) {
      chosenPlatformRef.current = null
      loadedDraftKeyRef.current = null
      setRecord(null)
      setPlatform(null)
      return
    }
    // 换了一篇文章：上一轮亲手点的发布方式不沿用。
    if (loadedDraftKeyRef.current !== draftKey) {
      loadedDraftKeyRef.current = draftKey
      chosenPlatformRef.current = null
    }
    let cancelled = false
    void getDraftRecord(draftKey)
      .then((loaded) => {
        if (cancelled) return
        const draft = loaded ?? null
        setRecord(draft)
        const visibility: VisibilityMap = {}
        for (const target of availableTargets) {
          const ref = getRemoteRef(draft, target)
          visibility[target] = ref && !ref.isPublished ? 'draft' : 'public'
        }
        setVisibilityByTarget(visibility)
        // 连接成功后 availableTargets 会变、effect 重跑：用户点过的方式保留，
        // 没点过才按连接状态与发布基线重新给默认值。
        setPlatform(chosenPlatformRef.current ?? defaultPlatform(draft, canSite, canMo))
      })
      .catch((error) => {
        if (!cancelled) toast.error(getErrorMessage(error))
      })
    return () => {
      cancelled = true
    }
    // canSite / canMo 由 availableTargets 派生，已在依赖里。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableTargets, draftKey, isOpen])

  /** 打开时就能预判的待传占位图数量（需要编辑器注册了补传入口才有意义）。 */
  const pendingCount = useMemo(() => {
    if (fallbackPendingCount !== null) return fallbackPendingCount
    if (!draftKey || !record || !hasPendingUploadsRunner(draftKey)) return 0
    return pendingUploadIdsOf(record).length
  }, [draftKey, fallbackPendingCount, record])

  /** 当前发布方式还缺哪些平台的连接；空数组 = 可以发布。 */
  const platformMissing = useMemo<RemoteTarget[]>(
    () => (platform ? missingTargetsOf(platform, availableTargets) : []),
    [availableTargets, platform],
  )
  const platformReady = !!platform && platformMissing.length === 0

  /** 当前发布方式要写、且已就绪的全部目标（保序）；缺任一平台时为空，绝不半套发布。 */
  const platformTargets = useMemo<RemoteTarget[]>(
    () => (platform && platformReady ? PLATFORM_TARGETS[platform] : []),
    [platform, platformReady],
  )

  /**
   * 点一个发布方式：先选中；若它依赖未连接的平台则当场引导。
   * - 缺个人站点 → 打开连接站点弹窗（悬在抽屉之上）；连接成功后这里随连接状态自动更新，
   *   刚才点的方式保持选中，补上可见性设置并可发布。
   * - 缺 MO 云登录 → 没有可复用的登录弹窗，给一条提示（卡片上也标着未登录）。
   */
  const handleSelectPlatform = (option: PublishPlatform) => {
    if (busy) return
    chosenPlatformRef.current = option
    setPlatform(option)
    const missing = missingTargetsOf(option, availableTargets)
    if (missing.includes('site')) {
      onOpenConnect?.(CONNECT_DIALOG_LAYER_Z)
      return
    }
    if (missing.includes('mo')) {
      toast.info(t('admin.articleSync.platform_login_mo_hint'))
    }
  }

  const close = () => {
    if (busy) return
    onClose()
  }

  /**
   * 发布一个目标并把结果汇报给 toast（`toastId` 给定时复用那条常驻 toast）。
   * 返回 `'pending'` 表示被待传占位图拦下且可以就地补传 —— 交给调用方决定是否转去上传。
   */
  const publishOne = async (
    key: string,
    target: RemoteTarget,
    moImageSource: MoImageSource,
    toastId?: string | number,
  ): Promise<'ok' | 'conflict' | 'pending' | 'error'> => {
    const mode = visibilityByTarget[target] ?? 'public'
    const unsubscribe = toastId === undefined
      ? () => undefined
      : useArticleSync.subscribe((state) => {
          const progress = state.publishProgress
          if (!progress || progress.total <= 0) return
          toast.loading(
            t('admin.articleSync.uploading').replace('{done}', String(progress.done)).replace('{total}', String(progress.total)),
            { id: toastId },
          )
        })
    setActiveTarget(target)
    try {
      await publishDraft(key, {
        target,
        visibility: mode,
        moImageSource: target === 'mo' ? moImageSource : undefined,
      })
      toast.success(t('admin.articleSync.publish_success').replace('{target}', targetLabel(target)), toastId === undefined ? undefined : { id: toastId })
      return 'ok'
    } catch (error) {
      // 冲突交给冲突面板处理，别留一条转不完的 toast。
      if (error instanceof PublishConflictError) {
        if (toastId !== undefined) toast.dismiss(toastId)
        onConflict(key, target)
        return 'conflict'
      }
      if (error instanceof PendingUploadsError && hasPendingUploadsRunner(key)) {
        if (toastId !== undefined) toast.dismiss(toastId)
        setFallbackPendingCount(error.uploadIds.length)
        return 'pending'
      }
      const message = `${targetLabel(target)}：${getErrorMessage(error)}`
      if (toastId === undefined) toast.error(message)
      else toast.error(message, { id: toastId })
      return 'error'
    } finally {
      unsubscribe()
      setActiveTarget(null)
    }
  }

  const handlePublish = async () => {
    if (!draftKey || !platform || !platformReady || platformTargets.length === 0) return
    const key = draftKey
    const moImageSource = moImageSourceOf(platform)
    for (const target of platformTargets) {
      const outcome = await publishOne(key, target, moImageSource)
      // 待传占位图对每个目标都一样：停下来让弹窗换成「上传并发布」，其余目标一起等。
      if (outcome === 'pending') return
    }
    // 成功 / 冲突 / 失败都已各自 toast（冲突另开冲突面板），弹窗收起。
    onClose()
  }

  /**
   * 把正文里的占位图传完，再就着同一份方式 / 可见性依次发布。
   *
   * 这里立刻收起弹窗：上传可能持续很久，一个挡在编辑器前的模态最碍事 —— 逐项进度本来
   * 就在编辑器的素材库面板里（见 lib/article-sync/pending-uploads.ts 的说明），整体进度
   * 与结果交给一条常驻 toast，于是用户能一边等着一边继续看正文。
   */
  const handleUploadAndPublish = async () => {
    if (!draftKey || !platform || !platformReady || platformTargets.length === 0) return
    const key = draftKey
    const targets = platformTargets
    const moImageSource = moImageSourceOf(platform)
    const count = pendingCount
    setFallbackPendingCount(null)
    onClose()
    const toastId = toast.loading(t('admin.articleSync.uploading_pending_images').replace('{count}', String(count)))
    try {
      const allUploaded = await runPendingUploads(key)
      if (!allUploaded) {
        toast.error(t('admin.articleSync.pending_uploads_failed'), { id: toastId })
        return
      }
      toast.dismiss(toastId)
      for (const target of targets) {
        await publishOne(key, target, moImageSource, toast.loading(t('admin.articleSync.publishing')))
      }
    } catch (error) {
      toast.error(getErrorMessage(error), { id: toastId })
    }
  }

  const uploadFirst = pendingCount > 0 && !!draftKey && hasPendingUploadsRunner(draftKey)

  /** 「已发布到哪里」画哪几个节点：固定按 站点 → 官网 的顺序，只画当前可用的目标。 */
  const graphTargets = useMemo(
    () => (['site', 'mo'] as RemoteTarget[]).filter((target) => availableTargets.includes(target)),
    [availableTargets],
  )
  /** 只有两边都真有远端副本、且官网那份是从站点派生来的，才画那条「备份」连线。 */
  const moBackedUpFromSite =
    !!record && !!getRemoteRef(record, 'site') && !!getRemoteRef(record, 'mo') && isMoBackupOfSite(record)

  return (
    <SyncDrawer
      isOpen={isOpen && !!draftKey}
      title={t('admin.articleSync.publish_title')}
      onClose={close}
      closeLabel={t('common.close')}
      anchorSelector="[data-publish-region]"
      footer={
        <>
          <Button onClick={close} disabled={busy} variant="outline" size="sm">
            {t('common.cancel')}
          </Button>
          <Button
            onClick={() => void (uploadFirst ? handleUploadAndPublish() : handlePublish())}
            disabled={busy || !draftKey || !platformReady}
            variant="default"
            size="sm"
          >
            {busy ? <Loader2 className="animate-spin" /> : <UploadCloud />}
            {busy
              ? t('admin.articleSync.publishing')
              : uploadFirst
                ? t('admin.articleSync.upload_n_and_publish').replace('{count}', String(pendingCount))
                : t('admin.articleSync.publish')}
          </Button>
        </>
      }
    >
      {/* 这一屏是「看一眼现状 + 做一次选择」，不是配置面板：三段信息各压到一行，
          说明收进副行、状态收进节点、选项收进网格，避免一排两个字的卡片把视线拉平。 */}
      <p className="mb-3 text-label-sm leading-4 text-muted-foreground">
        {t('admin.articleSync.publish_hint')}
      </p>

      <div className="flex flex-col gap-4">
          {/* 草稿记录是异步读的（`record` 为 null 时还没有基线），没读到之前整块不画：
              否则会先闪一遍「全是未发布」，再变成真的已发布。没有已连接的目标时也不画。 */}
          {record && graphTargets.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-label-sm font-bold uppercase tracking-widest text-muted-foreground">
                {t('admin.articleSync.publish_state')}
              </span>
              {/* 这块做成一小片画布：点阵底纹 + 带端口的节点 + 虚线连线，与设计画布同一套视觉语言。
                  为什么在这里用画布而不是列表：这张图要回答的是「发到了哪几处、彼此什么关系」，
                  关系本身是拓扑问题 —— 「站点 → 官网备份」与「两边各自独立」在列表里长一个样，
                  画成图之后不用读文字，看有没有箭头就知道。 */}
              <div
                className="rounded-lg border border-border bg-muted/25 px-3 py-3"
                style={{
                  backgroundImage:
                    'radial-gradient(circle, color-mix(in srgb, var(--foreground) 14%, transparent) 1px, transparent 1px)',
                  backgroundSize: '10px 10px',
                }}
              >
                <div className="flex items-center">
                  {graphTargets.map((target, index) => (
                    <Fragment key={target}>
                      {/* 只有确实两边都有、且官网那份是从站点派生来的，才画这条「备份」连线；
                          各自独立发就是两个并排节点，中间什么都不画。 */}
                      {index > 0 && moBackedUpFromSite ? (
                        <GraphEdge label={t('admin.articleSync.platform_edge_backup')} />
                      ) : null}
                      <GraphNode
                        target={target}
                        state={targetStateOf(record, target)}
                        t={t}
                        port={
                          !moBackedUpFromSite
                            ? undefined
                            : index === 0
                              ? 'out'
                              : index === graphTargets.length - 1
                                ? 'in'
                                : undefined
                        }
                      />
                      {/* 没连线时用一段留白把两个节点分开，免得并排看起来像一条链。 */}
                      {index < graphTargets.length - 1 && !moBackedUpFromSite ? (
                        <span aria-hidden="true" className="w-6 shrink-0" />
                      ) : null}
                    </Fragment>
                  ))}
                </div>
              </div>
              {availableTargets.every((target) => !getRemoteRef(record, target)) ? (
                <span className="text-nano leading-tight text-muted-foreground">
                  {t('admin.articleSync.publish_state_none')}
                </span>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-col gap-1.5">
            <span className="text-label-sm font-bold uppercase tracking-widest text-muted-foreground">
              {t('admin.articleSync.platform')}
            </span>
            {/* 四个方式始终都排出 2×2 的小格子（哪怕个人站点还没连接）：
                主行是方式名，缺连接的平台在副行标出状态；说明按当前选中的那张单独出一行。 */}
            <div className="grid grid-cols-2 gap-1.5">
              {PLATFORM_ORDER.map((option) => {
                const active = platform === option
                const missing = missingTargetsOf(option, availableTargets)
                const missingSite = missing.includes('site')
                return (
                  <button
                    key={option}
                    type="button"
                    disabled={busy}
                    aria-pressed={active}
                    onClick={() => handleSelectPlatform(option)}
                    className={cn(
                      'flex flex-col gap-0.5 rounded-md border px-2.5 py-2 text-left text-label-sm font-medium transition-colors',
                      active
                        ? 'border-primary bg-primary/5 text-foreground'
                        : missing.length > 0
                          ? 'border-dashed border-border text-muted-foreground hover:bg-muted/40 hover:text-foreground'
                          : 'border-border text-muted-foreground hover:bg-muted/40 hover:text-foreground',
                      busy && 'cursor-not-allowed opacity-60',
                    )}
                  >
                    <span className="truncate">{t(`admin.articleSync.platform_${option}`)}</span>
                    {missing.length > 0 ? (
                      <span className="flex items-center gap-1 truncate text-nano font-normal leading-tight text-muted-foreground">
                        {missingSite
                          ? <Link2 className="size-3 shrink-0" />
                          : <Cloud className="size-3 shrink-0" />}
                        <span className="truncate">
                          {missingSite
                            ? t('admin.articleSync.platform_needs_site')
                            : t('admin.articleSync.platform_needs_mo')}
                        </span>
                      </span>
                    ) : null}
                  </button>
                )
              })}
            </div>
            {platform ? (
              <p className="text-label-sm leading-4 text-muted-foreground">
                {t(`admin.articleSync.platform_${platform}_hint`)}
              </p>
            ) : null}
          </div>

          {/* 选中的方式还缺连接时的状态说明：连接站点成功后这一段会自动换成对应提示 / 消失。 */}
          {platform && platformMissing.length > 0 ? (
            <p className="rounded-md border border-dashed border-border px-3 py-2 text-xs leading-5 text-muted-foreground">
              {platformMissing.includes('site')
                ? t('admin.articleSync.platform_connect_site_hint')
                : t('admin.articleSync.platform_login_mo_hint')}
            </p>
          ) : null}

          {platformTargets.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-label-sm font-bold uppercase tracking-widest text-muted-foreground">
                {t('admin.articleSync.visibility')}
              </span>
              {/* 可见性是这次发布的选择，不是现状：现状在上面的节点里，这里不再重复一遍徽标与时间。
                  一条分界线串起同一组目标，比每行各套一个盒子更安静。 */}
              <div className="divide-y divide-border rounded-md border border-border">
                {platformTargets.map((target) => (
                  <div key={target} className="flex items-center gap-2 px-3 py-1.5">
                    <span className="inline-flex min-w-0 flex-1 items-center gap-1.5 text-label-sm font-medium text-foreground">
                      {targetLabel(target)}
                      {activeTarget === target ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" /> : null}
                    </span>
                    <Select
                      value={visibilityByTarget[target] ?? 'public'}
                      disabled={busy}
                      onValueChange={(value) =>
                        setVisibilityByTarget((prev) => ({ ...prev, [target]: value as Visibility }))
                      }
                    >
                      <SelectTrigger size="sm" className="w-24 shrink-0 text-xs" aria-label={`${targetLabel(target)} · ${t('admin.articleSync.visibility')}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent
                        /* 抽屉（SheetContent）是 z-[130]，比原语里 SelectContent 的 z-50 高一层：
                           不提这一档，下拉面板会被抽屉本体盖住 —— 看着像「点了没反应」。 */
                        className="z-[140]"
                      >
                        <SelectItem value="public">{t('admin.articleSync.vis_public')}</SelectItem>
                        <SelectItem value="draft">{t('admin.articleSync.vis_draft')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {uploadFirst ? (
            <p className="rounded-md border border-border px-3 py-2 text-xs leading-5 text-foreground">
              {t('admin.articleSync.pending_uploads_hint').replace('{count}', String(pendingCount))}
            </p>
          ) : null}

          {/* 发布目标与「发到哪些社媒账号」是两件事：上面选发到站点 / 官网，
              这里选这篇同时挂到哪些平台账号下（可多选，只记意图，发布在发布助手）。 */}
          <PublishMountSection draftKey={draftKey} disabled={busy} t={t} />

          {publishProgress ? (
            <p className="font-mono text-label-sm text-muted-foreground">
              {t('admin.articleSync.uploading')
                .replace('{done}', String(publishProgress.done))
                .replace('{total}', String(publishProgress.total))}
            </p>
          ) : null}
        </div>
    </SyncDrawer>
  )
}
