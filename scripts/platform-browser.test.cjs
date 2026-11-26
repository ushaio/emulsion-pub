const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { PlatformBrowserLibrary } = require('../electron/platform-browser.cjs')

const temporary = path.resolve(__dirname, '../.tmp/platform-browser-tests')
fs.mkdirSync(temporary, { recursive: true })
function fixture() {
  const dir = fs.mkdtempSync(path.join(temporary, 'case-'))
  const file = path.join(dir, 'platform-browser.json')
  const library = new PlatformBrowserLibrary(file)
  const root = { key: 'xiaohongshu#test', accountKey: 'xiaohongshu#test', url: 'https://example.test/account', title: 'Root' }
  const child = { ...root, key: `${root.key}/page-1`, url: 'https://example.test/post/1', title: 'Child' }
  library.track(root)
  library.track(child)
  return { library, file, root, child }
}

test('restart restores the complete last session with the navigated URLs and account keys', async () => {
  const { library, file, root, child } = fixture()
  library.update(child.key, 'https://example.test/post/2?q=kept#section', 'Navigated')
  const restarted = new PlatformBrowserLibrary(file)
  assert.deepEqual(restarted.snapshot().restore, { kind: 'session', count: 2 })
  assert.deepEqual(restarted.snapshot().pages, [])
  const result = await restarted.restore(async pages => pages)
  assert.deepEqual(result.pages.map(page => page.key), [root.key, child.key])
  assert.equal(result.page.url, 'https://example.test/post/2?q=kept#section')
  assert.equal(restarted.snapshot().restore, null)
})

test('closing a child restores only that child without overwriting its still-open root', async () => {
  const { library, root, child } = fixture()
  library.close(child.key)
  library.update(root.key, 'https://example.test/changed-root', 'Changed root')
  let opened
  await library.restore(async pages => { opened = pages; return pages })
  assert.deepEqual(opened.map(page => page.key), [child.key])
  assert.equal(library.snapshot().pages.find(page => page.key === root.key).url, 'https://example.test/changed-root')
})

test('closing a root records one group and restores its children and root together', async () => {
  const { library, root } = fixture()
  library.close(root.key)
  assert.equal(library.snapshot().pages.length, 0)
  assert.equal(library.snapshot().restore.count, 2)
  assert.equal((await library.restore(async pages => pages)).pages.length, 2)
})

test('closed groups survive a restart and restore newest first', async () => {
  const { library, file, root, child } = fixture()
  library.close(child.key)
  library.close(root.key)
  const restarted = new PlatformBrowserLibrary(file)
  assert.equal((await restarted.restore(async pages => pages)).page.key, root.key)
  const older = await restarted.restore(async pages => pages)
  assert.equal(older.page.key, child.key)
  assert.equal(older.pages.length, 1)
})

test('bookmarks persist by account and URL, opening focuses an existing matching tab', async () => {
  const { library, file, child } = fixture()
  library.toggleBookmark(child.key)
  const bookmark = library.snapshot().bookmarks[0]
  const opened = await library.openBookmark(bookmark.id, async pages => {
    assert.deepEqual(pages, [])
    return library.snapshot().pages
  })
  assert.equal(opened.page.key, child.key)
  assert.equal(new PlatformBrowserLibrary(file).snapshot().bookmarks[0].id, bookmark.id)
  library.toggleBookmark(child.key)
  assert.equal(library.snapshot().bookmarks.length, 0)
})

test('root bookmark opens only one page when the account has no open tabs', async () => {
  const { library, root } = fixture()
  library.toggleBookmark(root.key)
  const bookmark = library.snapshot().bookmarks[0]
  library.close(root.key)
  const opened = await library.openBookmark(bookmark.id, async pages => pages)
  assert.deepEqual(opened.pages.map(page => page.key), [root.key])
})

test('a saved child opens under its original account without replacing live pages', async () => {
  const { library, root, child } = fixture()
  library.toggleBookmark(child.key)
  const bookmark = library.snapshot().bookmarks[0]
  library.update(child.key, 'https://example.test/elsewhere', 'Elsewhere')
  const result = await library.openBookmark(bookmark.id, async pages => pages)
  assert.equal(result.pages.length, 1)
  assert.notEqual(result.page.key, child.key)
  assert.equal(result.page.accountKey, root.key)
  assert.equal(result.page.url, child.url)
  assert.equal(library.snapshot().pages.find(page => page.key === child.key).title, 'Elsewhere')
})

test('failure preserves restore records and concurrent restore cannot duplicate pages', async () => {
  const { library, root } = fixture()
  library.close(root.key)
  await assert.rejects(library.restore(async () => { throw new Error('Account removed') }), /Account removed/)
  assert.equal(library.snapshot().restore.count, 2)
  let finish
  const pending = library.restore(pages => new Promise(resolve => { finish = () => resolve(pages) }))
  await assert.rejects(library.restore(async pages => pages), /正在恢复/)
  finish()
  await pending
  assert.equal(library.snapshot().pages.length, 2)
})

test('signing out explicitly removes account bookmarks and restoration records', () => {
  const { library, root, child } = fixture()
  library.toggleBookmark(child.key)
  library.close(child.key)
  library.forgetAccount(root.key)
  assert.deepEqual(library.snapshot(), { pages: [], bookmarks: [], restore: null })
})

test('invalid saved data and unsupported URLs produce errors without replacing records', () => {
  const { library, file, child } = fixture()
  assert.throws(() => library.update(child.key, 'javascript:alert(1)', 'No'), /HTTP/)
  fs.writeFileSync(file, '{invalid')
  assert.throws(() => new PlatformBrowserLibrary(file))
  assert.equal(fs.readFileSync(file, 'utf8'), '{invalid')
})
