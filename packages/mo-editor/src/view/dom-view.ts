import type { MoEditorCore } from '../core/editor-core.ts'
import { selectionRange } from '../core/state.ts'
import { clamp } from '../model/document.ts'
import type { MoMark, MoNode } from '../model/types.ts'
import { parseInline, parseMarkdown } from '../serialize/markdown.ts'

/**
 * 受控 DOM 视图。
 *
 * 文档模型是唯一事实来源：每次模型变化都整树重绘，再用位置映射把选区放回去。
 * 浏览器只负责输入事件与选区交互，DOM 里出现的任何文字都来自模型，因此
 * 不会出现 contenteditable 常见的 DOM / 数据分叉。文章体量下整树重绘足够快，
 * 后续可以在块级加脏检查。
 */

interface TextRecord {
  start: number
  end: number
}

interface InlineSegment {
  dom: Node
  start: number
  end: number
  atom: boolean
}

interface BlockRecord {
  path: number[]
  start: number
  end: number
  textblock: boolean
  el: HTMLElement
  segments: InlineSegment[]
}

export interface MoDomViewOptions {
  placeholder?: string
  readOnly?: boolean
  onPasteFiles?: (files: File[]) => void | Promise<void>
  onError?: (error: unknown) => void
  /** 把正文里的图片地址解析成可访问地址（与 Milkdown 的 resolveMediaUrl 同义）。 */
  resolveMediaUrl?: (src: string, photoId?: string) => string
  /** 待上传项的本地预览图（blob: / 缩略图），上传占位卡渲染预览用。 */
  resolveUploadPreview?: (uploadId: string) => string | undefined
  language?: 'zh' | 'en'
}

type DomPoint = { node: Node; offset: number }

/** Milkdown 字体 token → CSS font-family（与 packages/milkdown/src/text-style.ts 一致）。 */
const FONT_TOKEN_CSS: Record<string, string> = {
  sans: 'ui-sans-serif, system-ui, sans-serif',
  song: '"SimSun", "STSong", "Songti SC", "Noto Serif SC", serif',
  hei: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif',
  pingfang: '"PingFang SC", "PingFang TC", "Hiragino Sans GB", sans-serif',
  kai: '"KaiTi", "STKaiti", "Kaiti SC", serif',
  mono: 'ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace',
  optima: '"Optima", "Optima-Regular", "PingFang TC", "Helvetica Neue", sans-serif',
}

function markCssStyle(attrs: Record<string, unknown> | undefined): string {
  if (!attrs) return ''
  const parts: string[] = []
  if (attrs.fontFamily) {
    const family = String(attrs.fontFamily)
    parts.push(`font-family:${FONT_TOKEN_CSS[family] ?? family}`)
  }
  if (attrs.fontSize) parts.push(`font-size:${typeof attrs.fontSize === 'number' ? `${attrs.fontSize}px` : String(attrs.fontSize)}`)
  if (attrs.color) parts.push(`color:${String(attrs.color)}`)
  if (attrs.backgroundColor) parts.push(`background-color:${String(attrs.backgroundColor)}`)
  return parts.join(';')
}

function unescapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

function parseDirectiveAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const regex = /([A-Za-z_][\w-]*)="([^"]*)"/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(source))) attrs[match[1]] = unescapeHtmlAttr(match[2])
  return attrs
}

export class MoDomView {
  readonly canvas: HTMLElement
  private readonly core: MoEditorCore
  private readonly options: MoDomViewOptions
  private readonly container: HTMLElement

  private blockRecords: BlockRecord[] = []
  private blockByEl = new Map<Element, BlockRecord>()
  private textRecords = new Map<Text, TextRecord>()
  private atomRecords = new Map<Node, TextRecord>()
  private docEnd = 0

  private composing = false
  private domSelectionGuard = false
  private applyingSelection = false
  private readonly disposers: Array<() => void> = []
  private destroyed = false

  constructor(core: MoEditorCore, container: HTMLElement, options: MoDomViewOptions = {}) {
    this.core = core
    this.container = container
    this.options = options
    this.canvas = document.createElement('div')
    this.canvas.className = 'mo-editor-canvas milkdown-content'
    this.canvas.setAttribute('contenteditable', options.readOnly ? 'false' : 'true')
    this.canvas.setAttribute('role', 'textbox')
    this.canvas.setAttribute('aria-multiline', 'true')
    this.canvas.setAttribute('data-editor', 'mo-editor')
    this.canvas.spellcheck = false
    this.container.appendChild(this.canvas)
    this.core.attachRoot(this.canvas)

    this.bindEvents()
    this.disposers.push(
      this.core.subscribe(() => {
        if (!this.destroyed) this.render(true)
      }),
      this.core.subscribeSelection(() => {
        if (this.destroyed || this.domSelectionGuard || this.composing) return
        this.restoreSelection()
      }),
    )
    this.render(false)
  }

  // -------------------------------------------------------------------------
  // 渲染
  // -------------------------------------------------------------------------

  render(restoreSelection: boolean): void {
    this.applyingSelection = true
    const doc = this.core.doc
    const schema = this.core.schema
    const fragment = document.createDocumentFragment()
    this.blockRecords = []
    this.blockByEl.clear()
    this.textRecords.clear()
    this.atomRecords.clear()
    this.docEnd = 0

    const top = doc.content ?? []
    for (let index = 0; index < top.length; index++) {
      this.docEnd = this.buildBlock(top[index], [index], fragment, this.docEnd)
    }

    this.canvas.replaceChildren(fragment)
    const empty = this.isEmptyDoc(doc)
    this.canvas.classList.toggle('is-editor-empty', empty)
    if (this.options.placeholder !== undefined) this.canvas.dataset.placeholder = this.options.placeholder
    this.applyingSelection = false

    const focused = this.isFocused()
    if (restoreSelection && (focused || this.composing)) this.restoreSelection()
  }

