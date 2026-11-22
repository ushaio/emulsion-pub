/**
 * 文章文档 —— 右侧网页视图里那一篇文章的可读形态。
 *
 * 为什么不直接在渲染层读 DOM：文章跑在 `<webview>` 的独立进程里，渲染层拿不到它的
 * document；只有主进程能按 guest 的 webContents.id 取到（见 electron/main.cjs 的
 * ARTICLE_EXTRACT_SCRIPT）。
 *
 * 这份文档是两条能力共用的输入，也是它们不必各写一套抓取的原因：
 *   1. 导出 PDF：标题用来定文件名，打印交给 printToPDF 还原真实排版。
 *   2. AI 内容提炼（待接）：`text` 就是喂给模型的正文，`title` / `byline` / `url` 作为出处。
 */

export interface ArticleDocument {
  /** 文章地址（guest 里的 location.href，可能被站点重定向过）。 */
  url: string
  title: string
  byline: string
  publishedAt: string
  /** 正文纯文本，段落之间保留空行。 */
  text: string
}

function articleBridge() {
  const bridge = window.__EMULSION__?.article
  if (!bridge) throw new Error('文章导出仅桌面端可用')
  return bridge
}

/** 读取当前网页视图里的文章文档。AI 提炼将来直接复用这一份。 */
export async function readArticleDocument(webContentsId: number): Promise<ArticleDocument> {
  return (await articleBridge().read({ webContentsId })) as ArticleDocument
}

/** 一次导出 PDF 的结果。图片统计来自打印前那一轮「催图」。 */
export interface ExportedPdf {
  filePath: string
  /** 页面里的图片总数。 */
  imageTotal: number
  /** 真正加载成功的张数；小于 imageTotal 说明 PDF 里有缺图。 */
  imageLoaded: number
}

/**
 * 把当前网页视图导出为 PDF。返回落盘结果；用户在保存对话框里取消则返回 null。
 * `title` 只用于默认文件名，正文提取失败也照样能导出。
 *
 * 主进程会在打印前先滚动整篇把懒加载图催到位（微信的图不滚就不请求），
 * 所以这里能拿到 imageTotal / imageLoaded，界面据此提示缺图。
 */
export async function exportArticlePdf(webContentsId: number, title: string): Promise<ExportedPdf | null> {
  const result = (await articleBridge().exportPdf({ webContentsId, title })) as {
    canceled: boolean
    filePath?: string
    imageTotal?: number
    imageLoaded?: number
  }
  if (result.canceled) return null
  return {
    filePath: result.filePath as string,
    imageTotal: result.imageTotal as number,
    imageLoaded: result.imageLoaded as number,
  }
}
