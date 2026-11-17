/**
 * 「成文落稿」的桥：article_propose_draft 工具在渲染进程里等，UI 在输入框上方弹出一张
 * 预览确认卡；用户点「存为文章」才真正创建本地草稿，取消则什么都不落。
 *
 * 与 user-question 是同一个套路（模块级 store + useSyncExternalStore + 挂起 Promise），
 * 语义不同：那边是「你选哪个」，这里是「这份成文要不要落稿」——所以多一个
 * created 状态：确认并创建成功后卡片不消失，变成「已创建 + 打开文章」的成功条，
 * 让用户一键跳到文章页；用户点关闭才移除。Promise 在创建成功那一刻就 resolve，
 * 模型不必等用户点「打开」。
 */
import { useMemo, useSyncExternalStore } from 'react'
import {
  getBlogDraftFromDB,
  getStoryEditorDraftFromDB,
  saveBlogDraftToDB,
  saveStoryEditorDraftToDB,
  type DraftFileEntry,
} from '@/lib/db/client-db'
import { ReadArticle } from '@/../bindings/mo-gallery-desktop/app'
import { resolveArticleOverwriteTarget } from './overwrite'
import { localizeDraftAttachments } from './attachment-assets'

export type ArticleDraftSettlement =
  | { kind: 'created'; draftKey: string }
  | { kind: 'cancelled' }
  | { kind: 'timeout' }

/** 一张卡 = 一次落稿请求。createdDraftKey 非空表示已确认落稿，卡片处于成功态。 */
export type PendingArticleDraft = {
  id: string
  conversationId: string
  title: string
  markdown: string
  deadlineAt: number
  createdDraftKey?: string
  createdAtError?: string
  /** AI 这一轮改写所依据的文章（工具传入的 sourceKey）；读不到时为空。 */
  sourceKey?: string
  sourceTitle?: string
  /** 原稿正文：有值才做左右对照，并允许「保存」覆盖原文章。 */
  sourceMarkdown?: string
  /** 覆盖保存成功：成功条据此换成「已保存到原文章」。 */
  savedToSource?: boolean
  /**
   * 这张卡归属的助手消息 id（内建 Agent 落稿时写入）。有值时卡片跟着那条消息走；
   * 外部 CLI 的桥拿不到消息 id，留空 —— 由宿主把它放在消息流末尾。
   */
  anchorMessageId?: string
}

type PendingEntry = PendingArticleDraft & {
  settle: (settlement: ArticleDraftSettlement) => void
}

/** 与提问卡同一个量级：足够用户离开一会儿再回来，又不让一轮对话无限挂着。 */
const DRAFT_TIMEOUT_MS = 10 * 60 * 1000

const pendingById = new Map<string, PendingEntry>()
const listeners = new Set<() => void>()
let snapshot: PendingArticleDraft[] = []

