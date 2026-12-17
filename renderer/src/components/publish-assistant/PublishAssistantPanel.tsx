'use client'

import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronDown, CircleAlert, Download, Loader2, LogIn, Plus, RefreshCw, Search, Send, Share2, ShieldCheck, X } from 'lucide-react'
import { toast } from 'sonner'

import { Events } from '@wailsio/runtime'
import { loadPublishAccounts, type PublishAccountOption } from '@/lib/social/accounts'
import { CheckOpsAccountLogin } from '@/../bindings/mo-gallery-desktop/app'
import { PublishDraftCard } from '@/components/publish-assistant/PublishDraftCard'
import { WechatPublicationFields } from '@/components/publish-assistant/WechatPublicationFields'
import { XhsPublicationFields } from '@/components/publish-assistant/XhsPublicationFields'
import { prepareWechatPublication, type WechatAction } from '@/lib/article-sync/wechat-publication'
import { PublishPreviewPane } from '@/components/publish-assistant/PublishPreviewPane'
import { ArticleWebPane } from '@/components/webview/ArticleWebPane'
import { PLATFORM_ACCENT, PlatformMark } from '@/components/ui/PlatformMark'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { Skeleton } from '@/components/ui/skeleton'
import { getAllDraftsFromDB, getDraftRecord, saveDraftRecord } from '@/lib/db/client-db'
import { ListWechatPublishedArticles, LoadWechatPublishedArticles, PublishWeChatWebDraft, CheckWechatDraft, wechatWebPublishInput, type WechatPublishedArticle } from '@/lib/wechat-web'
import { ListXhsPostedNotes, PublishXhsDraft, ProbeXhsApi, xhsDraftInput, type xhsPostedNote } from '@/lib/xhs-draft'
import { draftSnapshotOf, type DraftPublishSnapshot } from '@/lib/article-sync/publish-draft'
import { publishContentOf } from '@/lib/article-sync/platform-content'
import {
  MOUNT_PLATFORM_LABEL,
  MOUNT_PLATFORMS,
  appendPublishRecord,
  canUndoManualPublished,
  markMountManuallyPublished,
  mountKey,
  platformMountsOf,
  platformPublishedRecord,
  publishRecordId,
  publishRecordsOf,
  removePublishRecord,
  updateDraftMounts,
  updateDraftPublishState,
  upsertMount,
  undoMountManuallyPublished,
  withoutMount,
  type MountPlatform,
  type MountStatus,
  type PlatformMount,
  type PublishRecord,
  type XhsFields,
} from '@/lib/article-sync/platform-mounts'
import { isSilentLoginFailure, usePlatformLogin } from '@/store/platform-login'
import { isSilentPublishFailure, isTerminalPublishState, useWeChatPublish, WeChatPublishError } from '@/store/wechat-publish'
import { cn } from '@/lib/utils'

/**
 * 发布助手面板：**唯一**执行发布的界面（挂在「社媒平台」页的第二个页签下）。
 *
 * 分工（与文章创作里的「挂载到平台」配合）：
 *  - 文章创作只做「挂载」——这篇打算发到哪个账号，不发布；
 *  - 这里按平台 / 账号把挂载的文章列出来，逐篇或批量执行，并**把流程走完**；
 *  - 平台差异留在平台自己身上：公众号要封面 + 建完草稿要扫码发表；小红书没有开放接口，
 *    但也不再是「复制正文人工粘贴」—— 主操作会把图片、标题与正文直接填进该账号创作平台的
 *    图文编辑页（CDP 驱动内嵌网页，见 `app_xhs_draft.go`），最后一步发表仍由用户在窗口里点。
 *
 * 为什么每个状态都有出口：发布在这两个平台上都不是一次接口调用就结束 ——
 * 公众号只建草稿，群发要在后台点「发表」并扫码；小红书完全没有开放接口。
 * 所以卡片上必须有「已发表」这条确认，否则列表会永远停在「待扫码确认 / 待手动发布」。
 *
 * 数据来源：账号 = `ListWeChatWebAccounts` + `ListOpsAccounts`；待发文章 = 草稿记录里的
 * `platformMounts`（见 `lib/article-sync/platform-mounts.ts`）。发布状态是本机记录，
 * 不猜远端。
 */

type StatusFilter = 'all' | 'pending' | 'confirm' | 'published' | 'failed'

type AccountOption = PublishAccountOption

interface LoadedDraft {
  key: string
  title: string
  record: Record<string, unknown>
  mounts: PlatformMount[]
  /** 这篇文章发出去过的记录；与挂载分开存，重新发布时保留。 */
  publishRecords: PublishRecord[]
  snapshot: DraftPublishSnapshot
}

interface Row {
  draft: LoadedDraft
  mount: PlatformMount
}

type PublishOneOptions = {
  draftOnly?: boolean
  xhsPublish?: boolean
  xhsApi?: boolean
  xhsPatch?: Pick<PlatformMount, 'xhsFields'>
  wechatPatch?: Pick<PlatformMount, 'coverUrl' | 'wechatFields'>
  wechatConfirmed?: boolean
  preview?: boolean
  /** 用户已经确认过「重新发布 / 新建草稿」，跳过发布前检查。 */
  skipPublishGuard?: boolean
}

/** 发布前需要用户确认的情况；确认后统一清掉旧草稿 id，新建草稿继续。 */
type WechatPublishGuardKind = 'published' | 'draft-missing' | 'content-changed' | 'draft-stale'

interface WechatPublishGuard {
  kind: WechatPublishGuardKind
  row: Row
  options: PublishOneOptions
  publishedAt?: number
  ret?: string
}

const FILTER_TABS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'pending', label: '待发布' },
  { value: 'confirm', label: '待确认' },
  { value: 'published', label: '已发布' },
  { value: 'failed', label: '失败' },
]

function accountKey(account: Pick<AccountOption, 'platform' | 'accountId'>): string {
  return `${account.platform}#${account.accountId}`
}

function matchesFilter(status: MountStatus, filter: StatusFilter): boolean {
  switch (filter) {
    case 'pending':
      return status === 'mounted'
    case 'confirm':
      return status === 'awaiting_confirm' || status === 'manual' || status === 'draft'
    case 'published':
      return status === 'published'
    case 'failed':
      return status === 'failed'
    default:
      return true
  }
}

