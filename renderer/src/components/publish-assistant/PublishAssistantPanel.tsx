'use client'

import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronDown, Download, Loader2, Plus, RefreshCw, Search, Send, Share2, ShieldCheck, X } from 'lucide-react'
import { toast } from 'sonner'

import { Events } from '@wailsio/runtime'
import { loadPublishAccounts, type PublishAccountOption } from '@/lib/social/accounts'
import { CheckOpsAccountLogin } from '@/../bindings/mo-gallery-desktop/app'
import { PublishDraftCard } from '@/components/publish-assistant/PublishDraftCard'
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
import { ListWechatPublishedArticles, LoadWechatPublishedArticles, PublishWeChatWebDraft, wechatWebPublishInput, type WechatPublishedArticle } from '@/lib/wechat-web'
import { PublishXhsDraft, ProbeXhsApi, xhsDraftInput } from '@/lib/xhs-draft'
import { draftSnapshotOf, type DraftPublishSnapshot } from '@/lib/article-sync/publish-draft'
import { publishContentOf } from '@/lib/article-sync/platform-content'
import {
  MOUNT_PLATFORM_LABEL,
  MOUNT_PLATFORMS,
  canUndoManualPublished,
  markMountManuallyPublished,
  mountKey,
  platformMountsOf,
  updateDraftMounts,
  upsertMount,
  undoMountManuallyPublished,
  withoutMount,
  type MountPlatform,
  type MountStatus,
  type PlatformMount,
} from '@/lib/article-sync/platform-mounts'
import { isSilentLoginFailure, usePlatformLogin } from '@/store/platform-login'
import { isSilentPublishFailure, useWeChatPublish } from '@/store/wechat-publish'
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
  snapshot: DraftPublishSnapshot
}