function emitChange(): void {
  snapshot = [...pendingById.values()].map((entry) => {
    const pending = { ...entry }
    delete (pending as Partial<PendingEntry>).settle
    return pending
  })
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getSnapshot(): PendingArticleDraft[] {
  return snapshot
}

/** 预览卡是否挂载着。没挂载时工具不注册 / 直接失败，否则 Promise 会挂到超时。 */
export function hasArticleDraftSurface(): boolean {
  return listeners.size > 0
}

export function usePendingArticleDrafts(conversationId: string | null): PendingArticleDraft[] {
  const drafts = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return useMemo(() => {
    if (!conversationId) return []
    // conversationId 为空串的条目来自外部 CLI 桥（那边不知道对话 id）：任何宿主都接。
    // 只留没有归属消息的：有归属的由那条消息自己渲染（见 usePendingArticleDraftsForMessage）。
    return drafts.filter(item => !item.anchorMessageId
      && (item.conversationId === conversationId || item.conversationId === ''))
  }, [drafts, conversationId])
}

/** 某条助手消息自己名下的落稿卡（内建 Agent 的 tool call 与该消息绑定）。 */
export function usePendingArticleDraftsForMessage(messageId: string | undefined): PendingArticleDraft[] {
  const drafts = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return useMemo(
    () => (messageId ? drafts.filter(item => item.anchorMessageId === messageId) : []),
    [drafts, messageId],
  )
}

/**
 * 另存为副本：新建一篇本地草稿（本地优先，不写远端），成功后卡片转入成功态。
 * 返回创建结果给调用方做 toast；失败时卡片留在原地，用户可以重试或取消。
 */
export async function confirmArticleDraft(id: string): Promise<{ ok: true; draftKey: string } | { ok: false; reason: string }> {
  const pending = pendingById.get(id)
  if (!pending) return { ok: false, reason: '这张卡已经不在了' }
  try {
    const draftKey = await createLocalBlogDraft(pending.title, pending.markdown)
    pending.settle({ kind: 'created', draftKey })
    return { ok: true, draftKey }
  } catch (error) {
    const reason = error instanceof Error && error.message ? error.message : String(error)
    pending.createdAtError = reason
    emitChange()
    return { ok: false, reason }
  }
}

/**
 * 保存到原文章：把 AI 改写后的正文写回这一轮读取的那篇（保留它的标识与位置）。
 *
 * 与「另存为副本」共用成功态：卡片收成一条「已保存」并给出「打开文章」。
 */
export async function saveArticleDraftToSource(id: string): Promise<{ ok: true; draftKey: string } | { ok: false; reason: string }> {
  const pending = pendingById.get(id)
  if (!pending) return { ok: false, reason: '这张卡已经不在了' }
  if (!pending.sourceKey || pending.sourceMarkdown === undefined) {
    return { ok: false, reason: '找不到这篇原文章，只能另存为副本' }
  }
  try {
    await overwriteLocalArticle(pending.sourceKey, pending.markdown)
    pending.createdAtError = undefined
    pending.savedToSource = true
    pending.settle({ kind: 'created', draftKey: pending.sourceKey })
    return { ok: true, draftKey: pending.sourceKey }
  } catch (error) {
    const reason = error instanceof Error && error.message ? error.message : String(error)
    pending.createdAtError = reason
    emitChange()
    return { ok: false, reason }
  }
}

export function cancelArticleDraft(id: string): boolean {
  const pending = pendingById.get(id)
  if (!pending) return false
  pending.settle({ kind: 'cancelled' })
  return true
}

/** 关掉成功态的卡片（只是移除界面元素，草稿已经在本地了）。 */
export function dismissArticleDraft(id: string): void {
  if (pendingById.delete(id)) emitChange()
}

/** 中止这一轮时把还挂着的落稿卡一起收掉，否则卡留在界面上、Promise 也永远不 resolve。 */
export function cancelArticleDrafts(conversationId: string): void {
  for (const pending of [...pendingById.values()]) {
    if (pending.conversationId === conversationId) pending.settle({ kind: 'cancelled' })
  }
}

export async function requestArticleDraft(params: {
  id: string
  conversationId: string
  title: string
  markdown: string
  /** AI 这一轮改写所依据的文章键：用来取原稿做左右对照，并支持覆盖保存。 */
  sourceKey?: string
  /** 归属的助手消息 id（内建 Agent 传；外部桥不传）。 */
  anchorMessageId?: string
  signal?: AbortSignal
  timeoutMs?: number
}): Promise<ArticleDraftSettlement> {
  if (params.signal?.aborted) return Promise.resolve({ kind: 'cancelled' })
  const timeoutMs = params.timeoutMs ?? DRAFT_TIMEOUT_MS
  // 原稿先读出来再挂卡：卡一出现就能给出左右对照，用户不用等第二次加载。
  const original = params.sourceKey ? await loadArticleOriginal(params.sourceKey) : null
  if (params.signal?.aborted) return { kind: 'cancelled' }

  return new Promise((resolve) => {
    let settled = false
    const settle = (settlement: ArticleDraftSettlement) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutId)
      params.signal?.removeEventListener('abort', handleAbort)
      if (settlement.kind === 'created') {
        // created 例外：卡片留在列表里转成功态（用户还要点「打开文章」），只清掉等待语义。
        const entry = pendingById.get(params.id)
        if (entry) {
          entry.createdDraftKey = settlement.draftKey
          entry.createdAtError = undefined
          emitChange()
        }
        resolve({ kind: 'created', draftKey: settlement.draftKey })
        return
      }
      pendingById.delete(params.id)
      emitChange()
      resolve(settlement)
    }
    const handleAbort = () => settle({ kind: 'cancelled' })
    const timeoutId = window.setTimeout(() => settle({ kind: 'timeout' }), timeoutMs)
    pendingById.set(params.id, {
      id: params.id,
      conversationId: params.conversationId,
      title: params.title,
      markdown: params.markdown,
      deadlineAt: Date.now() + timeoutMs,
      ...(original ? {
        sourceKey: params.sourceKey,
        sourceTitle: original.title,
        sourceMarkdown: original.markdown,
      } : {}),
      ...(params.anchorMessageId ? { anchorMessageId: params.anchorMessageId } : {}),
      settle,
    })
    params.signal?.addEventListener('abort', handleAbort, { once: true })
    emitChange()
  })
}

