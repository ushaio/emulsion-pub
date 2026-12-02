import type { PlatformMount } from './platform-mounts'
import { draftPlainBodyOf, draftWechatHtmlOf } from './publish-draft'

export type WechatFields = NonNullable<PlatformMount['wechatFields']>
export type WechatAction = 'edit' | 'draft' | 'publish'
export type WechatFieldErrors = Record<string, string>

export function plainWechatBody(text: string) {
  const body = document.createElement('div')
  for (const line of text.split(/\r?\n/)) {
    const p = document.createElement('p')
    p.textContent = line
    body.append(p)
  }
  return body.innerHTML
}

export function imageReplacement(urls: WechatFields['imageUrls'], src: string) {
  return urls && Object.hasOwn(urls, src) ? urls[src] : src
}

export function replaceWechatImages(html: string, urls: WechatFields['imageUrls']) {
  if (!urls || !Object.keys(urls).length) return html
  const template = document.createElement('template')
  template.innerHTML = html
  for (const image of template.content.querySelectorAll('img')) {
    const src = image.getAttribute('src') ?? ''
    const replacement = imageReplacement(urls, src)
    if (replacement === src) continue
    image.setAttribute('src', replacement)
    if (image.hasAttribute('data-src')) image.setAttribute('data-src', replacement)
    image.removeAttribute('srcset')
  }
  return template.innerHTML
}

function httpImage(url: string) {
  return /^https?:\/\//i.test(url) && URL.canParse(url)
}

export function prepareWechatPublication(record: Record<string, unknown>, mount: Pick<PlatformMount, 'wechatFields' | 'coverUrl'>, action: WechatAction) {
  const fields = mount.wechatFields ?? {}
  const title = (fields.title ?? String(record.title ?? '')).trim()
  const author = fields.author?.trim() ?? ''
  const digest = fields.digest?.trim() ?? ''
  const bodyText = fields.bodyText?.trim()
  const article = bodyText ? { editorType: 'tiptap', tiptapContent: plainWechatBody(bodyText) } : record
  const html = draftWechatHtmlOf(article, title)
  const template = document.createElement('template')
  template.innerHTML = html
  const sources = Array.from(template.content.querySelectorAll('img'), img => img.getAttribute('src') ?? '')
  const images = [...new Set(sources)].map(src => ({ src, position: sources.indexOf(src) + 1 }))
  const contentHtml = replaceWechatImages(html, fields.imageUrls)
  const coverUrl = mount.coverUrl?.trim() ? imageReplacement(fields.imageUrls, mount.coverUrl.trim()) : ''
  const groupSend = fields.groupSend === true
  const errors: WechatFieldErrors = {}
  if (!title || [...title].length > 32) errors.title = '请输入 1 至 32 字的标题'
  if ([...author].length > 16) errors.author = '作者最多 16 字'
  if ([...digest].length > 120) errors.digest = '摘要最多 120 字'
  if (!bodyText && !images.length && !draftPlainBodyOf(record).trim()) errors.bodyText = '请补充正文'
  else if (!html || [...contentHtml].length >= 20000 || new TextEncoder().encode(contentHtml).length >= 1048576) {
    errors.bodyText = '请精简正文，排版后的 HTML 须少于 2 万字符且小于 1 MB'
  }
  if (action === 'publish' && !coverUrl) errors.coverUrl = '发布前请选择封面或填写图片地址'
  else if (coverUrl && !httpImage(coverUrl)) errors.coverUrl = '请输入 HTTP(S) 图片地址'
  for (const { src, position } of images) {
    if (!httpImage(imageReplacement(fields.imageUrls, src))) errors[`image-${position}`] = '请填写可下载的 HTTP(S) 图片地址'
  }
  return { input: { title, author, digest, coverUrl, contentHtml, groupSend }, images, errors }
}