interface Row {
  draft: LoadedDraft
  mount: PlatformMount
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

export function PublishAssistantPanel() {
  const navigate = useNavigate()
  const [accounts, setAccounts] = useState<AccountOption[]>([])
  const [drafts, setDrafts] = useState<LoadedDraft[]>([])
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set())
  const [coverBusyKey, setCoverBusyKey] = useState<string | null>(null)
  /** 正在处理的「平台#账号:草稿」键；同账号串行，避免同时操作同一个平台网页。 */
  const inFlightRef = useRef<Set<string>>(new Set())
  const [loginPlatform, setLoginPlatform] = useState<MountPlatform | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<StatusFilter>('all')
  /** 右侧预览的是哪一篇（草稿 key）；被筛掉 / 换账号时回落到列表第一篇。 */
  const [selectedDraftKey, setSelectedDraftKey] = useState('')
  const [confirmBatchOpen, setConfirmBatchOpen] = useState(false)
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null)
  /** 从公众号后台拉回来的「已发表」文章（只读列表）。 */
  const [publishedArticles, setPublishedArticles] = useState<WechatPublishedArticle[]>([])
  const [loadingPublished, setLoadingPublished] = useState(false)
  /** 右侧正在用网页视图查看的已发表文章。 */
  const [viewingArticle, setViewingArticle] = useState<WechatPublishedArticle | null>(null)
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

  useEffect(() => {
    const currentKey = current ? accountKey(current) : ''
    if (publishedAccountKeyRef.current !== currentKey) {
      setViewingArticle(null)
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

  /** 单篇发布：公众号建草稿 / 小红书填图文；返回结果是新的挂载状态。 */
  const publishOne = useCallback(
    async (row: Row, opts?: { draftOnly?: boolean; xhsPublish?: boolean; xhsApi?: boolean }): Promise<MountStatus | null> => {
      const account = current
      if (!account) return null
      const { draft, mount } = row
      if (!account.ready) {
        toast.error(`${MOUNT_PLATFORM_LABEL[account.platform]}「${account.name}」还没有登录`)
        return null
      }
      // 草稿 / 发布前先确认该账号当前确实是登录状态（复用账号页的登录态检测：读该账号
      // 分区里的实时会话判定，不打开窗口）。未登录直接拦下，避免建草稿/发布到失效会话。
      const login = await CheckOpsAccountLogin(account.accountId).catch(() => null)
      if (!login || login.status !== 'logged_in') {
        toast.error(`${MOUNT_PLATFORM_LABEL[account.platform]}「${account.name}」登录已失效，请先到「社媒平台」页重新登录该账号`)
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
      try {
        // 重试读取最新草稿，避免编辑器已补图而列表仍使用旧快照。
        const latestRecord = await getDraftRecord(draft.key)
        if (!latestRecord) throw new Error('这篇草稿已不存在，请刷新列表')
        const latestSnapshot = draftSnapshotOf(latestRecord, draft.title)
        setDrafts((prev) => prev.map((item) => item.key === draft.key
          ? { ...item, record: latestRecord, snapshot: latestSnapshot }
          : item))
        // 正文按平台分别转化，预览与发布共用这一份结果
        const content = publishContentOf(account.platform, latestRecord, draft.title)
        if (account.platform === 'wechat_mp') {
          const html = content.html ?? ''
          if (!html.trim()) throw new Error('正文为空，无法推送草稿')
          const publishInput = new wechatWebPublishInput({
            title: draft.title,
            author: '',
            contentHtml: html,
            digest: '',
            coverUrl: mount.coverUrl ?? '',
          })
          // 批量 / 只建草稿：保持旧的纯接口建草稿路径（批量里不逐篇卡在扫码）。
          if (opts?.draftOnly) {
            const result = await PublishWeChatWebDraft(account.accountId, publishInput)
            if (!result?.appMsgId) throw new Error('公众号没有返回 appMsgId，请到后台草稿箱确认')
            await setMountState(draft, {
              status: 'awaiting_confirm',
              remoteId: result.appMsgId,
              message: '草稿已建好：点「推送草稿」可发起发表并扫码，或到后台「草稿箱」手动发表',
            })
            toast.success(`已推送到草稿箱：${draft.title}`)
            return 'awaiting_confirm'
          }
          // 完整发表：Go 侧建草稿 → 打开后台点「发表」→ 平台要扫码时二维码经弹窗显示。
          // 这里阻塞到终态（成功或失败 / 取消），弹窗本体由 WeChatPublishDialog 渲染。
          const snapshot = await useWeChatPublish
            .getState()
            .start(account.accountId, publishInput, account.name)
          await setMountState(draft, {
            status: 'published',
            remoteId: snapshot.appMsgId || mount.remoteId,
            publishedAt: Date.now(),
            message: undefined,
          })
          toast.success(`已发表到公众号：${draft.title}`)
          return 'published'
        }

        // 小红书：没有开放接口，于是把「这篇的图片 + 标题 + 正文」填进该账号创作平台的
        // 图文编辑页（Go 侧 CDP 驱动，见 app_xhs_draft.go）。默认存草稿；一键发布时点「发布」。
        // 平台上限（标题 20 字 / 正文 1000 字）由 Go 侧截断并在 message 里说明。
        if (!content.body.trim()) throw new Error('正文为空，没有可填入的内容')
        if (latestSnapshot.images.length === 0) throw new Error('小红书图文笔记至少要一张图，请在文章中添加图片后再试')
        // 小红书没有开放发布接口：走 CDP 把图片 / 标题 / 正文填进该账号的创作页（PublishXhsDraft）。
        // 不用「接口直连」——小红书已要求 X-S-Common 等风控头，自拼签名请求会被判 old channel closed。
        const publishFn = PublishXhsDraft
        const filled = await publishFn(
          account.accountId,
          new xhsDraftInput({
            title: draft.title,
            body: content.body,
            images: latestSnapshot.images.map((image) => image.displayUrl),
            mode: opts?.xhsPublish ? 'publish' : '',
          }),
        )
        if (filled?.published) {
          await setMountState(draft, {
            status: 'published',
            remoteId: filled.noteUrl || mount.remoteId,
            publishedAt: Date.now(),
            message: filled.message || '已在小红书发布',
          })
          toast.success(`已发布到小红书：${draft.title}`)
          return 'published'
        }
        if (!filled) throw new Error('小红书没有返回处理结果，请到窗口确认')
        const nextStatus = filled.saved ? 'draft' : 'awaiting_confirm'
        await setMountState(draft, { status: nextStatus, remoteId: filled.noteUrl || mount.remoteId, message: filled.message })
        if (filled.saved) toast.success(`已存入小红书草稿：${draft.title}`)
        else toast.info(filled.message || '内容已填入，请到小红书窗口确认保存')
        return nextStatus
      } catch (cause) {
        const message = errorMessage(cause)
        if (isSilentPublishFailure(cause)) {
          // 用户主动取消发表：不算失败，保留「待扫码确认」出口，草稿仍在后台。
          await setMountState(draft, {
            status: 'awaiting_confirm',
            message: '已取消发表：草稿已建好，可再次「推送草稿」发表，或到后台发表',
          }).catch(() => undefined)
          return 'awaiting_confirm'
        }
        await setMountState(draft, { status: 'failed', message }).catch(() => undefined)
        toast.error(message)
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
    [current, setMountState],
  )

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
      if (!list || list.length === 0) toast.info('没有拉到已发表文章')
      else toast.success(`已拉取 ${list.length} 篇已发表文章`)
    } catch (cause) {
      toast.error(errorMessage(cause))
    } finally {
      setLoadingPublished(false)
    }
  }, [current])

  const changeManualPublished = useCallback(
    async (draft: LoadedDraft, undo: boolean) => {
      const account = current
      if (!account) return
      const accountPrefix = `${mountKey(account)}:`
      if ([...inFlightRef.current].some((key) => key.startsWith(accountPrefix))) {
        toast.info('这个账号还有操作正在处理，请等待完成后再修改状态')
        return
      }
      const operationKey = `${accountPrefix}${draft.key}`
      inFlightRef.current.add(operationKey)
      setBusyKeys((prev) => new Set(prev).add(operationKey))
      try {
        const mounts = await updateDraftMounts(draft.key, getDraftRecord, saveDraftRecord, (list) => {
          const latest = list.find((mount) => mountKey(mount) === mountKey(account))
          if (!latest) throw new Error('这篇文章已取消挂载，请刷新列表')
          if (undo && !canUndoManualPublished(latest)) throw new Error('当前状态已变化，请刷新列表后确认')
          const next = undo
            ? undoMountManuallyPublished(latest, Date.now())
            : markMountManuallyPublished(latest, Date.now())
          return upsertMount(list, next)
        })
        setDrafts((prev) => prev.map((item) => item.key === draft.key ? { ...item, mounts } : item))
        toast.success(undo ? `已撤销已发表标记：${draft.title}` : `已标记为已发布：${draft.title}`)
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
    [current],
  )

  const changeCover = useCallback(
    async (draft: LoadedDraft, url: string) => {
      setCoverBusyKey(draft.key)
      try {
        await setMountState(draft, { coverUrl: url })
        toast.success(url ? '封面已保存' : '已清除封面')
      } catch (cause) {
        toast.error(errorMessage(cause))
      } finally {
        setCoverBusyKey(null)
      }
    },
    [setMountState],
  )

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
                  {filter === 'published' && current.platform === 'wechat_mp' ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5"
                      disabled={loadingPublished}
                      title="拉取公众号已发表文章"
                      onClick={() => void pullPublishedArticles()}
                    >
                      {loadingPublished ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
                      {loadingPublished ? '拉取中…' : '拉取'}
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
                  {visibleRows.length === 0 && !(filter === 'published' && current.platform === 'wechat_mp' && publishedArticles.length > 0) ? (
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
                            ? '点顶部「拉取」从公众号读取已发表文章，或到「文章创作」把文章挂载到该账号。'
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
                                    {formatArticleDate(article.publishedAt)} · 公众号已发表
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
                          busy={busyKeys.has(`${mountKey(current)}:${row.draft.key}`)}
                          selected={previewDraft?.draft.key === row.draft.key}
                          onSelect={() => { setViewingArticle(null); setSelectedDraftKey(row.draft.key) }}
                          onPublish={() => void publishOne(row, { draftOnly: true })}
                          onResendDraft={() => void publishOne(row, { draftOnly: true })}
                          onPublishNow={() => void publishNow(row)}
                          onProbeApi={() => void probeXhsApi()}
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
                <span className="min-w-0 flex-1 truncate text-ui font-medium" title={viewingArticle.title || '已发表文章'}>
                  {viewingArticle.title || '已发表文章'}
                </span>
                <Button size="icon-sm" variant="ghost" aria-label="关闭预览" title="关闭预览" onClick={() => setViewingArticle(null)}>
                  <X aria-hidden />
                </Button>
              </div>
              <div className="min-h-0 flex-1">
                <ArticleWebPane key={viewingArticle.link} url={viewingArticle.link} instanceKey={accountKey(current)} />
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
            busy={previewDraft ? busyKeys.has(`${mountKey(current)}:${previewDraft.draft.key}`) : false}
            coverSaving={previewDraft?.draft.key === coverBusyKey}
            onPublish={() => {
              if (previewDraft) void publishOne(previewDraft)
            }}
            onResendDraft={() => {
              if (previewDraft) void publishOne(previewDraft, { draftOnly: true })
            }}
            onMarkPublished={() => {
              if (previewDraft) void changeManualPublished(previewDraft.draft, false)
            }}
            onUndoPublished={() => {
              if (previewDraft) void changeManualPublished(previewDraft.draft, true)
            }}
            onCoverChange={(url) => {
              if (previewDraft) void changeCover(previewDraft.draft, url)
            }}
          />
          )
        ) : null}
      </div>

      <AlertDialog open={confirmBatchOpen} onOpenChange={setConfirmBatchOpen}>
        <AlertDialogContent>
          <AlertDialogHeader icon={Send}>
            <AlertDialogTitle>向「{current?.name ?? '当前账号'}」发布 {pendingRows.length} 篇？</AlertDialogTitle>
            <AlertDialogDescription>
              按顺序逐篇处理，不会并发（并发更容易触发平台风控）。
              {current?.platform === 'wechat_mp'
                ? '公众号只会建草稿，还需要你到后台「草稿箱」点发表并扫码确认。'
                : '小红书会逐篇打开图文编辑页填入内容并尝试保存草稿（找不到「暂存离开」时，留在窗口里的那篇需要你自己保存）。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void publishAll()}>开始发布</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
