/**
 * 页面上下文注册表 —— 悬浮球 / AI 工具与「当前页面」之间唯一的桥。
 *
 * 悬浮球挂在 `App` 上（路由之外、常驻不卸载），所以它读不到文章编辑页里的 React 状态；
 * 反过来让球去全局 store 里捞正文也不对：正文的真身在编辑器实例里，且随时在变。
 *
 * 于是由页面在挂载时注册：读一条「按需取快照」的函数，写一条「按原文定位后替换」的函数。
 * 读的快照一定是调用那一刻的正文，而不是某个渲染时刻的副本。
 *
 * 谁在需要：
 *
 * - 内建 Agent 的工具循环（`page-tools.ts` 里的 `page_read_context` / `page_apply_edit`）；
 * - 外部 CLI 的 MCP 桥（`page-mcp-bridge.ts`，同名工具，由 Go 侧的 desktop MCP server 转发）。
 *
 * 两者都靠 `hasArticlePageContext()` / `hasArticlePageWriter()` 决定要不要把工具摆到模型面前。
 */
import type { MilkdownTextEdit, MilkdownTextEditResult } from '@mo-gallery/milkdown'
import type { PhotoDto } from '@/lib/api/types'


/** 素材面板里未落盘的待传项：AI 快照要把它们连同可定位的引用一起交给模型。 */
export type ArticlePendingAsset = {
  /** 本地资源库资产 id（photos_context 按 id 可查拍摄信息与图片地址）。 */
  assetId?: string
  /** 展示名。 */
  fileName: string
  /** 本地资源库项导入时解析出的磁盘绝对路径；CLI Agent 可直接按路径读文件。 */
  filePath?: string
  /** 本地文件来源已随草稿落盘时，文章 assets/ 里的文件名。 */
  storedName?: string
  /** 已有云端副本时的云端照片 id。 */
  cloudPhotoId?: string
  /** 库维度的长期预览地址（资源库来源）；可作 ::media 的 src。 */
  previewUrl?: string
}

/** 文章编辑页此刻的状态快照。 */
export type ArticlePageContext = {
  /** 文章在文章工作区里的键（`story_editor_<id>`，与本地草稿键同口径）。 */
  key: string
  title: string
  /** 当前正文（Markdown）：取自编辑器实时值，不是上次落盘的内容。 */
  markdown: string
  /** 磁盘上的文章文件夹绝对路径；还没落盘时为空串。 */
  folderPath: string
  /** 站内照片：用来把正文里的图片解析成绝对地址。 */
  photos: PhotoDto[]
  /** 图床域名，解析相对地址用。 */
  cdnDomain?: string
  /** 素材面板里已选入、还没落盘的待传项（含本地资源库项与本地文件项）。 */
  pendingAssets: ArticlePendingAsset[]
}

let reader: (() => ArticlePageContext | null | Promise<ArticlePageContext | null>) | null = null

/**
 * 注册页面上下文；返回注销函数（页面卸载或换文章时调用）。
 *
 * 正文一律走 `reader` 现取，不在这里缓存副本。
 */
export function registerArticlePageContext(
  next: () => ArticlePageContext | null | Promise<ArticlePageContext | null>,
): () => void {
  reader = next
  return () => {
    // 只有自己还是当前注册者时才清空：换文章时新的注册可能已经发生。
    if (reader === next) reader = null
  }
}

/** 现在是否真的有页面可供 AI 读取（同步，用来决定要不要注册 `page_read_context`）。 */
export function hasArticlePageContext(): boolean {
  return reader !== null
}

/**
 * 读取当前页面上下文；不在文章编辑页（或没在编辑）时返回 null。
 *
 * 允许是异步的：实现里要问一次 Go 侧拿文章文件夹路径（`GetArticleFolderPath`），
 * 而这个路径只有真正需要时才值得去问。
 */
export async function readArticlePageContext(): Promise<ArticlePageContext | null> {
  return reader ? await reader() : null
}

let writer: ((edit: MilkdownTextEdit) => Promise<MilkdownTextEditResult>) | null = null

/**
 * 注册「改正文」的通道；返回注销函数。
 *
 * 写操作不缓存、也不排队：每次调用都落到编辑器当时的状态上（定位现算），所以页面换了、
 * 文章换了、正文被用户改了，都不会像缓存副本那样悄悄改错地方。
 */
export function registerArticlePageWriter(
  next: (edit: MilkdownTextEdit) => Promise<MilkdownTextEditResult>,
): () => void {
  writer = next
  return () => {
    if (writer === next) writer = null
  }
}

/** 现在是否能把改动写回正文（决定要不要把 `page_apply_edit` 交给模型）。 */
export function hasArticlePageWriter(): boolean {
  return writer !== null
}

/** 按原文定位替换一段正文；没有可写通道时如实返回原因。 */
export async function applyArticlePageEdit(edit: MilkdownTextEdit): Promise<MilkdownTextEditResult> {
  if (!writer) return { ok: false, reason: '当前不在可编辑的文章正文里。' }
  return writer(edit)
}

