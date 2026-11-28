import React, { Activity, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { HashRouter } from 'react-router-dom'
import { OpsAccountPage } from '../../renderer/src/pages/OpsAccountPage'
import { usePlatformWebViews } from '../../renderer/src/store/platform-webviews'
import { getWebview } from '../../renderer/src/lib/desktop/webview-registry'

const base = new URLSearchParams(location.search).get('base')!
const accountRootKey = ['xiaohongshu', 'test'].join('#')
const accountKeys = [accountRootKey, `${accountRootKey}/page-child`, 'wechat_mp#other']
let pages = accountKeys.map((key, index) => ({
  key, accountKey: key.split('/')[0], parentKey: key.includes('/page-') ? accountKeys[0] : '',
  title: index === 1 ? '测试子页' : '测试后台', url: `${base}/guest/${index}`, ready: true,
}))
const listeners = new Map<string, Set<(...args: any[]) => void>>()
const calls: any[] = []
const snapshot = () => ({ pages, bookmarks: [], restore: null })
Object.assign(window, {
  fixture: {
    calls, listeners,
    accounts: [
      { id: 'test', platform: 'xiaohongshu', displayName: '测试账号', handle: 'red-test', bindMethod: 'login', connected: true },
      { id: 'other', platform: 'wechat_mp', displayName: '另一个账号', handle: 'gh_test', bindMethod: 'login', connected: true },
    ],
    pages: () => pages,
    close: (key: string) => { pages = pages.filter(page => page.key !== key && page.accountKey !== key) },
    setTitle: (key: string, title: string) => { pages = pages.map(page => page.key === key ? { ...page, title } : page); calls.push(['title', key, title]) },
    published: [{ appMsgId: 1, title: '测试已发表文章', link: `${base}/guest/article`, publishedAt: 1 }],
  },
  __EMULSION__: { isElectron: true, pane: {
    registerGuest: (id: number, key: string) => calls.push(['guest', id, key]),
    onOpenNewTab: () => () => {}, library: async () => snapshot(), onLibraryChanged: () => () => {},
  } },
})
usePlatformWebViews.getState().setPages(pages as any)
const root = createRoot(document.getElementById('root')!)
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const assert = (value: unknown, message: string) => { if (!value) throw Error(message) }
async function until(predicate: () => boolean, message: string) {
  for (let attempt = 0; attempt < 200; attempt++) { if (predicate()) return; await pause(25) }
  throw Error(message)
}
function render(mode: 'visible' | 'hidden') {
  flushSync(() => root.render(<StrictMode><HashRouter><Activity mode={mode}>
    <div data-title-bar-center-slot />
    <div className="h-screen w-screen"><OpsAccountPage /></div>
  </Activity></HashRouter></StrictMode>))
}
function button(text: string, selector = 'button'): HTMLButtonElement {
  const target = [...document.querySelectorAll<HTMLButtonElement>(selector)].find(item => item.textContent?.trim().replace(/\s*\d+\+?$/, '') === text && item.getClientRects().length > 0)
  if (!target) throw Error(`Missing button: ${text}`)
  return target
}
const stateExpression = `({url:location.href, input:document.querySelector('input').value, token:window.fixtureToken, scroll:scrollY, history:history.length})`
Object.assign(window, { runTest: async () => {
  render('visible')
  await until(() => accountKeys.every(key => {
    try { const el = getWebview(key); return el && calls.some(call => call[0] === 'guest' && call[1] === el.getWebContentsId?.()) } catch { return false }
  }), 'platform guests did not attach')
  const elements = accountKeys.map(key => getWebview(key)!) as any[]
  const ids = elements.map(el => el.getWebContentsId())
  await elements[0].loadURL(`${base}/guest/navigated`)
  for (const [index, el] of elements.entries()) await el.executeJavaScript(`document.querySelector('input').value='unsaved-${index}';window.scrollTo(0,400);window.fixtureToken='token-${index}'`)
  const expected = await Promise.all(elements.map(el => el.executeJavaScript(stateExpression)))
  async function assertState(label: string) {
    for (const [index, el] of elements.entries()) {
      assert(el.isConnected, `${label}: guest DOM removed`)
      assert(el.getWebContentsId() === ids[index], `${label}: guest recreated`)
      const actual = await el.executeJavaScript(stateExpression)
      assert(JSON.stringify(actual) === JSON.stringify(expected[index]), `${label}: guest state changed`)
    }
  }
  async function returnToAccount() {
    const target = document.querySelector<HTMLButtonElement>('button[aria-label="切换到 测试账号"]')!
    target.click()
    await until(() => getWebview(accountKeys[0]) === elements[0], 'platform registry not resumed')
  }
  for (let round = 0; round < 2; round++) {
    const allPlatforms = [...document.querySelectorAll<HTMLButtonElement>('aside button')].find(item => item.textContent?.includes('全部平台'))!
    allPlatforms.click()
    await until(() => elements[0].getClientRects().length === 0, 'account list did not hide guest')
    await assertState('return to account list')
    await returnToAccount()
    await assertState('return from account list')

    const platformList = [...document.querySelectorAll<HTMLButtonElement>('aside button[aria-expanded]')].find(item => item.textContent?.includes('公众号'))!
    platformList.click()
    await until(() => elements[0].getClientRects().length === 0, 'platform list did not hide guest')
    await assertState('switch platform list')
    document.querySelector<HTMLButtonElement>('button[aria-label="切换到 另一个账号"]')!.click()
    await until(() => getWebview(accountKeys[2]) === elements[2], 'other account not resumed')
    await assertState('switch account')
    await returnToAccount()

    button('发布助手','[role="tab"]').click()
    await until(() => elements[0].getClientRects().length === 0, 'publish tab did not hide guest')
    await assertState('switch publish tab')
    assert(![...document.querySelectorAll('[data-title-bar-center-slot] button')].some(item => item.getClientRects().length > 0), 'hidden account toolbar remained visible')
    button('账号管理','[role="tab"]').click()
    await until(() => getWebview(accountKeys[0]) === elements[0], 'account tab not resumed')
    await assertState('return account tab')

    button('检测登录状态').click()
    await until(() => [...document.querySelectorAll('[role="dialog"]')].some(item => item.textContent?.includes('登录状态检测结果')), 'status dialog did not open')
    await assertState('open dialog')
    button('关闭','[role="dialog"] button').click()
    await until(() => !document.querySelector('[role="dialog"]'), 'status dialog did not close')
    await assertState('close dialog')

    render('hidden')
    await until(() => accountKeys.every(key => getWebview(key) === null), 'hidden menu retained listeners')
    await assertState('hide outer menu')
    render('visible')
    await until(() => accountKeys.every(key => getWebview(key) !== null), 'menu listeners not restored')
    await assertState('return outer menu')
  }
  const titleCount = calls.filter(call => call[0] === 'title').length
  await elements[0].executeJavaScript("document.title = '返回后标题'")
  await until(() => calls.filter(call => call[0] === 'title').length === titleCount + 1, 'title listener was not restored exactly once')
  document.querySelector<HTMLButtonElement>('button[aria-label^="关闭页签 "]')!.click()
  await until(() => !elements[1].isConnected, 'closed child retained guest DOM')
  assert(elements[0].getWebContentsId() === ids[0], 'closing child replaced root')

  button('发布助手','[role="tab"]').click()
  await until(() => !!document.querySelector('button[title="另一个账号"]'), 'publish accounts not ready')
  document.querySelector<HTMLButtonElement>('button[title="另一个账号"]')!.click()
  await until(() => [...document.querySelectorAll('button')].some(item => item.textContent?.startsWith('已发布') && item.getClientRects().length > 0), 'publish status filters not ready')
  button('已发布').click()
  await until(() => [...document.querySelectorAll('button')].some(item => item.textContent?.includes('测试已发表文章')), 'published articles not loaded')
  const published = [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes('测试已发表文章'))!
  published.click()
  await until(() => [...document.querySelectorAll('webview')].some(item => item.getAttribute('src') === `${base}/guest/article`), 'article guest not created')
  const article = [...document.querySelectorAll('webview')].find(item => item.getAttribute('src') === `${base}/guest/article`) as any
  await until(() => { try { return Boolean(article.getWebContentsId()) } catch { return false } }, 'article guest not ready')
  await article.executeJavaScript("document.querySelector('input').value='article-unsaved';window.scrollTo(0,300);window.fixtureToken='article-token'")
  const articleId = article.getWebContentsId()
  const articleState = await article.executeJavaScript(stateExpression)
  ids.push(articleId)
  for (let round = 0; round < 2; round++) {
    button('账号管理','[role="tab"]').click()
    await until(() => article.getClientRects().length === 0, 'article not hidden')
    assert(article.isConnected, 'account tab destroyed article preview')
    button('发布助手','[role="tab"]').click()
    await until(() => article.getClientRects().length > 0, 'article preview not restored')
    render('hidden')
    await pause(80)
    render('visible')
    await until(() => article.getClientRects().length > 0, 'article preview lost after menu return')
    assert(article.getWebContentsId() === articleId, 'article guest recreated')
    assert(JSON.stringify(await article.executeJavaScript(stateExpression)) === JSON.stringify(articleState), 'article state lost')
  }
  document.querySelector<HTMLButtonElement>('button[aria-label="关闭预览"]')!.click()
  await until(() => !article.isConnected, 'closing article did not release DOM')
  button('账号管理','[role="tab"]').click()
  await returnToAccount()
  document.querySelector<HTMLButtonElement>('button[aria-label="关闭 测试账号 网页"]')!.click()
  await until(() => !elements[0].isConnected, 'closing account did not release root')
  render('hidden')
  await pause(80)
  flushSync(() => root.unmount())
  assert(elements.every(el => !el.isConnected), 'true unmount retained guest DOM')
  return { ids, passed: ['platform list', 'account list', 'account switching', 'publish tab', 'dialogs', 'outer menus', 'article preview', 'title listeners', 'child close', 'root close', 'unmount'] }
} })