function formatArticleDate(seconds: number): string {
  if (!seconds) return ''
  const date = new Date(seconds * 1000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 列表顺序：需要动手的在前（失败 → 待确认 → 待发布 → 已发布），同组按最近改动。 */
const STATUS_ORDER: Record<MountStatus, number> = {
  failed: 0,
  awaiting_confirm: 1,
  manual: 1,
  draft: 1,
  mounted: 2,
  published: 3,
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** 公众号登录态失效 / 账号不一致：发布前必须先在后台重新登录或核对账号。 */
function isWechatLoginExpiredMessage(message: string): boolean {
  return /校验公众号登录态失败|未登录或登录态已失效|请重新登录公众号|未返回可确认的账号信息|后台当前账号与所选公众号不一致|未找到所选公众号的账号身份|公众号「[^」]*」还没有登录/.test(message)
}

/** 与 prepareWechat 里落盘的 hash 同一口径：只算会进入微信草稿的内容字段。 */
async function wechatDraftContentHash(input: {
  title: string
  author: string
  digest: string
  coverUrl: string
  contentHtml: string
}): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify({
    title: input.title,
    author: input.author,
    digest: input.digest,
    coverUrl: input.coverUrl,
    contentHtml: input.contentHtml,
  }))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('')
}

function isWechatDraftStaleMessage(message: string): boolean {
  return message.includes('草稿已失效')
}

function formatRecordTime(ms: number): string {
  if (!ms) return ''
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 从已加载的已发表列表里按标题找这篇刚发出去的文章；找不到就只记时间，不发额外请求。 */
function matchPublishedArticle(
  articles: readonly WechatPublishedArticle[],
  title: string,
  publishedAtMs: number,
): WechatPublishedArticle | undefined {
  const target = title.trim()
  if (!target) return undefined
  const at = Math.floor(publishedAtMs / 1000)
  const candidates = articles
    .filter(article => article.link && article.title.trim() === target)
    .sort((a, b) => Math.abs(a.publishedAt - at) - Math.abs(b.publishedAt - at))
  const best = candidates[0]
  // 标题可能长期重复；只认离这次确认时间 10 分钟内的那条，避免把旧文章的链接挂到新记录上。
  if (!best || Math.abs(best.publishedAt - at) > 10 * 60) return undefined
  return best
}

function wechatGuardCopy(guard: WechatPublishGuard): { title: string; description: string } {
  const account = guard.row.mount.accountName || '该公众号'
  const action = guard.options.draftOnly ? '重新保存草稿' : '重新发布'
  switch (guard.kind) {
    case 'published':
      return {
        title: '这篇文章已经发布过',
        description: `${guard.publishedAt ? `${formatRecordTime(guard.publishedAt)} 已发布到` : '已发布到'}「${account}」。${action}会新建一份微信草稿，之前的发布记录会保留。`,
      }
    case 'draft-missing':
      return {
        title: '微信草稿已不存在',
        description: '原草稿可能已经被发表或删除。继续会新建一份草稿，之前的发布记录会保留。',
      }
    case 'content-changed':
      return {
        title: '文章内容已修改',
        description: '微信草稿里还是旧内容。继续会新建一份草稿并写入最新内容；原草稿不会删除。',
      }
    case 'draft-stale':
      return {
        title: '原草稿已失效',
        description: `微信${guard.ret ? `返回 ret=${guard.ret}，` : ''}拒绝继续更新原草稿。继续会新建一份草稿，之前的发布记录会保留。`,
      }
  }
}

export function PublishAssistantPanel() {
  const navigate = useNavigate()
  const [accounts, setAccounts] = useState<AccountOption[]>([])
  const [drafts, setDrafts] = useState<LoadedDraft[]>([])
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set())
  /** 正在处理的「平台#账号:草稿」键；同账号串行，避免同时操作同一个平台网页。 */
  const inFlightRef = useRef<Set<string>>(new Set())
  const [loginPlatform, setLoginPlatform] = useState<MountPlatform | null>(null)
  /** 发布时命中公众号登录失效：弹窗引导用户去该账号后台重新登录。 */
  const [loginExpiredAccount, setLoginExpiredAccount] = useState<AccountOption | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<StatusFilter>('all')
  /** 右侧预览的是哪一篇（草稿 key）；被筛掉 / 换账号时回落到列表第一篇。 */
  const [selectedDraftKey, setSelectedDraftKey] = useState('')
  const [wechatForm, setWechatForm] = useState<{ row: Row; accountId: string; action: WechatAction } | null>(null)
  /** 小红书发布资料（话题 / 地点 / 合集 / 活动）。 */
  const [xhsForm, setXhsForm] = useState<{ row: Row; fields?: XhsFields } | null>(null)
  /** 公众号正式发表前的确认：在这里选「群发通知」，确认后才启动隐藏页面里的发表流程。 */
  const [wechatConfirm, setWechatConfirm] = useState<{
    row: Row
    accountId: string
    accountName: string
    groupSend: boolean
    patch?: Pick<PlatformMount, 'coverUrl' | 'wechatFields'>
  } | null>(null)
  /** 发布前检查命中「已发布 / 草稿不存在 / 内容未同步」时，先停下等用户确认。 */
  const [wechatGuard, setWechatGuard] = useState<WechatPublishGuard | null>(null)
  const [guardBusy, setGuardBusy] = useState(false)
  const [confirmBatchOpen, setConfirmBatchOpen] = useState(false)
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null)
  /** 从公众号后台拉回来的「已发布」文章（只读列表）。 */
  const [publishedArticles, setPublishedArticles] = useState<WechatPublishedArticle[]>([])
  const [loadingPublished, setLoadingPublished] = useState(false)
  /** 从小红书创作平台拉回来的「已发布」笔记（只读列表）。 */
  const [xhsPostedNotes, setXhsPostedNotes] = useState<xhsPostedNote[]>([])
  const [loadingXhsPosted, setLoadingXhsPosted] = useState(false)
  /** 右侧正在用网页视图查看的已发布文章 / 小红书笔记。 */
  const [viewingArticle, setViewingArticle] = useState<WechatPublishedArticle | null>(null)
  const [viewingXhsNote, setViewingXhsNote] = useState<xhsPostedNote | null>(null)
  const publishedAccountKeyRef = useRef('')

  const loadAccounts = useCallback(loadPublishAccounts, [])

  useEffect(() => {
    const off = Events.On('ops:accounts-changed', () => {
      void loadAccounts().then(setAccounts)
    })
    return () => off()
  }, [loadAccounts])

  const load = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!options?.silent) setLoading(true)
      else setRefreshing(true)
      try {
        const [nextAccounts, all] = await Promise.all([loadAccounts(), getAllDraftsFromDB()])

        const storyDrafts = all.storyEditorDrafts ?? []
        const blogDrafts = all.blogDrafts ?? []
        const [storyRecords, blogRecords] = await Promise.all([
          Promise.all(storyDrafts.map((draft) => getDraftRecord(draft.id))),
          Promise.all(blogDrafts.map((draft) => getDraftRecord(draft.id))),
        ])

        const rows: LoadedDraft[] = []
        const push = (key: string, title: string, record: Record<string, unknown> | undefined) => {
          if (!record) return
          const mounts = platformMountsOf(record)
          if (mounts.length === 0) return
          const safeTitle = title || '未命名'
          rows.push({
            key,
            title: safeTitle,
            record,
            mounts,
            publishRecords: publishRecordsOf(record),
            snapshot: draftSnapshotOf(record, safeTitle),
          })
        }
        storyDrafts.forEach((draft, index) => {
          push(draft.id, String(draft.title ?? ''), storyRecords[index] ?? (draft as unknown as Record<string, unknown>))
        })
        blogDrafts.forEach((draft, index) => {
          const id = String((draft as { id?: string }).id ?? '')
          if (!id) return
          push(id, String((draft as { title?: string }).title ?? ''), blogRecords[index] ?? (draft as unknown as Record<string, unknown>))
        })

        setAccounts(nextAccounts)
        setDrafts(rows)
        setSelected((prev) => {
          if (prev && nextAccounts.some((account) => accountKey(account) === prev)) return prev
          const first = nextAccounts.find((account) => account.ready) ?? nextAccounts[0]
          return first ? accountKey(first) : ''
        })
      } catch (cause) {
        toast.error(errorMessage(cause))
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [loadAccounts],
  )

  // 进入即加载；之后只在「刷新」与账号变化时重来——发布助手是「我来处理」的页面，
  // 不做后台轮询（那只会让正在编辑的列表跳动）。
  useEffect(() => {
    void load()
  }, [load])

  const current = useMemo(
    () => accounts.find((account) => accountKey(account) === selected) ?? null,
    [accounts, selected],
  )

  // 确认框属于发起时的账号；切换账号后不能把这篇发到另一个号。
  useEffect(() => {
    if (wechatConfirm && current?.accountId !== wechatConfirm.accountId) setWechatConfirm(null)
  }, [current?.accountId, wechatConfirm])

  // 发布前检查的确认也属于发起时的账号；换账号直接收起。
  useEffect(() => {
    setWechatGuard(null)
    setXhsForm(null)
  }, [current?.accountId])

  useEffect(() => {
    const currentKey = current ? accountKey(current) : ''
    if (publishedAccountKeyRef.current !== currentKey) {
      setViewingArticle(null)
      setViewingXhsNote(null)
      setXhsPostedNotes([])
      publishedAccountKeyRef.current = currentKey
    }
    const account = current
    if (!account || account.platform !== 'wechat_mp') {
      setPublishedArticles([])
      return
    }
    let cancelled = false
    LoadWechatPublishedArticles(account.accountId)
      .then((list) => {
        if (!cancelled) setPublishedArticles((list ?? []) as WechatPublishedArticle[])
      })
      .catch(() => {
        if (!cancelled) setPublishedArticles([])
      })
    return () => {
      cancelled = true
    }
  }, [current?.accountId, current?.platform])

  /** 当前账号下挂着这篇文章的那条记录。 */
  const mountOf = useCallback(
    (draft: LoadedDraft): PlatformMount | undefined => {
      if (!current) return undefined
      return draft.mounts.find(
        (mount) => mountKey(mount) === mountKey(current),
      )
    },
    [current],
  )

  const rows = useMemo<Row[]>(() => {
    if (!current) return []
    return drafts
      .map((draft) => ({ draft, mount: mountOf(draft) }))
      .filter((row): row is Row => Boolean(row.mount))
      .sort((a, b) => {
        const byStatus = STATUS_ORDER[a.mount.status] - STATUS_ORDER[b.mount.status]
        if (byStatus !== 0) return byStatus
        return (b.mount.updatedAt ?? 0) - (a.mount.updatedAt ?? 0)
      })
  }, [current, drafts, mountOf])

  const counts = useMemo(() => {
    const map: Record<string, number> = {}
    for (const draft of drafts) {
      for (const mount of draft.mounts) {
        const key = mountKey(mount)
        map[key] = (map[key] ?? 0) + 1
      }
    }
    return map
  }, [drafts])

  const statusCounts = useMemo(() => {
    const result: Record<StatusFilter, number> = {
      all: rows.length,
      pending: 0,
      confirm: 0,
      published: 0,
      failed: 0,
    }
    for (const row of rows) {
      for (const value of ['pending', 'confirm', 'published', 'failed'] as StatusFilter[]) {
        if (matchesFilter(row.mount.status, value)) result[value] += 1
      }
    }
    return result
  }, [rows])

  const visibleRows = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return rows.filter((row) => {
      if (!matchesFilter(row.mount.status, filter)) return false
      if (!keyword) return true
      return (
        row.draft.title.toLowerCase().includes(keyword) ||
        row.draft.snapshot.excerpt.toLowerCase().includes(keyword)
      )
    })
  }, [filter, query, rows])

  // 预览跟选中项走：选中项被筛掉或换了账号就落到列表第一篇，不在 effect 里 setState
  // （那会让「换筛选」闪一下再跳回来）。
  const previewDraft = useMemo<Row | null>(() => {
    const picked = selectedDraftKey
      ? visibleRows.find((row) => row.draft.key === selectedDraftKey)
      : null
    return picked ?? visibleRows[0] ?? null
  }, [selectedDraftKey, visibleRows])

  const pendingRows = useMemo(
    () => rows.filter((row) => row.mount.status === 'mounted' || row.mount.status === 'failed'),
    [rows],
  )

  /** 读最新挂载清单 → 改 → 落盘（发布助手的所有状态变更都走它）。 */
  const setMountState = useCallback(
    async (draft: LoadedDraft, patch: Partial<PlatformMount>): Promise<void> => {
      const mount = mountOf(draft)
      if (!mount) return
      const mounts = await updateDraftMounts(draft.key, getDraftRecord, saveDraftRecord, (list) => {
        const latest = list.find((item) => mountKey(item) === mountKey(mount))
        if (!latest) throw new Error('这篇文章已取消挂载，请刷新列表')
        const next: PlatformMount = { ...latest, ...patch, updatedAt: Date.now() }
        if (patch.status) {
          // 此入口处理平台执行结果；人工确认由单独的可撤销操作维护。
          next.manualPublishPrevious = undefined
          next.publishedSource = patch.status === 'published' ? 'platform' : undefined
          if (patch.status !== 'published') next.publishedAt = undefined
        }
        return upsertMount(list, next)
      })
      setDrafts((prev) =>
        prev.map((item) => (item.key === draft.key ? { ...item, mounts } : item)),
      )
    },
    [mountOf],
  )

  /** 记住这篇文章发表时是否群发通知；只影响发表动作，不触发重建草稿。 */
  const setWechatGroupSend = useCallback(
    async (draft: LoadedDraft, value: boolean): Promise<void> => {
      const mount = mountOf(draft)
      if (!mount) return
      await setMountState(draft, { wechatFields: { ...mount.wechatFields, groupSend: value } })
    },
    [mountOf, setMountState],
  )

  /** 同时写挂载与发布记录，避免「挂载已变、历史没跟上」的中间态。 */
  const writePublishState = useCallback(
    async (
      draft: LoadedDraft,
      mutate: Parameters<typeof updateDraftPublishState>[3],
    ): Promise<{ mounts: PlatformMount[]; records: PublishRecord[] }> => {
      const next = await updateDraftPublishState(draft.key, getDraftRecord, saveDraftRecord, mutate)
      setDrafts((prev) => prev.map((item) => item.key === draft.key
        ? { ...item, mounts: next.mounts, publishRecords: next.records }
        : item))
      return next
    },
    [],
  )

  /** 重新发布前清掉旧草稿身份：发布记录保留，当前挂载回到「待发布」。 */
  const resetWechatDraftIdentity = useCallback(async (draft: LoadedDraft): Promise<void> => {
    const account = current
    if (!account) return
    await writePublishState(draft, ({ mounts, records }) => {
      const latest = mounts.find((mount) => mountKey(mount) === mountKey(account))
      if (!latest) throw new Error('文章已从该公众号移除，请刷新列表')
      // 升级前的已发布挂载可能还没有 publishRecords；回收这一条，别在重置时丢掉
      // 「什么时候发过」的唯一本地记录。已有同 id 记录时不重复添加。
      let nextRecords = records
      if (latest.status === 'published') {
        const source = latest.publishedSource === 'manual' ? 'manual' : 'platform'
        const publishedAt = latest.publishedAt ?? Date.now()
        const id = publishRecordId({
          platform: account.platform,
          accountHandle: account.accountHandle,
          publishedAt,
          source,
        })
        if (!records.some((record) => record.id === id)) {
          const matched = account.platform === 'wechat_mp'
            ? matchPublishedArticle(publishedArticles, draft.title, publishedAt)
            : undefined
          nextRecords = appendPublishRecord(records, {
            id,
            platform: account.platform,
            accountHandle: account.accountHandle,
            accountName: account.name,
            title: draft.title,
            coverUrl: latest.coverUrl,
            publishedAt,
            source,
            draftId: latest.remoteId,
            publishedAppMsgId: matched?.appMsgId,
            link: matched?.link,
          })
        }
      }
      return {
        mounts: upsertMount(mounts, {
          ...latest,
          status: 'mounted',
          remoteId: undefined,
          wechatDraftHash: undefined,
          publishedAt: undefined,
          publishedSource: undefined,
          manualPublishPrevious: undefined,
          message: undefined,
          updatedAt: Date.now(),
        }),
        records: nextRecords,
      }
    })
  }, [current, publishedArticles, writePublishState])

  /** 记一次「已经发出去」：更新挂载状态并追加发布记录（发布记录不因重新发布而删除）。 */
  const recordPublished = useCallback(async (
    draft: LoadedDraft,
    published: {
      platform: MountPlatform
      title: string
      coverUrl?: string
      draftId?: string
      source: 'platform' | 'manual'
      publishedAt: number
      message?: string
    },
  ): Promise<void> => {
    const account = current
    if (!account || account.platform !== published.platform) return
    const matched = published.platform === 'wechat_mp'
      ? matchPublishedArticle(publishedArticles, published.title, published.publishedAt)
      : undefined
    const xhsNoteLink = published.platform === 'xiaohongshu' && published.draftId && /^[0-9a-f]{16,32}$/i.test(published.draftId)
      ? `https://www.xiaohongshu.com/explore/${published.draftId}`
      : undefined
    await writePublishState(draft, ({ mounts, records }) => {
      const latest = mounts.find((mount) => mountKey(mount) === mountKey(account))
      if (!latest) throw new Error('文章已从该公众号移除，请刷新列表')
      const nextMount = published.source === 'manual'
        ? markMountManuallyPublished(latest, published.publishedAt)
        : {
            ...latest,
            status: 'published' as const,
            publishedSource: 'platform' as const,
            publishedAt: published.publishedAt,
            manualPublishPrevious: undefined,
            message: undefined,
            updatedAt: published.publishedAt,
          }
      if (published.draftId) nextMount.remoteId = published.draftId
      if (published.message !== undefined) nextMount.message = published.message
      const record: PublishRecord = {
        id: '',
        platform: account.platform,
        accountHandle: account.accountHandle,
        accountName: account.name,
        title: published.title,
        coverUrl: published.coverUrl || latest.coverUrl,
        publishedAt: published.publishedAt,
        source: published.source,
        draftId: published.draftId || latest.remoteId,
        publishedAppMsgId: matched?.appMsgId,
        link: matched?.link ?? xhsNoteLink,
      }
      record.id = publishRecordId(record)
      return {
        mounts: upsertMount(mounts, nextMount),
        records: appendPublishRecord(records, record),
      }
    })
  }, [current, publishedArticles, writePublishState])

  /**
   * 发布前检查（只判断，不改任何东西）：
   *  - 当前草稿 id 已经有「平台回执」的发布记录 → 这篇已经发出去过；
   *  - 草稿在微信草稿箱里已经不存在 → 可能已被发表/删除；
   *  - 草稿 hash 与当前文章内容不一致 → 微信草稿还是旧内容。
   * 命中任一条都先停下来等用户确认，不自动新建草稿。
   */
  const wechatPublishPreflight = useCallback(async (
    row: Row,
    options: PublishOneOptions,
  ): Promise<{ guard: WechatPublishGuard } | { error: string } | null> => {
    if (!current || current.platform !== 'wechat_mp' || options.preview || options.skipPublishGuard) return null
    const latestRecord = await getDraftRecord(row.draft.key)
    if (!latestRecord) return { error: '这篇草稿已不存在，请刷新列表' }
    const mounts = platformMountsOf(latestRecord)
    const latestMount = mounts.find((mount) => mountKey(mount) === mountKey(current))
    if (!latestMount) return { error: '文章已从该公众号移除，请刷新列表' }
    const guardMount = { ...latestMount, accountName: current.name }
    const records = publishRecordsOf(latestRecord)
    const published = platformPublishedRecord(records, 'wechat_mp', current.accountHandle, latestMount.remoteId)
    // 旧数据没有 publishRecords，但挂载本身可能已经是「平台回执」的已发布状态；
    // 这同样是 Emulsion 扫码发布后写下的状态，不能因为升级前没记录就当成普通草稿。
    const knownPublished = latestMount.status === 'published' && latestMount.publishedSource !== 'manual'
    if (published || knownPublished) {
      return {
        guard: {
          kind: 'published',
          row: {
            draft: { ...row.draft, record: latestRecord, mounts, publishRecords: records },
            mount: guardMount,
          },
          options,
          publishedAt: published?.publishedAt ?? latestMount.publishedAt,
        },
      }
    }
    if (!latestMount.remoteId) return null
    let check: Awaited<ReturnType<typeof CheckWechatDraft>>
    try {
      check = await CheckWechatDraft(current.accountId, latestMount.remoteId)
    } catch (cause) {
      return { error: `无法确认微信草稿状态：${errorMessage(cause)}` }
    }
    if (!check?.exists) {
      return {
        guard: {
          kind: 'draft-missing',
          row: {
            draft: { ...row.draft, record: latestRecord, mounts, publishRecords: records },
            mount: guardMount,
          },
          options,
        },
      }
    }
    if (!latestMount.wechatDraftHash) {
      // 旧挂载没有内容 hash 时，用草稿箱里的标题做一次弱校验：标题已经和当前文章
      // 不一致，说明这份草稿不是最新内容，交由用户决定是否新建。
      const prepared = prepareWechatPublication(latestRecord, latestMount, options.draftOnly ? 'draft' : 'publish')
      if (Object.keys(prepared.errors).length) return null
      const draftTitle = check.title?.trim()
      const currentTitle = prepared.input.title.trim()
      if (draftTitle && currentTitle && draftTitle !== currentTitle) {
        return {
          guard: {
            kind: 'content-changed',
            row: {
              draft: { ...row.draft, record: latestRecord, mounts, publishRecords: records },
              mount: guardMount,
            },
            options,
          },
        }
      }
      return null
    }
    const prepared = prepareWechatPublication(latestRecord, latestMount, options.draftOnly ? 'draft' : 'publish')
    if (Object.keys(prepared.errors).length) return null
    const hash = await wechatDraftContentHash(prepared.input)
    if (hash === latestMount.wechatDraftHash) return null
    return {
      guard: {
        kind: 'content-changed',
        row: {
          draft: { ...row.draft, record: latestRecord, mounts, publishRecords: records },
          mount: guardMount,
        },
        options,
      },
    }
  }, [current])

  const openBackend = useCallback(
    (account: AccountOption) => {
      // 复用社媒平台页的内嵌网页：每个账号独立 profile，登录态直接可用，
      // 比另开一个不带账号的窗口靠谱（那里多半还得再登录一次）。
      navigate(`/accounts?account=${encodeURIComponent(account.accountId)}`)
    },
    [navigate],
  )

  const copyText = useCallback(
    async (draft: LoadedDraft) => {
      const account = current
      if (!account) return
      // 与卡片主操作、真正的发布取**同一份**转化结果（见 lib/article-sync/platform-content）
      const content = publishContentOf(account.platform, draft.record, draft.title)
      if (!content.clipboardText.trim()) {
        toast.error('正文为空，没有可复制的内容')
        return
      }
      try {
        await navigator.clipboard.writeText(content.clipboardText)
        toast.success('标题与正文已复制到剪贴板')
      } catch (cause) {
        toast.error(errorMessage(cause))
      }
    },
    [current],
  )

  const openWechatForm = useCallback(async (row: Row, action: WechatAction) => {
    if (current?.platform !== 'wechat_mp') return
    try {
      const record = await getDraftRecord(row.draft.key)
      const mount = platformMountsOf(record).find(item => mountKey(item) === mountKey(current))
      if (!record || !mount) throw new Error('这篇文章已移出当前公众号，请刷新列表')
      const title = String(record.title ?? '')
      setWechatForm({
        accountId: current.accountId, action,
        row: { mount, draft: { ...row.draft, record, title, snapshot: draftSnapshotOf(record, title) } },
      })
    } catch (cause) {
      toast.error(errorMessage(cause))
    }
  }, [current])

  /** 打开小红书发布资料：先读最新草稿与挂载，避免拿列表里的旧快照覆盖。 */
  const openXhsForm = useCallback(async (row: Row) => {
    if (current?.platform !== 'xiaohongshu') return
    try {
      const record = await getDraftRecord(row.draft.key)
      const mount = platformMountsOf(record).find(item => mountKey(item) === mountKey(current))
      if (!record || !mount) throw new Error('这篇文章已移出当前小红书账号，请刷新列表')
      const title = String(record.title ?? '')
      setXhsForm({
        row: { mount, draft: { ...row.draft, record, title, snapshot: draftSnapshotOf(record, title) } },
        fields: mount.xhsFields,
      })
    } catch (cause) {
      toast.error(errorMessage(cause))
    }
  }, [current])

  /** 单篇发布：公众号建草稿 / 小红书填图文；返回结果是新的挂载状态。 */
  const publishOne = useCallback(
    async (row: Row, opts?: PublishOneOptions): Promise<MountStatus | null> => {
      const account = current
      if (!account) return null
      const { draft, mount } = row
      // 公众号发布流程按步骤组装。需要临时跳过某一步时，注释掉对应的调用即可；
      // 每一步的实现都保留在下方，恢复时取消注释，不要直接删除。
      //   1. 同账号串行 / 已有发布会话
      //   2. 账号登录态与账号一致性（Go 侧 CheckAuth；身份比对见 wechat_python.go 的开关）
      //   3. 发布前检查：已发布 / 草稿是否存在 / 内容是否已同步 → 等用户确认
      //   4. 群发通知确认（只影响发表动作）
      //   5. 保存草稿 → 打开后台 → 提交发表 → 等待微信回执
      //   6. 记录发布结果（挂载状态 + publishRecords 历史）
      const publishingWechat = account.platform === 'wechat_mp' && !opts?.draftOnly
      const running = useWeChatPublish.getState().session
      if (account.platform === 'wechat_mp' && running && !isTerminalPublishState(running.state)) {
        toast.info('已有公众号文章正在处理，请等待完成')
        return null
      }
      if (!account.ready && !publishingWechat) {
        if (account.platform === 'wechat_mp') {
          setLoginExpiredAccount(account)
          return null
        }
        toast.error(`${MOUNT_PLATFORM_LABEL[account.platform]}「${account.name}」还没有登录`)
        return null
      }
      if (account.platform !== 'wechat_mp') {
        const login = await CheckOpsAccountLogin(account.accountId).catch(() => null)
        if (!login || login.status !== 'logged_in') {
          toast.error(`${MOUNT_PLATFORM_LABEL[account.platform]}「${account.name}」登录已失效，请先到「社媒平台」页重新登录该账号`)
          return null
        }
      }
      // 公众号正式发表前先让用户确认「群发通知」；确认后带 wechatConfirmed 回来再执行。
      if (publishingWechat && !opts?.wechatConfirmed && !opts?.preview) {
        if (opts?.wechatPatch) await setMountState(draft, opts.wechatPatch)
        setWechatConfirm({
          row,
          accountId: account.accountId,
          accountName: account.name,
          groupSend: (opts?.wechatPatch?.wechatFields?.groupSend ?? mount.wechatFields?.groupSend) === true,
          patch: opts?.wechatPatch,
        })
        return null
      }
      // 连点「发布」不该建出两份草稿：按钮的 disabled 依赖下一帧的 state，这里用 ref 挡住。
      const accountPrefix = `${mountKey(account)}:`
      const operationKey = `${accountPrefix}${draft.key}`
      if ([...inFlightRef.current].some((key) => key.startsWith(accountPrefix))) {
        toast.info('这个账号还有一篇文章正在处理，请等待完成后再试')
        return null
      }
      inFlightRef.current.add(operationKey)
      setBusyKeys((prev) => new Set(prev).add(operationKey))
      const readLatest = async () => {
        const latestRecord = await getDraftRecord(draft.key)
        if (!latestRecord) throw new Error('这篇草稿已不存在，请刷新列表')
        const latestTitle = String(latestRecord.title ?? draft.title).trim()
        const latestSnapshot = draftSnapshotOf(latestRecord, latestTitle)
        setDrafts((prev) => prev.map((item) => item.key === draft.key
          ? { ...item, record: latestRecord, publishRecords: publishRecordsOf(latestRecord), snapshot: latestSnapshot }
          : item))
        return { latestRecord, latestTitle, latestSnapshot }
      }
      const prepareWechat = async (action: 'draft' | 'publish') => {
        if (!account.ready) throw new Error(`公众号「${account.name}」还没有登录`)
        if (opts?.wechatPatch) await setMountState(draft, opts.wechatPatch)
        const { latestRecord, latestSnapshot, latestTitle } = await readLatest()
        const activeMount = platformMountsOf(latestRecord).find(item => mountKey(item) === mountKey(account))
        if (!activeMount) throw new Error('文章已从该公众号移除，请刷新列表')
        const prepared = prepareWechatPublication(latestRecord, activeMount, action)
        if (Object.keys(prepared.errors).length) {
          if (!publishingWechat || !useWeChatPublish.getState().stopping) {
            setWechatForm({ row: { draft: { ...draft, record: latestRecord, title: latestTitle, snapshot: latestSnapshot }, mount: activeMount }, accountId: account.accountId, action })
          }
          return null
        }
        // 群发通知只影响发表动作，不属于草稿内容；切换开关不应重建草稿。
        const hash = await wechatDraftContentHash(prepared.input)
        const input = new wechatWebPublishInput({ ...prepared.input, appMsgId: activeMount.remoteId })
        if (activeMount.remoteId && activeMount.wechatDraftHash === hash) return input
        if (action === 'publish' && useWeChatPublish.getState().stopping) return null
        const saved = await PublishWeChatWebDraft(account.accountId, input)
        if (!saved?.appMsgId) throw new Error('微信未返回草稿编号，请到公众号草稿箱核对')
        input.appMsgId = saved.appMsgId
        await setMountState(draft, {
          status: 'awaiting_confirm', remoteId: saved.appMsgId, wechatDraftHash: hash,
          message: '微信草稿已保存，可继续确认发表。',
        })
        return input
      }
      const execute = async (): Promise<MountStatus | null> => {
        // 公众号发布前检查：已发布 / 草稿已不存在 / 内容与微信草稿不一致时，
        // 先停下等用户确认；确认后才清掉旧草稿 id 并新建，不在后台自动处理。
        if (account.platform === 'wechat_mp' && !opts?.preview && !opts?.skipPublishGuard) {
          const preflight = await wechatPublishPreflight(row, opts ?? {})
          if (preflight && 'guard' in preflight) {
            setWechatGuard(preflight.guard)
            return null
          }
          if (preflight && 'error' in preflight) {
            toast.error(preflight.error)
            return null
          }
        }
        if (account.platform === 'wechat_mp') {
          if (opts?.preview) {
            const input = await prepareWechat('draft')
            if (!input) return null
            input.preview = true
            await useWeChatPublish.getState().start(
              account.accountId,
              opts?.wechatPatch?.wechatFields?.title ?? mount.wechatFields?.title ?? draft.title,
              account.name,
              async () => input,
              () => { void openWechatForm(row, 'edit') },
              () => { void publishOne(row) },
            )
            return mount.status
          }
          if (opts?.draftOnly) {
            const saved = await useWeChatPublish.getState().saveDraft(
              account.accountId,
              opts.wechatPatch?.wechatFields?.title ?? mount.wechatFields?.title ?? draft.title,
              account.name,
              async () => {
                const input = await prepareWechat('draft')
                return input ?? null
              },
              () => { void openWechatForm(row, 'edit') },
            )
            return saved ? 'awaiting_confirm' : null
          }
          const publishedTitle = opts?.wechatPatch?.wechatFields?.title ?? mount.wechatFields?.title ?? draft.title
          const publishedAt = Date.now()
          const snapshot = await useWeChatPublish
            .getState()
            .start(account.accountId, publishedTitle, account.name,
              () => prepareWechat('publish'), () => { void openWechatForm(row, 'edit') })
          await recordPublished(draft, {
            platform: 'wechat_mp',
            title: publishedTitle,
            coverUrl: opts?.wechatPatch?.coverUrl ?? mount.coverUrl,
            draftId: snapshot.appMsgId || mount.remoteId,
            source: 'platform',
            publishedAt,
          })
          return 'published'
        }

        // 小红书：没有开放接口，于是把「这篇的图片 + 标题 + 正文」填进该账号创作平台的
        // 图文编辑页（Go 侧 CDP 驱动，见 app_xhs_draft.go）。默认存草稿；一键发布时点「发布」。
        // 平台上限（标题 20 字 / 正文 1000 字）由 Go 侧截断并在 message 里说明。
        if (opts?.xhsPatch) await setMountState(draft, opts.xhsPatch)
        const { latestRecord, latestTitle, latestSnapshot } = await readLatest()
        const activeMount = platformMountsOf(latestRecord).find(item => mountKey(item) === mountKey(account))
        if (!activeMount) throw new Error('文章已从当前小红书账号移除，请刷新列表')
        const content = publishContentOf(account.platform, latestRecord, latestTitle)
        const xhsFields = activeMount.xhsFields
        const xhsTitle = String(xhsFields?.title ?? '').trim() || latestTitle
        const xhsBody = String(xhsFields?.body ?? '').trim() || content.body
        if (!xhsBody.trim()) throw new Error('正文为空，没有可填入的内容')
        if (latestSnapshot.images.length === 0) throw new Error('小红书图文笔记至少要一张图，请在文章中添加图片后再试')
        // 小红书没有开放发布接口：走 CDP 把图片 / 标题 / 正文填进该账号的创作页（PublishXhsDraft），
        // 发布资料（话题 / 地点 / 合集 / 活动）也由 Go 侧在同一个页面里逐项应用。
        // 不用「接口直连」——小红书已要求 X-S-Common 等风控头，自拼签名请求会被判 old channel closed。
        const publishFn = PublishXhsDraft
        const filled = await publishFn(
          account.accountId,
          new xhsDraftInput({
            title: xhsTitle,
            body: xhsBody,
            images: latestSnapshot.images.map((image) => image.displayUrl),
            mode: opts?.xhsPublish ? 'publish' : '',
            topics: (xhsFields?.topics ?? []).map(topic => ({ id: topic.id, name: topic.name, link: topic.link })),
            location: xhsFields?.location
              ? { poiId: xhsFields.location.poiId, poiType: xhsFields.location.poiType, name: xhsFields.location.name, subname: xhsFields.location.subname }
              : undefined,
            collection: xhsFields?.collection
              ? { id: xhsFields.collection.id, name: xhsFields.collection.name, desc: xhsFields.collection.desc }
              : undefined,
            activity: xhsFields?.activity
              ? { activityId: xhsFields.activity.activityId, activityName: xhsFields.activity.activityName }
              : undefined,
          }),
        )
        if (filled?.published) {
          await recordPublished(draft, {
            platform: 'xiaohongshu',
            title: xhsTitle,
            coverUrl: mount.coverUrl,
            draftId: filled.noteUrl || mount.remoteId,
            source: 'platform',
            publishedAt: Date.now(),
            message: filled.message || '已在小红书发布',
          })
          if (filled.warnings?.length) {
            toast.warning(`已发布到小红书，但有 ${filled.warnings.length} 项发布资料未应用`, {
              description: filled.warnings.join('；'),
            })
          } else {
            toast.success(`已发布到小红书：${xhsTitle}`)
          }
          return 'published'
        }
        if (!filled) throw new Error('小红书没有返回处理结果，请到窗口确认')
        const nextStatus = filled.saved ? 'draft' : 'awaiting_confirm'
        await setMountState(draft, { status: nextStatus, remoteId: filled.noteUrl || mount.remoteId, message: filled.message })
        if (filled.saved) {
          if (filled.warnings?.length) {
            toast.warning(`已存入小红书草稿，但有 ${filled.warnings.length} 项发布资料未应用`, {
              description: filled.warnings.join('；'),
            })
          } else {
            toast.success(`已存入小红书草稿：${draft.title}`)
          }
        } else toast.info(filled.message || '内容已填入，请到小红书窗口确认保存')
        return nextStatus
      }
      try {
        if (account.platform !== 'wechat_mp') return await execute()
        return await navigator.locks.request('wechat-publish:' + mountKey(account), { ifAvailable: true }, lock => {
          if (lock) return execute()
          toast.info('该公众号正在其他窗口处理文章，请等待完成后再试')
          return null
        })
      } catch (cause) {
        const message = errorMessage(cause)
        const remoteId = cause instanceof WeChatPublishError ? cause.appMsgId : undefined
        if (isSilentPublishFailure(cause)) {
          if (!remoteId) return mount.status
          await setMountState(draft, { status: 'awaiting_confirm', remoteId, message }).catch(() => undefined)
          return 'awaiting_confirm'
        }
        await setMountState(draft, { status: 'failed', message, ...(remoteId ? { remoteId } : {}) }).catch(() => undefined)
        if (account.platform === 'wechat_mp' && isWechatDraftStaleMessage(message)) {
          setWechatGuard({
            kind: 'draft-stale',
            row: { ...row, mount: { ...row.mount, accountName: account.name } },
            options: opts ?? {},
            ret: message.match(/ret=(\d+)/)?.[1],
          })
          return 'failed'
        }
        // 登录态失效 / 账号不一致不该只丢一条 toast：弹窗让用户直接去该账号后台重新登录。
        // 返回 null 让批量流程停在当前这篇，避免每个账号都再撞一次同一个登录错误。
        if (account.platform === 'wechat_mp' && isWechatLoginExpiredMessage(message)) {
          const publication = useWeChatPublish.getState()
          if (publication.session?.accountId === account.accountId) publication.dismiss()
          setLoginExpiredAccount(account)
          return null
        }
        if (cause instanceof WeChatPublishError) return 'failed'
        if (account.platform === 'wechat_mp' && /封面|正文|标题|摘要|作者/.test(message)) {
          toast.error(message, { action: {
            label: '补充资料',
            onClick: () => {
              const publication = useWeChatPublish.getState()
              if (publication.session?.accountId === account.accountId) publication.dismiss()
              void openWechatForm(row, 'edit')
            },
          } })
        } else toast.error(message)
        return 'failed'
      } finally {
        inFlightRef.current.delete(operationKey)
        setBusyKeys((prev) => {
          const next = new Set(prev)
          next.delete(operationKey)
          return next
        })
      }
    },
    [current, recordPublished, setMountState, openWechatForm, wechatPublishPreflight],
  )

  /** 确认公众号发表：把最终选择的群发开关写回挂载，再启动真正流程。 */
  const confirmWechatPublish = useCallback(async () => {
    const pending = wechatConfirm
    if (!pending) return
    setWechatConfirm(null)
    const fields = pending.patch?.wechatFields ?? pending.row.mount.wechatFields
    await publishOne(pending.row, {
      wechatConfirmed: true,
      wechatPatch: { ...(pending.patch ?? {}), wechatFields: { ...fields, groupSend: pending.groupSend } },
    })
  }, [publishOne, wechatConfirm])

  /** 发布前检查的确认：清掉旧草稿身份后，用同一组参数继续（新草稿）。 */
  const confirmWechatGuard = useCallback(async () => {
    const pending = wechatGuard
    if (!pending || guardBusy) return
    setGuardBusy(true)
    try {
      await resetWechatDraftIdentity(pending.row.draft)
      setWechatGuard(null)
      await publishOne(pending.row, { ...pending.options, skipPublishGuard: true })
    } catch (cause) {
      toast.error(errorMessage(cause))
    } finally {
      setGuardBusy(false)
    }
  }, [guardBusy, publishOne, resetWechatDraftIdentity, wechatGuard])

  /** 小红书「一键发布」：在创作页点「发布」（前端已用 AlertDialog 拿到用户确认）。 */
  const publishNow = useCallback(
    async (row: Row) => {
      await publishOne(row, { xhsPublish: true })
    },
    [publishOne],
  )

  /** 小红书「接口直连自检」：探测签名函数 / cookie / 取上传许可是否可用（不改动任何内容）。 */
  const probeXhsApi = useCallback(async () => {
    const account = current
    if (!account || account.platform !== 'xiaohongshu') return
    const tid = toast.loading('正在自检小红书接口直连…')
    try {
      const probe = await ProbeXhsApi(account.accountId)
      const signer = probe.signerFound ? probe.signerNames.join(' / ') : '未找到'
      const detail = `签名函数：${signer}；cookie ${probe.cookieCount} 条；取上传许可 HTTP ${probe.permitStatus}`
      if (probe.signerFound && probe.permitOk) {
        toast.success('小红书接口直连可用', { id: tid, description: detail })
      } else {
        toast.error('小红书接口直连暂不可用', {
          id: tid,
          description: probe.message || detail,
        })
      }
    } catch (cause) {
      toast.error(errorMessage(cause), { id: tid })
    }
  }, [current])

  const pullPublishedArticles = useCallback(async () => {
    const account = current
    if (!account || account.platform !== 'wechat_mp') return
    setLoadingPublished(true)
    try {
      const list = await ListWechatPublishedArticles(account.accountId, 0, 20)
      setPublishedArticles(list ?? [])
      if (!list || list.length === 0) toast.info('没有拉到已发布文章')
      else toast.success(`已拉取 ${list.length} 篇已发布文章`)
    } catch (cause) {
      toast.error(errorMessage(cause))
    } finally {
      setLoadingPublished(false)
    }
  }, [current])

  const pullXhsPostedNotes = useCallback(async () => {
    const account = current
    if (!account || account.platform !== 'xiaohongshu') return
    setLoadingXhsPosted(true)
    try {
      const list = await ListXhsPostedNotes(account.accountId, 0)
      setXhsPostedNotes(list ?? [])
      if (!list || list.length === 0) toast.info('没有拉到已发布笔记')
      else toast.success(`已拉取 ${list.length} 篇小红书笔记`)
    } catch (cause) {
      toast.error(errorMessage(cause))
    } finally {
      setLoadingXhsPosted(false)
    }
  }, [current])

  const changeManualPublished = useCallback(
    async function changeMark(draft: LoadedDraft, undo: boolean, expectedPublishedAt?: number): Promise<void> {
      const account = current
      if (!account) return
      const accountPrefix = `${mountKey(account)}:`
      if ([...inFlightRef.current].some((key) => key.startsWith(accountPrefix))) {
        toast.info('这个账号还有操作正在处理，请等待完成后再修改状态')
        return
      }
      const operationKey = `${accountPrefix}${draft.key}`
      const toastId = `manual-published:${operationKey}`
      const changedAt = Date.now()
      inFlightRef.current.add(operationKey)
      setBusyKeys((prev) => new Set(prev).add(operationKey))
      try {
        await writePublishState(draft, ({ mounts, records }) => {
          const latest = mounts.find((mount) => mountKey(mount) === mountKey(account))
          if (!latest) throw new Error('这篇文章已取消挂载，请刷新列表')
          if (undo ? !canUndoManualPublished(latest) : latest.status === 'published') throw new Error('当前状态已变化，请刷新列表后确认')
          if (expectedPublishedAt !== undefined && latest.publishedAt !== expectedPublishedAt) throw new Error('这次标记已变更')
          if (undo) {
            const undoAt = expectedPublishedAt ?? latest.publishedAt
            const recordId = undoAt === undefined ? '' : publishRecordId({
              platform: account.platform,
              accountHandle: account.accountHandle,
              publishedAt: undoAt,
              source: 'manual',
            })
            return {
              mounts: upsertMount(mounts, undoMountManuallyPublished(latest, changedAt)),
              records: recordId ? removePublishRecord(records, recordId) : records,
            }
          }
          const next = markMountManuallyPublished(latest, changedAt)
          const matched = account.platform === 'wechat_mp'
            ? matchPublishedArticle(publishedArticles, draft.title, changedAt)
            : undefined
          const record: PublishRecord = {
            id: '',
            platform: account.platform,
            accountHandle: account.accountHandle,
            accountName: account.name,
            title: draft.title,
            coverUrl: latest.coverUrl,
            publishedAt: changedAt,
            source: 'manual',
            draftId: latest.remoteId,
            publishedAppMsgId: matched?.appMsgId,
            link: matched?.link,
          }
          record.id = publishRecordId(record)
          return {
            mounts: upsertMount(mounts, next),
            records: appendPublishRecord(records, record),
          }
        })
        if (undo) {
          toast.dismiss(toastId)
          toast.success(`已撤销已发布标记：${draft.title}`)
        } else {
          toast.success(`已标记为已发布：${draft.title}`, {
            id: toastId,
            action: { label: '撤销', onClick: () => { void changeMark(draft, true, changedAt) } },
          })
        }
      } catch (cause) {
        toast.error(errorMessage(cause))
      } finally {
        inFlightRef.current.delete(operationKey)
        setBusyKeys((prev) => {
          const next = new Set(prev)
          next.delete(operationKey)
          return next
        })
      }
    },
    [current, publishedArticles, writePublishState],
  )



  function requestDraft(row: Row) {
    if (current?.platform === 'wechat_mp') openWechatForm(row, 'draft')
    else void publishOne(row, { draftOnly: true })
  }

  const unmount = useCallback(
    async (draft: LoadedDraft) => {
      const account = current
      if (!account) return
      try {
        const mounts = await updateDraftMounts(
          draft.key,
          getDraftRecord,
          saveDraftRecord,
          (list) => withoutMount(list, account.platform, account.accountHandle),
        )
        setDrafts((prev) =>
          prev.map((item) => (item.key === draft.key ? { ...item, mounts } : item)),
        )
        toast.success(`已取消挂载：${draft.title}`)
      } catch (cause) {
        toast.error(errorMessage(cause))
      }
    },
    [current],
  )

  /**
   * 点平台行：切到该平台并顺手选中它的第一个账号。
   * 本页没有「平台级」视图（列表是按账号出的），所以不像社媒平台页那样把账号选择清空，
   * 否则点一下平台就整页变成空态。没有账号时保持原样，展开由 `!current` 兜底。
   */
  const selectPlatform = useCallback(
    (platform: MountPlatform) => {
      const first = accounts.find((account) => account.platform === platform)
      if (first) setSelected(accountKey(first))
    },
    [accounts],
  )
  const addAccount = useCallback(
    async (platform: MountPlatform) => {
      setLoginPlatform(platform)
      try {
        await usePlatformLogin.getState().start(platform)
        await load({ silent: true })
        toast.success(`${MOUNT_PLATFORM_LABEL[platform]}账号已就绪`)
      } catch (cause) {
        if (!isSilentLoginFailure(cause)) toast.error(errorMessage(cause))
      } finally {
        setLoginPlatform(null)
      }
    },
    [load],
  )

  async function publishAll(): Promise<void> {
    setConfirmBatchOpen(false)
    const targets = pendingRows
    if (targets.length === 0) {
      toast.info('这个账号下没有待发布的文章')
      return
    }
    setBatch({ done: 0, total: targets.length })
    let succeeded = 0
    try {
      for (const [index, row] of targets.entries()) {
        // 串行：发布接口本身有风控，并发只会更容易失败。
        const status = await publishOne(row, { draftOnly: true })
        if (status === null && current?.platform === 'wechat_mp') {
          toast.info(`批量保存已暂停在《${row.draft.title}》`)
          break
        }
        if (status && status !== 'failed') succeeded += 1
        setBatch({ done: index + 1, total: targets.length })
      }
    } finally {
      setBatch(null)
    }
    if (succeeded > 0) toast.success(`已处理 ${succeeded}/${targets.length} 篇`)
  }

  const grouped = useMemo(() => {
    return MOUNT_PLATFORMS.map((platform) => ({
      platform,
      accounts: accounts.filter((account) => account.platform === platform),
    }))
  }, [accounts])

  const filterOptions = useMemo(
    () =>
      FILTER_TABS.map((tab) => ({
        value: tab.value,
        label: tab.label,
        title: `${tab.label} ${statusCounts[tab.value]}`,
        trailing: (
          <span className="w-5 shrink-0 text-center text-label-sm tabular-nums opacity-70" aria-hidden>
            {statusCounts[tab.value] > 99 ? '99+' : statusCounts[tab.value] || ''}
          </span>
        ),
      })),
    [statusCounts],
  )

  const guardCopy = wechatGuard ? wechatGuardCopy(wechatGuard) : null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1">
        {/*
          左栏：平台是一级项、账号是二级项 —— 与「社媒平台」页同一套结构与样式。
          两页面对的是同一批账号，左栏长得一样才不用重新认一遍；平台色标也共用
          `PLATFORM_ACCENT`，同一个平台不会在两页里是两种颜色。
          各平台独立折叠、默认展开，选中账号不会收起其它平台。
        */}
        <ScrollArea
          className="w-52 shrink-0 border-r border-border/70" contentClassName="py-2" as="aside"

        >
          {grouped.map(({ platform, accounts: platformAccounts }) => {
            const platformSelected = current?.platform === platform
            return (
              <Collapsible key={platform} defaultOpen className="group/platform mb-0.5">
                <CollapsibleTrigger asChild>
                <Button
                  type="button"
                  variant="unstyled"
                  size="none"
                  onClick={() => selectPlatform(platform)}
                  className={cn(
                    'mx-2 flex w-[calc(100%-1rem)] items-center gap-2.5 rounded-md px-2.5 py-2 text-left font-normal transition-colors',
                    platformSelected
                      ? 'bg-accent text-accent-foreground'
                      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-6 shrink-0 items-center justify-center rounded-md',
                      PLATFORM_ACCENT[platform] ?? PLATFORM_ACCENT.other,
                      platformAccounts.length === 0 && 'opacity-60',
                    )}
                  >
                    <PlatformMark platform={platform} size={14} />
                  </span>
                  <span
                    className={cn(
                      'min-w-0 flex-1 truncate text-sm',
                      platformAccounts.length === 0 && 'opacity-60',
                    )}
                  >
                    {MOUNT_PLATFORM_LABEL[platform]}
                  </span>
                  <span
                    className={cn(
                      'shrink-0 text-label-sm tabular-nums',
                      platformAccounts.length === 0 ? 'opacity-40' : 'opacity-70',
                    )}
                  >
                    {platformAccounts.length}
                  </span>
                  <ChevronDown aria-hidden className="size-3.5 shrink-0 -rotate-90 group-data-[state=open]/platform:rotate-0" />
                </Button>
                </CollapsibleTrigger>

                {/* 二级项：先「添加账号」，再列该平台已登录的账号 */}
                <CollapsibleContent>
                  <div className="mt-0.5 ml-5 space-y-0.5 border-l border-border/60 pl-1">
                    <button
                      type="button"
                      onClick={() => void addAccount(platform)}
                      disabled={loginPlatform !== null}
                      className="flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 pl-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
                    >
                      {loginPlatform === platform ? (
                        <Loader2 className="size-3 animate-spin" aria-hidden />
                      ) : (
                        <Plus className="size-3" aria-hidden />
                      )}
                      <span>添加账号</span>
                    </button>
                    {platformAccounts.map((account) => {
                      const key = accountKey(account)
                      const active = selected === key
                      const pending = counts[mountKey(account)] ?? 0
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setSelected(key)}
                          title={account.name}
                          className={cn(
                            'flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 pl-2 text-left text-xs transition-colors',
                            active
                              ? 'bg-accent text-accent-foreground'
                              : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                          )}
                        >
                          {account.avatarUrl ? (
                            <img
                              src={account.avatarUrl}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="size-4 shrink-0 rounded-full object-cover"
                            />
                          ) : (
                            <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-[9px] font-medium text-muted-foreground">
                              {(account.name || '?').trim().slice(0, 1)}
                            </span>
                          )}
                          <span className="min-w-0 flex-1 truncate">{account.name}</span>
                          {pending > 0 ? (
                            <span className="shrink-0 text-label-sm tabular-nums opacity-70">
                              {pending}
                            </span>
                          ) : null}
                          {account.ready ? (
                            <ShieldCheck
                              className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400"
                              aria-hidden
                            />
                          ) : null}
                        </button>
                      )
                    })}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )
          })}
        </ScrollArea>

        {/* 该账号下的挂载文章 */}
        <section className="@container/publish-list flex min-w-0 flex-1 flex-col">
          {loading ? (
            <div className="flex flex-col gap-2 p-4">
              <Skeleton className="h-8 w-64" />
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          ) : !current ? (
            <Empty className="m-auto">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Share2 aria-hidden />
                </EmptyMedia>
                <EmptyTitle>还没有可发布的账号</EmptyTitle>
                <EmptyDescription>
                  先在左侧「添加账号」登录一个公众号或小红书账号；账号里的文章来自文章创作的「挂载到平台」。
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              <div className="grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-border px-3 py-2 @min-[680px]/publish-list:grid-cols-[minmax(96px,144px)_minmax(0,1fr)_auto]">
                <InputGroup className="h-8 w-full min-w-0">
                  <InputGroupAddon align="inline-start">
                    <Search aria-hidden />
                  </InputGroupAddon>
                  <InputGroupInput
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="搜索标题或正文"
                    aria-label="搜索挂载的文章"
                  />
                  {query ? (
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton size="icon-xs" aria-label="清除搜索" onClick={() => setQuery('')}>
                        <X aria-hidden />
                      </InputGroupButton>
                    </InputGroupAddon>
                  ) : null}
                </InputGroup>

                <SegmentedTabs
                  size="sm"
                  fill={false}
                  value={filter}
                  options={filterOptions}
                  onChange={setFilter}
                  ariaLabel="按发布状态筛选"
                  className="col-span-2 row-start-2 min-w-0 [&_[role=tab]]:gap-1 [&_[role=tab]]:px-1 @min-[680px]/publish-list:col-span-1 @min-[680px]/publish-list:col-start-2 @min-[680px]/publish-list:row-start-1 @min-[680px]/publish-list:justify-self-start"
                  itemAttributes={(value) => ({ 'aria-label': `${FILTER_TABS.find((tab) => tab.value === value)?.label} ${statusCounts[value]}` })}
                />

                <div className="col-start-2 row-start-1 flex shrink-0 items-center gap-1 @min-[680px]/publish-list:col-start-3">
                  {!current.ready ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5"
                      disabled={loginPlatform !== null}
                      onClick={() => void addAccount(current.platform)}
                    >
                      {loginPlatform === current.platform ? (
                        <Loader2 className="animate-spin" aria-hidden />
                      ) : (
                        <Plus aria-hidden />
                      )}
                      登录
                    </Button>
                  ) : null}
                  {filter === 'published' && (current.platform === 'wechat_mp' || current.platform === 'xiaohongshu') ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5"
                      disabled={current.platform === 'wechat_mp' ? loadingPublished : loadingXhsPosted}
                      title={current.platform === 'wechat_mp' ? '拉取公众号已发布文章' : '拉取小红书已发布笔记'}
                      onClick={() => void (current.platform === 'wechat_mp' ? pullPublishedArticles() : pullXhsPostedNotes())}
                    >
                      {(current.platform === 'wechat_mp' ? loadingPublished : loadingXhsPosted)
                        ? <Loader2 className="animate-spin" aria-hidden />
                        : <Download aria-hidden />}
                      {(current.platform === 'wechat_mp' ? loadingPublished : loadingXhsPosted) ? '拉取中…' : '拉取'}
                    </Button>
                  ) : null}
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="打开后台"
                    title="打开后台"
                    onClick={() => openBackend(current)}
                  >
                    <Share2 aria-hidden />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="刷新"
                    title="刷新"
                    disabled={loading || refreshing}
                    onClick={() => void load({ silent: true })}
                  >
                    {refreshing ? (
                      <Loader2 className="animate-spin" aria-hidden />
                    ) : (
                      <RefreshCw aria-hidden />
                    )}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    disabled={pendingRows.length === 0 || batch !== null}
                    aria-label={batch ? `发布中 ${batch.done}/${batch.total}` : `发布待发 ${pendingRows.length}`}
                    title={batch ? `发布中 ${batch.done}/${batch.total}` : `发布待发 ${pendingRows.length}`}
                    onClick={() => setConfirmBatchOpen(true)}
                  >
                    {batch ? (
                      <Loader2 className="animate-spin" aria-hidden />
                    ) : (
                      <Send aria-hidden />
                    )}
                    {batch ? '发布中' : '发布待发'}
                    <span className="min-w-5 text-center tabular-nums">{batch ? `${batch.done}/${batch.total}` : pendingRows.length > 99 ? '99+' : pendingRows.length}</span>
                  </Button>
                </div>
              </div>

              <ScrollArea className="min-h-0 flex-1" contentClassName="p-4" orientation="both">
                  {visibleRows.length === 0 && !(filter === 'published' && current.platform === 'wechat_mp' && publishedArticles.length > 0)
                    && !(filter === 'published' && current.platform === 'xiaohongshu' && xhsPostedNotes.length > 0) ? (
                    <Empty className="m-auto">
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <Send aria-hidden />
                        </EmptyMedia>
                        <EmptyTitle>
                          {rows.length === 0 ? '这个账号下还没有挂载的文章' : '没有符合筛选条件的文章'}
                        </EmptyTitle>
                        <EmptyDescription>
                          {filter === 'published' && current.platform === 'wechat_mp'
                            ? '点顶部「拉取」从公众号读取已发布文章，或到「文章创作」把文章挂载到该账号。'
                            : filter === 'published' && current.platform === 'xiaohongshu'
                              ? '点顶部「拉取」从创作平台读取已发布笔记，或到「文章创作」把文章挂载到该账号。'
                            : rows.length === 0
                              ? '到「文章创作」里用「挂载到平台」把要发的文章指派给这个账号，再回来发布。'
                              : '换个状态筛选或清空搜索关键字试试。'}
                        </EmptyDescription>
                      </EmptyHeader>
                      {rows.length === 0 ? (
                        <EmptyContent>
                          <Button size="sm" variant="outline" onClick={() => navigate('/photo-journal')}>
                            去文章创作
                          </Button>
                        </EmptyContent>
                      ) : null}
                    </Empty>
                  ) : (
                    <ul className="flex flex-col gap-2">
                      {filter === 'published' && current.platform === 'wechat_mp'
                        ? publishedArticles.map((article) => (
                            <li
                              key={`pub-${article.appMsgId}-${article.link}`}
                              className={cn(
                                'overflow-hidden rounded-lg border bg-card transition-colors',
                                viewingArticle?.link === article.link ? 'border-primary/60 bg-muted/40' : 'border-border',
                              )}
                            >
                              <button
                                type="button"
                                className="flex w-full items-center gap-3 p-2.5 text-left hover:bg-muted/60"
                                onClick={() => setViewingArticle(article)}
                              >
                                {article.cover ? (
                                  <img src={article.cover} alt="" className="size-12 shrink-0 rounded-md border border-border object-cover" referrerPolicy="no-referrer" />
                                ) : (
                                  <span className="size-12 shrink-0 rounded-md border border-border bg-muted" />
                                )}
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-ui font-medium" title={article.title}>
                                    {article.title || '（无标题）'}
                                  </span>
                                  <span className="mt-1 block text-label-sm text-muted-foreground">
                                    {formatArticleDate(article.publishedAt)} · 公众号已发布
                                  </span>
                                </span>
                              </button>
                            </li>
                          ))
                        : null}
                      {filter === 'published' && current.platform === 'xiaohongshu'
                        ? xhsPostedNotes.map((note) => (
                            <li
                              key={`xhs-pub-${note.id}-${note.link}`}
                              className={cn(
                                'overflow-hidden rounded-lg border bg-card transition-colors',
                                viewingXhsNote?.id === note.id ? 'border-primary/60 bg-muted/40' : 'border-border',
                              )}
                            >
                              <button
                                type="button"
                                className="flex w-full items-center gap-3 p-2.5 text-left hover:bg-muted/60 disabled:cursor-default disabled:hover:bg-transparent"
                                disabled={!note.link}
                                onClick={() => { setViewingArticle(null); setViewingXhsNote(note) }}
                              >
                                {note.images?.[0] ? (
                                  <img src={note.images[0]} alt="" className="size-12 shrink-0 rounded-md border border-border object-cover" referrerPolicy="no-referrer" />
                                ) : (
                                  <span className="size-12 shrink-0 rounded-md border border-border bg-muted" />
                                )}
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-ui font-medium" title={note.title}>
                                    {note.title || '（无标题）'}
                                  </span>
                                  <span className="mt-1 block text-label-sm text-muted-foreground">
                                    {note.time || (note.visibleTime ? formatRecordTime(note.visibleTime * 1000) : '')}
                                    {note.permissionMsg ? ` · ${note.permissionMsg}` : ''}
                                  </span>
                                  <span className="mt-0.5 block text-label-sm text-muted-foreground">
                                    浏览 {note.viewCount ?? 0} · 赞 {note.likes ?? 0} · 藏 {note.collectedCount ?? 0} · 评 {note.commentsCount ?? 0}
                                  </span>
                                </span>
                              </button>
                            </li>
                          ))
                        : null}
                      {visibleRows.map((row) => (
                        <PublishDraftCard
                          key={`${row.draft.key}#${mountKey(row.mount)}`}
                          title={row.draft.title}
                          snapshot={row.draft.snapshot}
                          mount={{ ...row.mount, accountName: current.name }}
                          platform={current.platform}
                          accountReady={current.ready}
                          publishedCount={row.draft.publishRecords.filter(record =>
                            record.source === 'platform' &&
                            record.platform === current.platform &&
                            record.accountHandle === current.accountHandle,
                          ).length}
                          busy={busyKeys.has(`${mountKey(current)}:${row.draft.key}`)}
                          selected={previewDraft?.draft.key === row.draft.key}
                          onSelect={() => { setViewingArticle(null); setViewingXhsNote(null); setSelectedDraftKey(row.draft.key) }}
                          onPublish={() => requestDraft(row)}
                          onResendDraft={() => requestDraft(row)}
                          onPublishNow={() => current.platform === 'wechat_mp' ? void publishOne(row) : void publishNow(row)}
                          onProbeApi={() => void probeXhsApi()}
                          onEditXhs={() => void openXhsForm(row)}
                          onPreview={() => void publishOne(row, { preview: true })}
                          onMarkPublished={() => void changeManualPublished(row.draft, false)}
                          onUndoPublished={() => void changeManualPublished(row.draft, true)}
                          onCopyText={() => void copyText(row.draft)}
                          onOpenBackend={() => openBackend(current)}
                          onUnmount={() => void unmount(row.draft)}
                        />
                      ))}
                    </ul>
                  )}
                </ScrollArea>
            </>
          )}
        </section>

        {/* 没有选中账号时不渲染预览列：右侧只剩一个空态，不如把宽度让给中间的空态。 */}
        {current ? (
          viewingArticle ? (
            <aside className="flex w-[420px] shrink-0 flex-col border-l border-border">
              <div className="flex min-h-12 items-center gap-2 border-b border-border px-4 py-2">
                <span className="min-w-0 flex-1 truncate text-ui font-medium" title={viewingArticle.title || '已发布文章'}>
                  {viewingArticle.title || '已发布文章'}
                </span>
                <Button size="icon-sm" variant="ghost" aria-label="关闭预览" title="关闭预览" onClick={() => setViewingArticle(null)}>
                  <X aria-hidden />
                </Button>
              </div>
              <div className="min-h-0 flex-1">
                <ArticleWebPane key={viewingArticle.link} url={viewingArticle.link} instanceKey={accountKey(current)} />
              </div>
            </aside>
          ) : viewingXhsNote ? (
            <aside className="flex w-[420px] shrink-0 flex-col border-l border-border">
              <div className="flex min-h-12 items-center gap-2 border-b border-border px-4 py-2">
                <span className="min-w-0 flex-1 truncate text-ui font-medium" title={viewingXhsNote.title || '已发布笔记'}>
                  {viewingXhsNote.title || '已发布笔记'}
                </span>
                <Button size="icon-sm" variant="ghost" aria-label="关闭预览" title="关闭预览" onClick={() => setViewingXhsNote(null)}>
                  <X aria-hidden />
                </Button>
              </div>
              <div className="min-h-0 flex-1">
                {viewingXhsNote.link ? (
                  <ArticleWebPane key={viewingXhsNote.link} url={viewingXhsNote.link} instanceKey={accountKey(current)} />
                ) : (
                  <p className="p-4 text-label text-muted-foreground">平台没有返回这篇笔记的地址。</p>
                )}
              </div>
            </aside>
          ) : (
          <PublishPreviewPane
            draft={
              previewDraft
                ? {
                    title: previewDraft.draft.title,
                    record: previewDraft.draft.record,
                    snapshot: previewDraft.draft.snapshot,
                    mount: previewDraft.mount,
                  }
                : null
            }
            platform={current.platform}
            accountName={current.socialName}
            accountAvatarUrl={current.avatarUrl}
            accountReady={current.ready}
            publishRecords={previewDraft?.draft.publishRecords ?? []}
            busy={previewDraft ? busyKeys.has(`${mountKey(current)}:${previewDraft.draft.key}`) : false}
            onPublish={() => {
              if (previewDraft) requestDraft(previewDraft)
            }}
            onGroupSendChange={value => { if (previewDraft) void setWechatGroupSend(previewDraft.draft, value) }}
            onPreview={() => { if (previewDraft) void publishOne(previewDraft, { preview: true }) }}
            onResendDraft={() => {
              if (previewDraft) requestDraft(previewDraft)
            }}
            onPublishNow={() => {
              if (previewDraft) void publishOne(previewDraft)
            }}
            onUndoPublished={() => {
              if (previewDraft) void changeManualPublished(previewDraft.draft, true)
            }}
            onEditWechat={() => { if (previewDraft) openWechatForm(previewDraft, 'edit') }}
            onEditXhs={() => { if (previewDraft) void openXhsForm(previewDraft) }}
          />
          )
        ) : null}
      </div>

      {wechatForm && current?.accountId === wechatForm.accountId && (
        <WechatPublicationFields
          key={`${wechatForm.accountId}:${wechatForm.row.draft.key}:${wechatForm.action}`}
          coverCandidates={wechatForm.row.draft.snapshot.coverCandidates}
          action={wechatForm.action}
          accountName={current.name}
          record={wechatForm.row.draft.record}
          mount={wechatForm.row.mount}
          onClose={() => setWechatForm(null)}
          onSave={async patch => {
            const { row, action } = wechatForm
            if (action === 'publish') {
              setWechatForm(null)
              await publishOne(row, { wechatPatch: patch })
              return
            }
            await setMountState(row.draft, patch)
            setWechatForm(null)
            if (action === 'edit') toast.success('公众号发布资料已保存')
            else await publishOne(row, { draftOnly: action === 'draft' })
          }}
        />
      )}
      {xhsForm && current?.platform === 'xiaohongshu' ? (
        <XhsPublicationFields
          key={`${current.accountId}:${xhsForm.row.draft.key}`}
          accountId={current.accountId}
          accountName={current.name}
          articleTitle={xhsForm.row.draft.title}
          articleBody={publishContentOf('xiaohongshu', xhsForm.row.draft.record, xhsForm.row.draft.title).body}
          fields={xhsForm.fields}
          onClose={() => setXhsForm(null)}
          onSave={async fields => {
            const { row } = xhsForm
            await setMountState(row.draft, { xhsFields: fields })
            setXhsForm(null)
            toast.success('小红书发布资料已保存，填入草稿时会一起应用')
          }}
        />
      ) : null}
      <Dialog open={Boolean(wechatConfirm)} onOpenChange={open => { if (!open) setWechatConfirm(null) }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader icon={Send}>
            <DialogTitle className="break-words">发布到「{wechatConfirm?.accountName}」？</DialogTitle>
            <DialogDescription className="break-words">{wechatConfirm?.row.draft.title}</DialogDescription>
          </DialogHeader>
          <div className="flex items-start justify-between gap-3 rounded-md border px-3 py-3">
            <div className="min-w-0">
              <p className="text-ui-sm font-medium">群发通知</p>
              <p className="mt-0.5 text-label-sm leading-relaxed text-muted-foreground">
                开启后会推送给关注者并占用公众号群发次数；关闭只生成文章链接。
              </p>
            </div>
            <Switch
              checked={wechatConfirm?.groupSend === true}
              onCheckedChange={value => setWechatConfirm(prev => prev ? { ...prev, groupSend: value === true } : prev)}
              aria-label="群发通知"
            />
          </div>
          <p className="text-label text-muted-foreground">确认后会在后台自动点「发表」，需要扫码时在进度弹窗里显示二维码。</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setWechatConfirm(null)}>取消</Button>
            <Button onClick={() => void confirmWechatPublish()}><Send aria-hidden />开始发布</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={Boolean(wechatGuard)} onOpenChange={open => { if (!open && !guardBusy) setWechatGuard(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader icon={CircleAlert}>
            <AlertDialogTitle>{guardCopy?.title ?? '发布前检查'}</AlertDialogTitle>
            <AlertDialogDescription>
              {guardCopy?.description}
              <span className="mt-2 block text-label-sm text-muted-foreground">
                {wechatGuard?.row.draft.title}
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={guardBusy}>取消</AlertDialogCancel>
            <AlertDialogAction disabled={guardBusy} onClick={() => void confirmWechatGuard()}>
              {guardBusy ? '处理中…' : '新建草稿并继续'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmBatchOpen} onOpenChange={setConfirmBatchOpen}>
        <AlertDialogContent>
          <AlertDialogHeader icon={Send}>
            <AlertDialogTitle>向「{current?.name ?? '当前账号'}」发布 {pendingRows.length} 篇？</AlertDialogTitle>
            <AlertDialogDescription>
              按顺序逐篇处理，不会并发（并发更容易触发平台风控）。
              {current?.platform === 'wechat_mp'
                ? '公众号将逐篇保存草稿。需要发布时，在对应文章上选择「发布」。'
                : '小红书会逐篇打开图文编辑页填入内容并尝试保存草稿（找不到「暂存离开」时，留在窗口里的那篇需要你自己保存）。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void publishAll()}>开始发布</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog open={Boolean(loginExpiredAccount)} onOpenChange={open => { if (!open) setLoginExpiredAccount(null) }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader icon={LogIn}>
            <DialogTitle className="break-words">公众号登录已失效</DialogTitle>
            <DialogDescription className="break-words">
              {loginExpiredAccount
                ? `「${loginExpiredAccount.name}」的公众号登录态无法确认，请重新登录并确认后台当前账号与所选公众号一致后再发布。`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <p className="text-label text-muted-foreground">
            点「去登录」会打开该账号的公众号后台；在窗口里扫码登录后，回到这里重新发布即可。
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLoginExpiredAccount(null)}>取消</Button>
            <Button
              onClick={() => {
                const account = loginExpiredAccount
                setLoginExpiredAccount(null)
                if (account) openBackend(account)
              }}
            >
              <LogIn aria-hidden />去登录
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
