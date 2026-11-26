const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

function webPage(page) {
  const url = new URL(page.url)
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('仅支持收藏和恢复 HTTP(S) 网页')
  if (!page.accountKey || !page.key || page.key.split('/')[0] !== page.accountKey) throw new Error('网页账号信息无效')
  return { key: page.key, accountKey: page.accountKey, parentKey: page.key === page.accountKey ? '' : page.accountKey, title: page.title || '', url: url.href, ready: true }
}

class PlatformBrowserLibrary {
  constructor(file, onChange = () => {}) {
    this.file = file
    this.onChange = onChange
    this.busy = false
    this.state = fs.existsSync(file)
      ? JSON.parse(fs.readFileSync(file, 'utf8'))
      : { pages: [], bookmarks: [], closed: [] }
    if (!Array.isArray(this.state.pages) || !Array.isArray(this.state.bookmarks) || !Array.isArray(this.state.closed)) throw new Error('网页收藏与恢复记录格式无效')
    if (this.state.pages.length) {
      this.commit({ ...this.state, pages: [], closed: [...this.state.closed, { id: randomUUID(), kind: 'session', pages: this.state.pages, roots: [] }] })
    }
  }

  snapshot() {
    const latest = this.state.closed.at(-1)
    return { pages: this.state.pages, bookmarks: this.state.bookmarks, restore: latest ? { kind: latest.kind, count: latest.pages.length } : null }
  }

  commit(next) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const temporary = `${this.file}.tmp`
    fs.writeFileSync(temporary, JSON.stringify(next), 'utf8')
    fs.renameSync(temporary, this.file)
    this.state = next
    this.onChange(this.snapshot())
  }

  track(page) {
    const next = webPage(page)
    if (this.state.pages.some(item => item.key === next.key)) return
    this.commit({ ...this.state, pages: [...this.state.pages, next] })
  }

  update(key, url, title) {
    const page = this.state.pages.find(item => item.key === key)
    if (!page || (page.url === url && page.title === title)) return
    const next = webPage({ ...page, url, title })
    this.commit({ ...this.state, pages: this.state.pages.map(item => item.key === key ? next : item) })
  }

  close(key) {
    const pages = this.state.pages.filter(page => page.key === key || page.accountKey === key)
    if (!pages.length) return
    const roots = this.state.pages.filter(page => page.key === page.accountKey && pages.some(item => item.accountKey === page.key))
    this.commit({ ...this.state,
      pages: this.state.pages.filter(page => !pages.includes(page)),
      closed: [...this.state.closed, { id: randomUUID(), kind: 'closed', pages, roots }],
    })
  }

  forgetAccount(accountKey) {
    this.commit({
      pages: this.state.pages.filter(page => page.accountKey !== accountKey),
      bookmarks: this.state.bookmarks.filter(bookmark => bookmark.page.accountKey !== accountKey),
      closed: this.state.closed.map(group => ({ ...group, pages: group.pages.filter(page => page.accountKey !== accountKey), roots: group.roots.filter(page => page.accountKey !== accountKey) })).filter(group => group.pages.length),
    })
  }

  toggleBookmark(key) {
    const page = this.state.pages.find(item => item.key === key)
    if (!page) throw new Error('网页尚未加载，请稍后再收藏')
    const root = this.state.pages.find(item => item.key === page.accountKey)
    if (!root) throw new Error('找不到网页所属的账号')
    const existing = this.state.bookmarks.find(item => item.page.accountKey === page.accountKey && item.page.url === page.url)
    this.commit({ ...this.state, bookmarks: existing
      ? this.state.bookmarks.filter(item => item.id !== existing.id)
      : [...this.state.bookmarks, { id: randomUUID(), page: { ...page }, root: { ...root } }],
    })
  }

  removeBookmark(id) {
    this.commit({ ...this.state, bookmarks: this.state.bookmarks.filter(item => item.id !== id) })
  }

  async openPages(pages, roots, open) {
    const required = new Map(roots.map(page => [page.key, page]))
    for (const page of pages) required.set(page.key, page)
    const missing = [...required.values()].filter(page => !this.state.pages.some(item => item.key === page.key))
    const result = await open(missing)
    const keys = new Set(this.state.pages.map(page => page.key))
    return { pages: result, tracked: [...this.state.pages, ...missing.filter(page => !keys.has(page.key))], page: pages.at(-1) }
  }

  async restore(open) {
    if (this.busy) throw new Error('正在恢复网页，请稍候')
    const group = this.state.closed.at(-1)
    if (!group) throw new Error('暂无可恢复的网页')
    this.busy = true
    try {
      const result = await this.openPages(group.pages, group.roots, open)
      this.commit({ ...this.state, pages: result.tracked, closed: this.state.closed.filter(item => item.id !== group.id) })
      return { pages: result.pages, page: result.page }
    } finally { this.busy = false }
  }

  async openBookmark(id, open) {
    if (this.busy) throw new Error('正在打开网页，请稍候')
    const bookmark = this.state.bookmarks.find(item => item.id === id)
    if (!bookmark) throw new Error('收藏已被移除')
    this.busy = true
    try {
      const existing = this.state.pages.find(page => page.accountKey === bookmark.page.accountKey && page.url === bookmark.page.url)
      const rootOpen = this.state.pages.some(page => page.key === bookmark.page.accountKey)
      const page = existing || (bookmark.page.key === bookmark.page.accountKey && !rootOpen
        ? { ...bookmark.page }
        : { ...bookmark.page, key: `${bookmark.page.accountKey}/page-${randomUUID()}`, parentKey: bookmark.page.accountKey })
      const result = await this.openPages([page], [bookmark.root], open)
      this.commit({ ...this.state, pages: result.tracked })
      return { pages: result.pages, page: result.page }
    } finally { this.busy = false }
  }
}

module.exports = { PlatformBrowserLibrary }
