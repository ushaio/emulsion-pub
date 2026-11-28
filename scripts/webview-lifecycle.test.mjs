import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'

const project = path.resolve(import.meta.dirname, '..')
const renderer = path.join(project, 'renderer')
const require = createRequire(path.join(renderer, 'package.json'))

test('embedded webpages survive in-page operations and release on explicit close', { timeout: 120000 }, async () => {
  const tempRoot = path.join(project, '.tmp', 'webview-lifecycle')
  fs.mkdirSync(tempRoot, { recursive: true })
  const output = fs.mkdtempSync(path.join(tempRoot, 'run-'))
  fs.writeFileSync(path.join(output, 'index.html'), '<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./entry.tsx"></script></body></html>')
  fs.writeFileSync(path.join(output, 'entry.tsx'), `import ${JSON.stringify(path.join(project, 'scripts/fixtures/webview-lifecycle.tsx').replaceAll('\\','/'))};import './theme.css';`)
  fs.writeFileSync(path.join(output, 'theme.css'), `@import ${JSON.stringify(path.join(renderer, 'src/index.css').replaceAll('\\','/'))};\n@source ${JSON.stringify(path.join(renderer, 'src').replaceAll('\\','/'))};`)
  const bindingSource = fs.readFileSync(path.join(renderer, 'bindings/mo-gallery-desktop/app.ts'), 'utf8')
  const methods = [...bindingSource.matchAll(/export function (\w+)\(/g)].map(match => match[1])
  const values = {
    ListOpsAccounts: 'window.fixture.accounts',
    ListOpsPlatforms: `[{slug:'xiaohongshu',name:'小红书'},{slug:'wechat_mp',name:'公众号'}]`,
    ListPlatformWebPages: 'window.fixture.pages()',
    AttachPlatformWebView: `window.fixture.calls.push(['attach',...args])`,
    DetachPlatformWebView: `window.fixture.calls.push(['detach',...args])`,
    SetPlatformPageTitle: 'window.fixture.setTitle(...args)',
    ClosePlatformWebView: 'window.fixture.close(...args)',
    ListWeChatWebAccounts: `[{accountId:'other',userName:'gh_test',nickName:'另一个账号',bound:true}]`,
    LoadWechatPublishedArticles: 'window.fixture.published',
    CheckOpsAccountLogins: '[]',
    GetOpsAccountRedirectURI: `''`,
  }
  const mocks = methods.map(method => `export const ${method}=async(...args)=>${values[method] || 'null'};`).join('\n')
  const { build } = await import(pathToFileURL(require.resolve('vite')))
  const { default: tailwind } = await import(pathToFileURL(require.resolve('@tailwindcss/vite')))
  await build({
    configFile: false, root: output, base: './', logLevel: 'silent',
    resolve: { alias: { '@': path.join(renderer,'src'), react: path.dirname(require.resolve('react/package.json')), 'react-dom/server': require.resolve('react-dom/server.browser'), 'react-dom': path.dirname(require.resolve('react-dom/package.json')), 'react-router-dom': path.dirname(require.resolve('react-router-dom/package.json')), sonner: require.resolve('sonner') } },
    plugins: [{ name: 'local-fixture', enforce: 'pre', resolveId(id) {
      if (id.includes('bindings/mo-gallery-desktop/app')) return '\0bindings'
      if (id.includes('publish-assistant/PublishPreviewPane')) return '\0preview'
      if (id.endsWith('/lib/db/client-db')) return '\0drafts'
      if (id.endsWith('/lib/article-sync/platform-content')) return '\0content'
      if (id.endsWith('/lib/article-sync/publish-draft')) return '\0snapshot'
      if (id === '@wailsio/runtime') return '\0runtime'
    }, load(id) {
      if (id === '\0bindings') return mocks
      if (id === '\0preview') return 'export const PublishPreviewPane=()=>null;'
      if (id === '\0drafts') return 'export const getAllDraftsFromDB=async()=>({storyEditorDrafts:[],blogDrafts:[]});export const getDraftRecord=async()=>undefined;export const saveDraftRecord=async()=>{};'
      if (id === '\0content') return 'export const publishContentOf=()=>({});'
      if (id === '\0snapshot') return 'export const draftSnapshotOf=()=>({});export const formatSavedAt=()=>"";'
      if (id === '\0runtime') return `export const Events={On:(name,fn)=>{const set=window.fixture.listeners.get(name)||new Set();set.add(fn);window.fixture.listeners.set(name,set);return()=>set.delete(fn)},Emit:()=>{}};export const Browser={OpenURL:async()=>{}};export const Call={ByID:async()=>null};export const Create={Map:()=>value=>value,Any:value=>value,Array:fn=>value=>value.map(fn),Nullable:fn=>value=>value?fn(value):null};export const Clipboard={};export const Window={};export const Dialogs={};export const System={};export const setTransport=()=>{};`
    } }, tailwind()],
    build: { outDir: path.join(output,'dist'), emptyOutDir: false, minify: false },
  })
  const env = { ...process.env, WEBVIEW_TEST_DIR: output }
  delete env.ELECTRON_RUN_AS_NODE
  const result = await new Promise((resolve, reject) => {
    const child = spawn(require('electron'), [path.join(project, 'scripts/fixtures/webview-lifecycle-main.cjs')], { cwd: project, env, windowsHide: true })
    let stdout='', stderr=''
    child.stdout.on('data', data => { stdout += data })
    child.stderr.on('data', data => { stderr += data })
    child.on('error', reject)
    child.on('close', code => resolve({ code, stdout, stderr }))
  })
  assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`)
  process.stdout.write(result.stdout)
})