  private isEmptyDoc(doc: MoNode): boolean {
    const blocks = doc.content ?? []
    if (blocks.length === 0) return true
    if (blocks.length > 1) return false
    const only = blocks[0]
    if (only.type !== 'paragraph') return false
    return (only.content ?? []).every((child) => child.type === 'text' && !(child.text ?? ''))
  }

  public buildBlock(node: MoNode, path: number[], parent: Node, start: number): number {
    const schema = this.core.schema
    const size = this.blockSize(node)
    const end = start + size
    const spec = schema.nodes[node.type]

    if (spec?.textblock) {
      const el = this.createElementForTextblock(node)
      const children = this.buildInline(node.content ?? [], el, start + 1)
      parent.appendChild(el)
      const record: BlockRecord = { path, start, end, textblock: true, el, segments: children }
      this.blockRecords.push(record)
      this.blockByEl.set(el, record)
      return end
    }

    if (!node.content) {
      // 块级原子节点（分割线等）
      const el = this.createAtomElement(node)
      parent.appendChild(el)
      this.atomRecords.set(el, { start, end })
      const record: BlockRecord = { path, start, end, textblock: false, el, segments: [] }
      this.blockRecords.push(record)
      this.blockByEl.set(el, record)
      return end
    }

    const el = this.createElementForContainer(node)
    parent.appendChild(el)
    let cursor = start + 1
    ;(node.content ?? []).forEach((child, index) => {
      const isText = child.type === 'text'
      if (isText) {
        // 容器的直接文本子节点（一般不会出现，兜底）
        const textDom = document.createTextNode(child.text ?? '')
        el.appendChild(textDom)
        this.textRecords.set(textDom, { start: cursor, end: cursor + (child.text ?? '').length })
        cursor += (child.text ?? '').length
        return
      }
      cursor = this.buildBlock(child, [...path, index], el, cursor)
    })
    return end
  }

  private blockSize(node: MoNode): number {
    if (node.type === 'text') return (node.text ?? '').length
    if (!node.content) return 1
    return 2 + (node.content ?? []).reduce((sum, child) => sum + this.blockSize(child), 0)
  }

  private createElementForTextblock(node: MoNode): HTMLElement {
    let el: HTMLElement
    switch (node.type) {
      case 'paragraph':
        el = document.createElement('p')
        break
      case 'heading': {
        const level = clamp(Number(node.attrs?.level ?? 1), 1, 6)
        el = document.createElement(`h${level}`)
        break
      }
      case 'codeBlock': {
        const pre = document.createElement('pre')
        const code = document.createElement('code')
        const language = node.attrs?.language
        if (language) code.dataset.language = String(language)
        pre.appendChild(code)
        el = pre
        break
      }
      default: {
        const tag = this.core.schema.nodes[node.type]?.tagName ?? 'div'
        el = document.createElement(tag)
        el.dataset.moType = node.type
      }
    }
    const align = node.attrs?.textAlign
    if (align && align !== 'left') (el as HTMLElement).style.textAlign = String(align)
    if (node.type === 'codeBlock') (el as HTMLElement).dataset.language = String(node.attrs?.language ?? '')
    return el
  }

  private createElementForContainer(node: MoNode): HTMLElement {
    switch (node.type) {
      case 'blockquote':
        return document.createElement('blockquote')
      case 'bulletList':
        return document.createElement('ul')
      case 'orderedList': {
        const ol = document.createElement('ol')
        const start = Number(node.attrs?.start ?? 1)
        if (start !== 1) ol.setAttribute('start', String(start))
        return ol
      }
      case 'listItem':
        return document.createElement('li')
      default: {
        const tag = this.core.schema.nodes[node.type]?.tagName ?? 'div'
        const el = document.createElement(tag)
        el.dataset.moType = node.type
        return el
      }
    }
  }

  private createAtomElement(node: MoNode): HTMLElement {
    switch (node.type) {
      case 'horizontalRule':
        return document.createElement('hr')
      case 'image': {
        const img = document.createElement('img')
        img.src = String(node.attrs?.src ?? '')
        img.alt = String(node.attrs?.alt ?? '')
        if (node.attrs?.title) img.title = String(node.attrs.title)
        if (node.attrs?.width) img.style.width = String(node.attrs.width)
        img.draggable = false
        return img
      }
      case 'hardBreak':
        return document.createElement('br')
      case 'directiveBlock':
        return this.createDirectiveElement(node)
      default: {
        const spec = this.core.schema.nodes[node.type]
        const el = document.createElement(spec?.tagName ?? 'span')
        el.dataset.moType = node.type
        el.contentEditable = 'false'
        return el
      }
    }
  }

  private createDirectiveElement(node: MoNode): HTMLElement {
    const raw = String(node.attrs?.raw ?? '')
    const head = raw.match(/^(:{2,3})([A-Za-z][\w-]*)(?:\{([^\n]*)\})?\s*$/)
    if (!head) {
      // GFM 表格：按表格渲染（只读），其余未建模原文原样保留
      if (raw.includes('|')) return this.createTableElement(raw)
      const el = document.createElement('div')
      el.className = 'mo-directive-block'
      el.dataset.moType = 'directiveBlock'
      el.contentEditable = 'false'
      const pre = document.createElement('pre')
      pre.className = 'mo-directive-raw'
      pre.textContent = raw
      el.appendChild(pre)
      return el
    }
    const name = head[2]
    const attrs = parseDirectiveAttrs(head[3] ?? '')
    if (head[1].length >= 3) return this.createContainerDirective(name, attrs, raw)
    if (name === 'media') return this.createMediaElement(attrs)
    const el = document.createElement('div')
    el.className = 'mo-directive-block'
    el.dataset.moType = 'directiveBlock'
    el.contentEditable = 'false'
    el.textContent = `指令块 · ${name}`
    return el
  }