/**
 * 创建本地博客草稿（milkdown）。键沿用既有前缀 blog_draft_<uuid>（article-sync 契约：
 * articles.KindFor 与 rekey 都靠前缀识别），发布与否完全是之后用户在文章页的事，
 * 这里只落本地、不写任何远端。
 *
 * 对话附件（聊天输入图）先复制进这篇的 assets/，正文换成文章内地址再落盘 ——
 * 输入图的回环地址只在本进程有效，留在草稿里发布后就是裂图。
 */
async function createLocalBlogDraft(title: string, markdown: string): Promise<string> {
  const blogId = crypto.randomUUID()
  const key = `blog_draft_${blogId}`
  const localized = await localizeDraftAttachments(key, markdown)
  await saveBlogDraftToDB({
    blogId,
    title,
    editorType: 'milkdown',
    contentEditorTypes: ['milkdown'],
    tiptapContent: '',
    milkContent: localized.markdown,
    category: '',
    tags: '',
    isPublished: false,
    ...(localized.files.length > 0 ? { files: localized.files } : {}),
  })
  return key
}

/**
 * 取原稿正文。
 *
 * 只认 Markdown 正文：老文章可能只有 TipTap 快照，那不是编辑器当前的语法，拿来左右
 * 对照只会满屏噪音。读不到（键失效、正文为空）就不做对照，卡片退回「只看新版本」。
 */
async function loadArticleOriginal(key: string): Promise<{ title: string; markdown: string } | null> {
  try {
    const article = await ReadArticle(key)
    if (!article) return null
    if (article.bodyFormat && article.bodyFormat !== 'markdown') return null
    const markdown = article.body ?? ''
    if (!markdown.trim()) return null
    return { title: article.title ?? '', markdown }
  } catch {
    return null
  }
}

/**
 * 把改写后的正文写回原文章（保留原文章的键与位置）。
 *
 * 两类文章各走各自的本地草稿写入口：只换正文与编辑器类型，标题、素材关联、发布状态、
 * 叙事日期等一概沿用原记录 —— 这里做的是「同一篇文章的新版本」，不是新建。
 */
async function overwriteLocalArticle(key: string, markdown: string): Promise<void> {
  const target = resolveArticleOverwriteTarget(key)
  if (!target) throw new Error('这篇文章不支持覆盖保存，请另存为副本')
  // 附件先落进这篇文章的 assets/：改写后的正文里引用的是聊天输入图，换掉才可长期使用。
  const localized = await localizeDraftAttachments(key, markdown)
  if (target.kind === 'blog') {
    const blogId = target.blogId
    const existing = await getBlogDraftFromDB(blogId)
    if (!existing) throw new Error('原文章已经不在本地草稿里了')
    const files = mergeDraftFiles(existing.files, localized.files)
    await saveBlogDraftToDB({
      blogId,
      title: existing.title,
      editorType: 'milkdown',
      contentEditorTypes: ['milkdown'],
      tiptapContent: existing.tiptapContent ?? '',
      tiptapContentJson: existing.tiptapContentJson ?? null,
      milkContent: localized.markdown,
      category: existing.category ?? '',
      tags: existing.tags ?? '',
      isPublished: existing.isPublished,
      cloudSynced: false,
      ...(files.length > 0 ? { files } : {}),
    })
    return
  }
  const existing = await getStoryEditorDraftFromDB(target.key)
  if (!existing) throw new Error('原文章已经不在本地草稿里了')
  const files = mergeDraftFiles(existing.files, localized.files)
  await saveStoryEditorDraftToDB({
    draftId: target.key,
    storyId: existing.storyId,
    title: existing.title,
    editorType: 'milkdown',
    contentEditorTypes: ['milkdown'],
    tiptapContent: existing.tiptapContent ?? '',
    tiptapContentJson: existing.tiptapContentJson ?? null,
    milkContent: localized.markdown,
    isPublished: existing.isPublished,
    createdAt: existing.createdAt,
    storyDate: existing.storyDate,
    coverPhotoId: existing.coverPhotoId ?? null,
    coverCrop: existing.coverCrop ?? null,
    pendingCoverId: existing.pendingCoverId ?? null,
    photoIds: existing.photoIds ?? [],
    files,
    cloudSynced: false,
  })
}

/** 把新落盘的素材并进原有清单（同 id 以新的为准，其余原样保留）。 */
function mergeDraftFiles(existing: DraftFileEntry[] | undefined, added: DraftFileEntry[]): DraftFileEntry[] {
  const current = existing ?? []
  if (added.length === 0) return current
  const byId = new Map(current.map(entry => [entry.id, entry]))
  for (const entry of added) byId.set(entry.id, { ...byId.get(entry.id), ...entry })
  return [...byId.values()]
}
