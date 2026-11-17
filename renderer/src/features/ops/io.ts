/**
 * 简报的出口：复制到剪贴板、存成 .md 文件。
 *
 * 为什么不用 `navigator.clipboard` 一把梭：桌面端跑在 WebView2 里，
 * 焦点不在文档上时会以 `NotAllowedError` 拒绝；用户点「复制」却没反应比
 * 报错更让人怀疑。这里保留 `execCommand` 兜底，两条路都失败才抛错。
 */

/** 返回是否复制成功；调用方据此决定提示文案。 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 落到下面的兜底。
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    // 放在视口外而不是 display:none：隐藏元素无法被选中，execCommand 会返回 false。
    area.style.position = 'fixed'
    area.style.top = '-9999px'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

/**
 * 存成文本文件。文件名由调用方给（含 .md 后缀）。
 *
 * WebView2 对 `a[download]` 的支持依赖下载策略，失败时不抛异常而是静默不落盘，
 * 所以这里只负责触发，成没成由用户在自己的下载目录里看——界面上给的是
 * 「已保存/已复制」两种动作并存，不依赖单一路径。
 */
export function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  // 立刻 revoke 会让部分浏览器的下载线程拿不到数据，延后一拍。
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** 把简报标题里的非法字符换成连字符，得到一个能落盘的文件名。 */
export function safeFilename(title: string, fallback = '选题简报'): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
  return `${cleaned || fallback}.md`
}