  // -------------------------------------------------------------------------
  // 媒体卡 / 样式容器 / 表格（与 Milkdown 正文渲染保持同一套 DOM 结构与类名）
  // -------------------------------------------------------------------------

  private resolveUrl(src: string, photoId?: string): string {
    if (!src) return ''
    return this.options.resolveMediaUrl?.(src, photoId) ?? src
  }

  private createMediaElement(attrs: Record<string, string>): HTMLElement {
    const zh = this.options.language !== 'en'
    const kind = ['image', 'gallery', 'video', 'audio', 'link', 'file', 'upload'].includes(attrs.kind ?? '')
      ? attrs.kind
      : 'image'
    const figure = document.createElement('figure')
    figure.className = `milkdown-media milkdown-media-${kind}`
    figure.dataset.mediaKind = kind
    figure.dataset.moType = 'directiveBlock'
    figure.contentEditable = 'false'

    const appendCaption = () => {
      if (!attrs.caption) return
      const caption = document.createElement('figcaption')
      caption.textContent = attrs.caption
      figure.appendChild(caption)
    }

    if (kind === 'upload') {
      const preview = attrs.uploadId ? this.options.resolveUploadPreview?.(attrs.uploadId) : undefined
      const failed = attrs.status === 'failed'
      const statusText = failed ? (zh ? '上传失败' : 'Upload failed') : attrs.status === 'pending' ? (zh ? '等待上传' : 'Pending') : (zh ? '上传中' : 'Uploading')
      if (preview || attrs.src) {
        const photo = document.createElement('div')
        photo.className = 'milkdown-media-photo milkdown-media-photo-upload'
        const img = document.createElement('img')
        img.src = this.resolveUrl(preview ?? attrs.src ?? '', attrs.photoId)
        img.alt = attrs.title ?? ''
        img.draggable = false
        photo.appendChild(img)
        if (!failed) {
          const tag = document.createElement('span')
          tag.className = 'milkdown-media-upload-tag'
          tag.textContent = statusText
          photo.appendChild(tag)
        }
        figure.appendChild(photo)
      } else {
        figure.classList.add('milkdown-media-placeholder')
        const placeholder = document.createElement('div')
        placeholder.className = 'milkdown-media-upload'
        placeholder.setAttribute('role', 'status')
        const label = document.createElement('strong')
        label.textContent = failed ? (zh ? `图片上传失败：${attrs.title ?? ''}` : `Upload failed: ${attrs.title ?? ''}`) : (zh ? `图片上传中：${attrs.title ?? ''}` : `Uploading: ${attrs.title ?? ''}`)
        const hint = document.createElement('small')
        hint.textContent = attrs.title ?? statusText
        placeholder.append(label, hint)
        figure.appendChild(placeholder)
      }
      appendCaption()
      return figure
    }

    if (kind === 'gallery') {
      let images: Array<Record<string, unknown>> = []
      try {
        const parsed = JSON.parse(attrs.images ?? '[]')
        if (Array.isArray(parsed)) images = parsed as Array<Record<string, unknown>>
      } catch {
        images = []
      }
      const grid = document.createElement('div')
      grid.className = 'milkdown-media-grid'
      const count = Math.max(1, images.length)
      const layout = attrs.layout ?? 'grid'
      const columns = layout === 'stack' ? 1 : layout === 'grid' ? (count <= 1 ? 1 : count === 2 ? 2 : count === 3 ? 3 : 2) : 2
      const rows = layout === 'hero-top' ? 1 + Math.ceil((count - 1) / 2)
        : layout === 'hero-left' ? Math.max(1, count - 1)
          : Math.ceil(count / columns)
      grid.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`
      grid.style.gridTemplateRows = `repeat(${Math.max(1, rows)}, minmax(0, 1fr))`
      grid.style.aspectRatio = `${columns * 4} / ${Math.max(1, rows) * 3}`
      if (images.length === 0) {
        const empty = document.createElement('span')
        empty.className = 'milkdown-media-empty'
        empty.textContent = zh ? '图集暂无图片' : 'Empty gallery'
        grid.appendChild(empty)
      }
      images.forEach((entry, index) => {
        const photo = document.createElement('div')
        photo.className = 'milkdown-media-photo'
        if (count === 1) photo.style.gridColumn = '1 / -1'
        else if (index === 0 && layout === 'hero-top') photo.style.gridColumn = '1 / -1'
        else if (index === 0 && layout === 'hero-left') photo.style.gridRow = `1 / span ${Math.max(1, count - 1)}`
        const srcRaw = typeof entry.src === 'string' ? entry.src : ''
        const preview = !srcRaw && typeof entry.uploadId === 'string' ? this.options.resolveUploadPreview?.(entry.uploadId) : undefined
        const src = this.resolveUrl(srcRaw || preview || '', typeof entry.photoId === 'string' ? entry.photoId : undefined)
        if (src) {
          const img = document.createElement('img')
          img.src = src
          img.alt = typeof entry.alt === 'string' ? entry.alt : ''
          img.loading = 'lazy'
          img.draggable = false
          photo.appendChild(img)
        } else {
          const empty = document.createElement('span')
          empty.className = 'milkdown-media-empty'
          empty.textContent = zh ? '图片暂不可用' : 'Image unavailable'
          photo.appendChild(empty)
        }
        grid.appendChild(photo)
      })
      figure.appendChild(grid)
      appendCaption()
      return figure
    }

    if (kind === 'link') {
      const href = attrs.src ?? attrs.href ?? attrs.url ?? ''
      const link = document.createElement('div')
      link.className = 'milkdown-media-link'
      const anchor = document.createElement('a')
      anchor.className = 'milkdown-media-link-anchor'
      if (href) anchor.href = this.resolveUrl(href)
      anchor.target = '_blank'
      anchor.rel = 'noopener noreferrer'
      const body = document.createElement('span')
      body.className = 'milkdown-media-link-body'
      const site = document.createElement('span')
      site.className = 'milkdown-media-link-site'
      if (attrs.icon || attrs.favicon) {
        const favicon = document.createElement('img')
        favicon.className = 'milkdown-media-link-favicon'
        favicon.src = attrs.icon || attrs.favicon
        favicon.alt = ''
        site.appendChild(favicon)
      }
      const host = document.createElement('span')
      host.className = 'milkdown-media-link-host'
      host.textContent = attrs.siteName || safeHostname(href)
      site.appendChild(host)
      const title = document.createElement('strong')
      title.className = 'milkdown-media-link-title'
      title.textContent = attrs.title || href || (zh ? '链接不可用' : 'Link unavailable')
      const desc = document.createElement('span')
      desc.className = 'milkdown-media-link-desc'
      desc.textContent = attrs.description ?? ''
      const url = document.createElement('span')
      url.className = 'milkdown-media-link-url'
      url.textContent = href
      body.append(site, title)
      if (attrs.description) body.appendChild(desc)
      body.appendChild(url)
      anchor.appendChild(body)
      const coverSrc = attrs.image || attrs.cover
      if (coverSrc) {
        const cover = document.createElement('span')
        cover.className = 'milkdown-media-link-cover'
        const img = document.createElement('img')
        img.src = coverSrc
        img.alt = ''
        img.loading = 'lazy'
        cover.appendChild(img)
        anchor.appendChild(cover)
      }
      const arrow = document.createElement('span')
      arrow.className = 'milkdown-media-link-arrow'
      arrow.textContent = '↗'
      anchor.appendChild(arrow)
      link.appendChild(anchor)
      figure.appendChild(link)
      appendCaption()
      return figure
    }

    if (kind === 'file') {
      const href = attrs.src ?? ''
      const resource = document.createElement('div')
      resource.className = 'milkdown-media-resource'
      const anchor = document.createElement('a')
      anchor.className = 'milkdown-media-resource-link'
      if (href) anchor.href = this.resolveUrl(href)
      anchor.target = '_blank'
      anchor.rel = 'noopener noreferrer'
      if (attrs.thumbnail) {
        const thumb = document.createElement('img')
        thumb.className = 'milkdown-media-thumbnail'
        thumb.src = attrs.thumbnail
        thumb.alt = ''
        anchor.appendChild(thumb)
      } else {
        const icon = document.createElement('span')
        icon.className = 'milkdown-media-icon'
        icon.textContent = '📄'
        anchor.appendChild(icon)
      }
      const info = document.createElement('span')
      info.className = 'milkdown-media-info'
      const strong = document.createElement('strong')
      strong.textContent = attrs.title || href || (zh ? '文件' : 'File')
      const small = document.createElement('small')
      small.textContent = href
      info.append(strong, small)
      const arrow = document.createElement('span')
      arrow.className = 'milkdown-media-resource-arrow'
      arrow.textContent = '↗'
      anchor.append(info, arrow)
      resource.appendChild(anchor)
      figure.appendChild(resource)
      appendCaption()
      return figure
    }

    if (kind === 'video' || kind === 'audio') {
      const src = this.resolveUrl(attrs.src ?? '')
      let embedSrc = ''
      if (attrs.embed) {
        try {
          const embed = JSON.parse(attrs.embed) as { src?: string }
          embedSrc = embed.src ?? ''
        } catch { /* ignore */ }
      }
      if (embedSrc) {
        const iframe = document.createElement('iframe')
        iframe.className = 'milkdown-media-frame'
        iframe.src = embedSrc
        iframe.title = attrs.title ?? ''
        iframe.setAttribute('loading', 'lazy')
        iframe.setAttribute('allowfullscreen', 'true')
        figure.appendChild(iframe)
      } else if (src && kind === 'audio') {
        const player = document.createElement('div')
        player.className = 'milkdown-media-audio-player'
        const audio = document.createElement('audio')
        audio.src = src
        audio.controls = true
        audio.preload = 'metadata'
        player.appendChild(audio)
        figure.appendChild(player)
      } else if (src) {
        const video = document.createElement('video')
        video.className = 'milkdown-media-video-player'
        video.src = src
        video.controls = true
        video.playsInline = true
        video.preload = 'metadata'
        figure.appendChild(video)
      } else {
        const empty = document.createElement('div')
        empty.className = 'milkdown-media-empty'
        empty.textContent = zh ? '暂时无法播放此媒体' : 'This media cannot be played here'
        figure.appendChild(empty)
      }
      appendCaption()
      return figure
    }

    // image（默认）
    const src = this.resolveUrl(attrs.src ?? '', attrs.photoId)
    if (attrs.width) {
      const px = Number.parseInt(attrs.width, 10)
      if (Number.isFinite(px) && px > 0) {
        figure.style.width = `${px}px`
        figure.dataset.mediaWidth = String(px)
      }
    }
    if (attrs.align) figure.dataset.mediaAlign = attrs.align
    if (src) {
      const photo = document.createElement('div')
      photo.className = 'milkdown-media-photo'
      const img = document.createElement('img')
      img.src = src
      img.alt = attrs.alt ?? attrs.title ?? ''
      img.loading = 'lazy'
      img.draggable = false
      photo.appendChild(img)
      figure.appendChild(photo)
    } else {
      const empty = document.createElement('div')
      empty.className = 'milkdown-media-empty'
      empty.textContent = zh ? '图片暂不可用' : 'Image unavailable'
      figure.appendChild(empty)
    }
    appendCaption()
    return figure
  }

  private createContainerDirective(name: string, attrs: Record<string, string>, raw: string): HTMLElement {
    const lines = raw.split('\n')
    const inner = lines.slice(1, lines[lines.length - 1]?.trim() === ':::' ? -1 : undefined).join('\n')
    const wrapper = document.createElement('div')
    wrapper.className = `mo-style-container milkdown-block-style mo-style-${name}`
    wrapper.dataset.moType = 'directiveBlock'
    wrapper.contentEditable = 'false'
    const styleParts: string[] = []
    if (attrs.font && FONT_TOKEN_CSS[attrs.font]) styleParts.push(`font-family:${FONT_TOKEN_CSS[attrs.font]}`)
    if (attrs.size) styleParts.push(`font-size:${/^\d+$/.test(attrs.size) ? `${attrs.size}px` : attrs.size}`)
    if (attrs.color) styleParts.push(`color:${attrs.color}`)
    if (attrs.background) styleParts.push(`background-color:${attrs.background}`)
    if (attrs.align && ['left', 'center', 'right', 'justify'].includes(attrs.align)) {
      styleParts.push(`text-align:${attrs.align}`)
      wrapper.dataset.milkdownAlign = attrs.align
    }
    if (styleParts.length > 0) wrapper.setAttribute('style', styleParts.join(';'))
    if (attrs.underline === 'true') wrapper.style.textDecoration = 'underline'
    if (inner.trim()) {
      const parsed = parseMarkdown(inner, this.core.schema)
      for (const block of parsed.content ?? []) wrapper.appendChild(this.renderStaticBlock(block))
    } else {
      const pre = document.createElement('pre')
      pre.className = 'mo-directive-raw'
      pre.textContent = raw
      wrapper.appendChild(pre)
    }
    return wrapper
  }

  private createTableElement(raw: string): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'mo-directive-block mo-table-block'
    wrap.dataset.moType = 'directiveBlock'
    wrap.contentEditable = 'false'
    const lines = raw.split('\n').filter((line) => line.trim())
    const splitCells = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
    if (lines.length < 2) {
      const pre = document.createElement('pre')
      pre.className = 'mo-directive-raw'
      pre.textContent = raw
      wrap.appendChild(pre)
      return wrap
    }
    const table = document.createElement('table')
    const thead = document.createElement('thead')
    const headRow = document.createElement('tr')
    for (const cell of splitCells(lines[0])) {
      const th = document.createElement('th')
      th.appendChild(this.renderStaticInline(parseInline(cell, this.core.schema)))
      headRow.appendChild(th)
    }
    thead.appendChild(headRow)
    const tbody = document.createElement('tbody')
    for (let i = 2; i < lines.length; i++) {
      const tr = document.createElement('tr')
      for (const cell of splitCells(lines[i])) {
        const td = document.createElement('td')
        td.appendChild(this.renderStaticInline(parseInline(cell, this.core.schema)))
        tr.appendChild(td)
      }
      tbody.appendChild(tr)
    }
    table.append(thead, tbody)
    wrap.appendChild(table)
    return wrap
  }

  private renderStaticInline(nodes: MoNode[]): DocumentFragment {
    const fragment = document.createDocumentFragment()
    for (const node of nodes) {
      if (node.type === 'text') {
        const textDom = document.createTextNode(node.text ?? '')
        fragment.appendChild(this.wrapMarks(textDom, node.marks))
      } else if (node.type === 'hardBreak') {
        fragment.appendChild(document.createElement('br'))
      } else if (node.type === 'image') {
        const img = document.createElement('img')
        img.src = this.resolveUrl(String(node.attrs?.src ?? ''))
        img.alt = String(node.attrs?.alt ?? '')
        fragment.appendChild(img)
      }
    }
    return fragment
  }

  private renderStaticBlock(node: MoNode): HTMLElement {
    switch (node.type) {
      case 'paragraph': {
        const p = document.createElement('p')
        p.appendChild(this.renderStaticInline(node.content ?? []))
        return p
      }
      case 'heading': {
        const level = clamp(Number(node.attrs?.level ?? 1), 1, 6)
        const heading = document.createElement(`h${level}`)
        heading.appendChild(this.renderStaticInline(node.content ?? []))
        return heading
      }
      case 'blockquote': {
        const quote = document.createElement('blockquote')
        for (const child of node.content ?? []) quote.appendChild(this.renderStaticBlock(child))
        return quote
      }
      case 'bulletList':
      case 'orderedList': {
        const list = document.createElement(node.type === 'orderedList' ? 'ol' : 'ul')
        for (const item of node.content ?? []) {
          const li = document.createElement('li')
          for (const child of item.content ?? []) li.appendChild(this.renderStaticBlock(child))
          list.appendChild(li)
        }
        return list
      }
      case 'codeBlock': {
        const pre = document.createElement('pre')
        const code = document.createElement('code')
        code.textContent = (node.content ?? []).map((child) => child.text ?? '').join('')
        pre.appendChild(code)
        return pre
      }
      case 'horizontalRule':
        return document.createElement('hr')
      case 'directiveBlock':
        return this.createDirectiveElement(node)
      default: {
        const div = document.createElement('div')
        div.appendChild(this.renderStaticInline(node.content ?? []))
        return div
      }
    }
  }

  private wrapMarks(textDom: Text, marks: MoMark[] | undefined): Node {
    let current: Node = textDom
    for (const mark of marks ?? []) {
      let wrapper: HTMLElement | null = null
      switch (mark.type) {
        case 'bold':
          wrapper = document.createElement('strong')
          break
        case 'italic':
          wrapper = document.createElement('em')
          break
        case 'underline':
          wrapper = document.createElement('u')
          break
        case 'strike':
          wrapper = document.createElement('s')
          break
        case 'code':
          wrapper = document.createElement('code')
          break
        case 'link': {
          const anchor = document.createElement('a')
          anchor.href = String(mark.attrs?.href ?? '')
          if (mark.attrs?.title) anchor.title = String(mark.attrs.title)
          anchor.dataset.moLink = 'true'
          wrapper = anchor
          break
        }
        case 'textStyle': {
          const style = markCssStyle(mark.attrs)
          if (style) {
            const span = document.createElement('span')
            span.setAttribute('style', style)
            wrapper = span
          }
          break
        }
        default: {
          const span = document.createElement('span')
          span.dataset.moMark = mark.type
          wrapper = span
        }
      }
      if (!wrapper) continue
      wrapper.appendChild(current)
      current = wrapper
    }
    return current
  }

  private buildInline(nodes: MoNode[], el: HTMLElement, innerStart: number): InlineSegment[] {
    const segments: InlineSegment[] = []
    let cursor = innerStart
    if (el.tagName === 'PRE') {
      // 代码块：内容全部放进 <code> 里的单个文本节点
      const code = el.firstElementChild as HTMLElement
      const text = nodes.map((node) => node.text ?? '').join('')
      const textDom = document.createTextNode(text)
      code.appendChild(textDom)
      this.textRecords.set(textDom, { start: cursor, end: cursor + text.length })
      segments.push({ dom: code, start: cursor, end: cursor + text.length, atom: false })
      return segments
    }
    for (const child of nodes) {
      if (child.type === 'text') {
        const text = child.text ?? ''
        const textDom = document.createTextNode(text)
        const wrapped = this.wrapMarks(textDom, child.marks)
        el.appendChild(wrapped)
        this.textRecords.set(textDom, { start: cursor, end: cursor + text.length })
        segments.push({ dom: wrapped, start: cursor, end: cursor + text.length, atom: false })
        cursor += text.length
        continue
      }
      const atomEl = this.createAtomElement(child)
      el.appendChild(atomEl)
      this.atomRecords.set(atomEl, { start: cursor, end: cursor + 1 })
      segments.push({ dom: atomEl, start: cursor, end: cursor + 1, atom: true })
      cursor += 1
    }
    return segments
  }

  // -------------------------------------------------------------------------
  // 位置映射
  // -------------------------------------------------------------------------

  private recordForDomNode(node: Node): TextRecord | null {
    if (node.nodeType === Node.TEXT_NODE) return this.textRecords.get(node as Text) ?? null
    return this.atomRecords.get(node) ?? null
  }

  private descendantRecord(node: Node, edge: 'first' | 'last'): TextRecord | null {
    const direct = this.recordForDomNode(node)
    if (direct) return direct
    const children = node.childNodes
    if (edge === 'first') {
      for (let i = 0; i < children.length; i++) {
        const found = this.descendantRecord(children[i], 'first')
        if (found) return found
      }
      return null
    }
    for (let i = children.length - 1; i >= 0; i--) {
      const found = this.descendantRecord(children[i], 'last')
      if (found) return found
    }
    return null
  }

  private blockOfElement(el: Element | null): { block: BlockRecord; root: Element } | null {
    let current: Element | null = el
    while (current) {
      const block = this.blockByEl.get(current)
      if (block) return { block, root: current }
      if (current === this.canvas) return null
      current = current.parentElement
    }
    return null
  }

  private startPosOfDomNode(node: Node): number | null {
    const record = this.recordForDomNode(node)
    if (record) return record.start
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : null
    if (el) {
      const block = this.blockByEl.get(el)
      if (block) return block.textblock ? block.start + 1 : block.start
    }
    const found = this.descendantRecord(node, 'first')
    if (found) return found.start
    return null
  }

  private endPosOfDomNode(node: Node): number | null {
    const record = this.recordForDomNode(node)
    if (record) return record.end
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : null
    if (el) {
      const block = this.blockByEl.get(el)
      if (block) return block.textblock ? block.end - 1 : block.end
    }
    const found = this.descendantRecord(node, 'last')
    if (found) return found.end
    return null
  }

  /** DOM 选区端点 → 文档位置。 */
  posAtDomPoint(node: Node, offset: number): number | null {
    if (node.nodeType === Node.TEXT_NODE) {
      const record = this.textRecords.get(node as Text)
      if (!record) return null
      return record.start + clamp(offset, 0, record.end - record.start)
    }
    if (node === this.canvas) {
      const children = node.childNodes
      if (offset < children.length) {
        const pos = this.startPosOfDomNode(children[offset])
        if (pos !== null) return pos
      }
      return this.docEnd
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element
      if (this.atomRecords.has(el)) return this.atomRecords.get(el)!.start
      const children = node.childNodes
      if (offset < children.length) {
        const pos = this.startPosOfDomNode(children[offset])
        if (pos !== null) return pos
      }
      const end = this.endPosOfDomNode(node)
      if (end !== null) return end
      const block = this.blockOfElement(el)
      if (block) return block.block.start + 1
    }
    return null
  }

  private posInTextRecord(textDom: Text, pos: number): DomPoint {
    const record = this.textRecords.get(textDom)!
    return { node: textDom, offset: clamp(pos - record.start, 0, record.end - record.start) }
  }

  private domPointForSegment(block: BlockRecord, segment: InlineSegment, pos: number): DomPoint {
    if (segment.atom) {
      const index = Array.prototype.indexOf.call(block.el.childNodes, segment.dom)
      if (pos <= segment.start) return { node: block.el, offset: index }
      return { node: block.el, offset: index + 1 }
    }
    // 在包装元素（strong / a / span…）里找到包含 pos 的文本节点
    const textNodes: Text[] = []
    const collect = (n: Node) => {
      if (n.nodeType === Node.TEXT_NODE) textNodes.push(n as Text)
      else n.childNodes.forEach(collect)
    }
    collect(segment.dom)
    let last: Text | null = null
    for (const textDom of textNodes) {
      const record = this.textRecords.get(textDom)
      if (!record) continue
      last = textDom
      if (pos >= record.start && pos < record.end) return this.posInTextRecord(textDom, pos)
      if (pos === segment.end && record.end === segment.end) return this.posInTextRecord(textDom, pos)
    }
    if (last) return this.posInTextRecord(last, pos)
    return { node: block.el, offset: Array.prototype.indexOf.call(block.el.childNodes, segment.dom) + 1 }
  }

  /** 文档位置 → DOM 选区端点。 */
  posToDomPoint(pos: number): DomPoint | null {
    if (this.blockRecords.length === 0) return { node: this.canvas, offset: 0 }

    // 1. 落在某个文本块内部
    for (const block of this.blockRecords) {
      if (!block.textblock) continue
      if (pos < block.start + 1 || pos > block.end - 1) continue
      if (block.segments.length === 0) return { node: block.el, offset: 0 }
      for (const segment of block.segments) {
        if (pos >= segment.start && pos <= segment.end) return this.domPointForSegment(block, segment, pos)
      }
      // 超出最后一段（例如末尾）
      const last = block.segments[block.segments.length - 1]
      return this.domPointForSegment(block, last, segmentEnd(last))
    }

    // 2. 块级原子节点
    for (const block of this.blockRecords) {
      if (block.textblock) continue
      if (pos <= block.start) {
        const parent = block.el.parentElement
        if (!parent) return { node: this.canvas, offset: 0 }
        return { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, block.el) }
      }
      if (pos < block.end) {
        const parent = block.el.parentElement
        if (!parent) return { node: this.canvas, offset: 0 }
        return { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, block.el) + 1 }
      }
    }

    // 3. 块边界：放在对应块元素的前面 / 后面
    let before: BlockRecord | null = null
    let after: BlockRecord | null = null
    for (const block of this.blockRecords) {
      if (block.end <= pos && block.start <= pos) before = block
      if (block.start >= pos && !after) after = block
    }
    const target = before && before.end === pos ? before : after
    if (target) {
      const parent = target.el.parentElement
      if (!parent) return { node: this.canvas, offset: 0 }
      const index = Array.prototype.indexOf.call(parent.childNodes, target.el)
      return { node: parent, offset: target === before ? index + 1 : index }
    }
    return { node: this.canvas, offset: this.canvas.childNodes.length }
  }

  readSelectionFromDom(): { anchor: number; head: number } | null {
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0) return null
    const anchorNode = selection.anchorNode
    const focusNode = selection.focusNode
    if (!anchorNode || !focusNode) return null
    if (!this.canvas.contains(anchorNode) || !this.canvas.contains(focusNode)) return null
    const anchor = this.posAtDomPoint(anchorNode, selection.anchorOffset)
    const head = this.posAtDomPoint(focusNode, selection.focusOffset)
    if (anchor === null || head === null) return null
    return { anchor, head }
  }

  restoreSelection(): void {
    const selection = window.getSelection()
    if (!selection) return
    const { anchor, head } = this.core.selection
    const anchorPoint = this.posToDomPoint(anchor)
    const headPoint = this.posToDomPoint(head)
    if (!anchorPoint || !headPoint) return
    this.applyingSelection = true
    try {
      if (typeof selection.setBaseAndExtent === 'function') {
        selection.setBaseAndExtent(anchorPoint.node, anchorPoint.offset, headPoint.node, headPoint.offset)
      } else {
        const range = document.createRange()
        range.setStart(anchorPoint.node, anchorPoint.offset)
        range.setEnd(headPoint.node, headPoint.offset)
        selection.removeAllRanges()
        selection.addRange(range)
      }
    } catch {
      // 无效位置（例如刚删除节点）：忽略，下一次渲染会修正
    }
    window.setTimeout(() => {
      this.applyingSelection = false
    }, 0)
  }

  // -------------------------------------------------------------------------
  // DOM 事件
  // -------------------------------------------------------------------------

  private isFocused(): boolean {
    return document.activeElement === this.canvas || this.canvas.contains(document.activeElement)
  }

  private bindEvents() {
    const on = <K extends keyof HTMLElementEventMap>(
      target: EventTarget,
      type: K,
      handler: (event: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      target.addEventListener(type, handler as EventListener, options)
      this.disposers.push(() => target.removeEventListener(type, handler as EventListener, options))
    }
    on(this.canvas, 'beforeinput', (event) => this.handleBeforeInput(event))
    on(this.canvas, 'keydown', (event) => this.handleKeyDown(event))
    on(this.canvas, 'paste', (event) => this.handlePaste(event))
    on(this.canvas, 'compositionstart', () => {
      this.composing = true
    })
    on(this.canvas, 'compositionend', (event) => {
      this.composing = false
      const data = (event as CompositionEvent).data ?? ''
      if (data) this.core.insertText(data)
      else this.render(true)
    })
    on(this.canvas, 'click', (event) => {
      const target = event.target as HTMLElement | null
      if (target?.closest?.('a[data-mo-link]')) event.preventDefault()
    })
    on(document, 'selectionchange', () => this.handleSelectionChange())
  }

  private handleSelectionChange() {
    if (this.destroyed || this.applyingSelection || this.composing) return
    if (!this.isFocused()) return
    const selection = this.readSelectionFromDom()
    if (!selection) return
    const current = this.core.selection
    if (selection.anchor === current.anchor && selection.head === current.head) return
    this.domSelectionGuard = true
    try {
      this.core.syncSelectionFromDom(selection.anchor, selection.head)
    } finally {
      this.domSelectionGuard = false
    }
  }

  private handleBeforeInput(event: Event) {
    const input = event as InputEvent
    if (this.composing || input.isComposing) return
    if (this.options.readOnly) {
      input.preventDefault()
      return
    }
    const core = this.core
    const type = input.inputType
    switch (type) {
      case 'insertText':
      case 'insertReplacementText':
      case 'insertFromYank': {
        const data = input.data ?? input.dataTransfer?.getData('text/plain') ?? ''
        input.preventDefault()
        if (data) core.insertText(data)
        return
      }
      case 'insertParagraph': {
        input.preventDefault()
        core.splitBlock()
        return
      }
      case 'insertLineBreak': {
        input.preventDefault()
        core.insertHardBreak()
        return
      }
      case 'deleteContentBackward':
      case 'deleteSoftLineBackward':
      case 'deleteWordBackward': {
        input.preventDefault()
        if (!selectionRange(core.state).empty) core.deleteSelection()
        else core.joinBackward()
        return
      }
      case 'deleteContentForward':
      case 'deleteWordForward': {
        input.preventDefault()
        if (!selectionRange(core.state).empty) core.deleteSelection()
        else core.joinForward()
        return
      }
      case 'historyUndo': {
        input.preventDefault()
        core.undo()
        return
      }
      case 'historyRedo': {
        input.preventDefault()
        core.redo()
        return
      }
      default:
        input.preventDefault()
    }
  }

  private handleKeyDown(event: KeyboardEvent) {
    if (this.core.handlePluginKeyDown(event)) {
      event.preventDefault()
      return
    }
    if (this.composing || event.isComposing || event.keyCode === 229) return
    const mod = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    if (mod && !event.altKey) {
      if (key === 'b') {
        event.preventDefault()
        this.core.toggleMark('bold')
        return
      }
      if (key === 'i') {
        event.preventDefault()
        this.core.toggleMark('italic')
        return
      }
      if (key === 'u') {
        event.preventDefault()
        this.core.toggleMark('underline')
        return
      }
      if (key === 'e') {
        event.preventDefault()
        this.core.toggleMark('code')
        return
      }
      if (key === 'x' && event.shiftKey) {
        event.preventDefault()
        this.core.toggleMark('strike')
        return
      }
      if (key === 'z') {
        event.preventDefault()
        if (event.shiftKey) this.core.redo()
        else this.core.undo()
        return
      }
      if (key === 'y') {
        event.preventDefault()
        this.core.redo()
        return
      }
      if (key === 'a') {
        event.preventDefault()
        this.core.selectAll()
        return
      }
      return
    }
    if (this.options.readOnly) return
    switch (event.key) {
      case 'Enter': {
        event.preventDefault()
        if (event.shiftKey) this.core.insertHardBreak()
        else this.core.splitBlock()
        return
      }
      case 'Backspace': {
        event.preventDefault()
        if (!selectionRange(this.core.state).empty) this.core.deleteSelection()
        else this.core.joinBackward()
        return
      }
      case 'Delete': {
        event.preventDefault()
        if (!selectionRange(this.core.state).empty) this.core.deleteSelection()
        else this.core.joinForward()
        return
      }
      default:
        return
    }
  }

  private handlePaste(event: ClipboardEvent) {
    if (this.options.readOnly) {
      event.preventDefault()
      return
    }
    const data = event.clipboardData
    if (!data) return
    const files = Array.from(data.files ?? []).filter((file) => file.type.startsWith('image/'))
    if (files.length > 0 && this.options.onPasteFiles) {
      event.preventDefault()
      void Promise.resolve(this.options.onPasteFiles(files)).catch((error) => this.options.onError?.(error))
      return
    }
    const text = data.getData('text/plain') ?? ''
    event.preventDefault()
    if (!text) return
    const looksMarkdown =
      /(^|\n)\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s?|```)/.test(text) ||
      /\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\n]+\)|`[^`\n]+`/.test(text)
    if (looksMarkdown) this.core.insertMarkdown(text)
    else this.core.insertText(text)
  }

  // -------------------------------------------------------------------------
  // 对外控制
  // -------------------------------------------------------------------------

  focus(): void {
    this.canvas.focus()
    this.restoreSelection()
  }

  /**
   * 按屏幕坐标定位光标（素材面板拖入正文时用）。
   * `snap: 'block'` 把落点吸附到最近的块边界，方便整块插入。
   */
  setSelectionAtPoint(point: { left: number; top: number }, options?: { snap?: 'block' }): boolean {
    const doc = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    }
    let targetNode: Node | null = null
    let targetOffset = 0
    const range = doc.caretRangeFromPoint?.(point.left, point.top)
    if (range) {
      targetNode = range.startContainer
      targetOffset = range.startOffset
    } else {
      const position = doc.caretPositionFromPoint?.(point.left, point.top)
      if (position) {
        targetNode = position.offsetNode
        targetOffset = position.offset
      }
    }
    if (!targetNode || !this.canvas.contains(targetNode)) return false
    let pos = this.posAtDomPoint(targetNode, targetOffset)
    if (pos === null) return false
    if (options?.snap === 'block') {
      const block = this.blockRecords.find((entry) => entry.textblock && pos! >= entry.start + 1 && pos! <= entry.end - 1)
      if (block) {
        const distanceToStart = pos - (block.start + 1)
        const distanceToEnd = block.end - 1 - pos
        pos = distanceToStart <= distanceToEnd ? block.start : block.end
      }
    }
    this.core.setSelection(pos)
    this.restoreSelection()
    return true
  }

  isFocusedCanvas(): boolean {
    return this.isFocused()
  }

  setPlaceholder(placeholder: string | undefined): void {
    this.options.placeholder = placeholder
    if (placeholder === undefined) delete this.canvas.dataset.placeholder
    else this.canvas.dataset.placeholder = placeholder
  }

  setReadOnly(readOnly: boolean): void {
    this.options.readOnly = readOnly
    this.canvas.setAttribute('contenteditable', readOnly ? 'false' : 'true')
  }

  getCanvas(): HTMLElement {
    return this.canvas
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    for (const dispose of this.disposers.splice(0)) dispose()
    this.core.attachRoot(null)
    this.canvas.remove()
    void this.container
  }
}

function segmentEnd(segment: InlineSegment): number {
  return segment.end
}

function safeHostname(href: string): string {
  if (!href) return ''
  try {
    return new URL(href, 'https://localhost').hostname
  } catch {
    return href
  }
}