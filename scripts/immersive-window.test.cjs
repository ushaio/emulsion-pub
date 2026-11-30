const electron = require('electron')
if (typeof electron === 'string') {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  const result = require('node:child_process').spawnSync(electron, [__filename], { env, stdio: 'inherit', windowsHide: true })
  process.exit(result.status ?? 1)
}
const { app, BaseWindow, webContents, ipcMain } = electron
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const ts = require(require.resolve('typescript', { paths: [path.join(__dirname, '../renderer')] }))
const { createDesktopWindow, windowContents, desktopEntry } = require('../electron/desktop-window.cjs')
const { setWindowFullscreen } = require('../electron/window-fullscreen.cjs')
const api = require('../electron/immersive-window.cjs')
app.setPath('userData', path.join(__dirname, '../.tmp/immersive-two-stage-test'))
app.whenReady().then(async () => {
  const owner = createDesktopWindow({ x: 160, y: 90, width: 1050, height: 720, show: false, frame: false, backgroundColor: '#ffffff', webPreferences: { preload: path.join(__dirname, '../electron/preload.cjs') } })
  const wc = windowContents(owner), view = desktopEntry(wc).view, calls = []
  let holdEnter = false, releaseEnter
  const evaluate = source => wc.executeJavaScript(source)
  const waitFor = condition => evaluate(`new Promise((resolve,reject)=>{const start=performance.now();const check=()=>{if(${condition})return resolve();if(performance.now()-start>5000)return reject(Error('Timed out: '+${JSON.stringify(condition)}));setTimeout(check,10)};check()})`)
  try {
    assert.equal(typeof api.enterImmersiveWindow, 'function', 'native API must expose one enter operation instead of per-frame resizing')
    for (const [action, fn] of Object.entries({ enter: api.enterImmersiveWindow, exit: api.exitImmersiveWindow })) {
      ipcMain.handle(`emulsion:immersive:${action}`, async event => {
        const state = await evaluate('({progress:+frame.dataset.immersiveProgress,phase:frame.dataset.immersivePhase})')
        calls.push({ action, state, bounds: owner.getBounds(), full: owner.isFullScreen() })
        assert.equal(state.progress, 1, action === 'enter' ? 'workspace fills application before native fullscreen' : 'native exit precedes workspace collapse')
        await fn(event.sender)
        if (action === 'enter' && holdEnter) await new Promise(resolve => { releaseEnter = resolve })
      })
    }
    const controller = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../renderer/src/pages/admin-logs/shared/immersive-transition.ts'), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replace('export function', 'function')
    await wc.loadURL('data:text/html,' + encodeURIComponent(`<style>*{box-sizing:border-box}body{margin:0}.integrated-window-frame{height:100vh;display:flex;flex-direction:column}.desktop-title-bar{height:36px;flex:none}.body{display:flex;flex:1;min-height:0}.desktop-sidebar{width:208px;flex:none}.page{flex:1;display:flex;flex-direction:column;min-width:0}[data-article-page-header]{height:56px;flex:none}.slot{flex:1;min-height:0}#frame{height:100%;display:flex;overflow:hidden;background:white}.app-scroll-viewport{overflow:auto;flex:1}.content{height:1800px}</style><div class="integrated-window-frame"><header class="desktop-title-bar">Window</header><div class="body"><aside class="desktop-sidebar">Navigation</aside><main class="page"><header data-article-page-header>Articles</header><div class="slot"><div id="frame"><aside style="width:200px">Article list</aside><div class="app-scroll-viewport"><div class="content"><div contenteditable id="editor">draft</div></div></div></div></div></main></div></div>`))
    owner.show()
    await evaluate(`${controller};window.frame=document.getElementById('frame');window.originalEditor=document.getElementById('editor');window.errors=[];window.makeController=()=>createImmersiveTransition(frame,{ready:Promise.resolve(),onFloating:()=>{},onError:e=>errors.push(String(e))});window.controller=makeController();originalEditor.focus();document.execCommand('insertText',false,'unsaved ');document.querySelector('.app-scroll-viewport').scrollTop=150`)
    const count = webContents.getAllWebContents().length
    wc.capturePage = () => { throw Error('Immersive must not capture pixels') }
    for (const maximized of [false, true]) {
      if (maximized) owner.maximize()
      const original = owner.getBounds(), normal = owner.getNormalBounds()
      calls.length = 0
      await evaluate('controller.request(true,false)')
      await waitFor("frame.dataset.immersivePhase==='animating' && +frame.dataset.immersiveProgress>0.15")
      assert.deepEqual(owner.getBounds(), original, 'native bounds stay unchanged during internal expansion')
      assert.equal(owner.isFullScreen(), false)
      await waitFor("frame.dataset.immersivePhase==='idle' && +frame.dataset.immersiveProgress===1")
      assert.equal(owner.isFullScreen(), true)
      assert.deepEqual(calls.map(x => x.action), ['enter'])
      await evaluate('controller.request(false,false)')
      await waitFor("frame.dataset.immersivePhase==='animating' && +frame.dataset.immersiveProgress<0.9")
      assert.equal(owner.isFullScreen(), false, 'native exit completes before collapse')
      assert.equal(owner.isMaximized(), maximized)
      await waitFor("frame.dataset.immersivePhase==='idle' && !frame.hasAttribute('data-immersive-progress')")
      for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(owner.getBounds()[key] - original[key]) <= 1, `restore ${key}`)
      assert.deepEqual(owner.getNormalBounds(), normal)
      assert.deepEqual(calls.map(x => x.action), ['enter', 'exit'])
      assert.equal(await evaluate('document.getElementById("editor")===originalEditor'), true)
      assert.ok(Math.abs(await evaluate('document.querySelector(".app-scroll-viewport").scrollTop') - 150) < 1, 'scroll position survives display scaling')
    }
    owner.unmaximize()
    calls.length = 0
    await evaluate('controller.request(true,false);setTimeout(()=>controller.request(false,false),80)')
    await waitFor("frame.dataset.immersivePhase==='idle' && !frame.hasAttribute('data-immersive-progress')")
    assert.equal(calls.length, 0, 'reversing internal expansion must not enter native fullscreen')
    holdEnter = true
    await evaluate('controller.request(true,true)')
    await waitFor("frame.dataset.immersivePhase==='entering-fullscreen'")
    assert.equal(owner.isFullScreen(), true)
    await evaluate('controller.request(false,false)')
    assert.deepEqual(calls.map(x => x.action), ['enter'], 'wait for pending native entry before exit')
    holdEnter = false
    releaseEnter()
    await waitFor("frame.dataset.immersivePhase==='idle' && !frame.hasAttribute('data-immersive-progress')")
    assert.equal(owner.isFullScreen(), false, 'reversal during native entry restores window')
    await evaluate('controller.request(true,true)')
    await waitFor("frame.dataset.immersivePhase==='idle' && +frame.dataset.immersiveProgress===1")
    await evaluate('controller.dispose()')
    assert.equal(owner.isFullScreen(), false, 'disposing expanded workspace restores window')
    await evaluate('window.controller=makeController();void 0')
    await setWindowFullscreen(owner, true)
    await evaluate('controller.request(true,true)')
    await waitFor("frame.dataset.immersivePhase==='idle' && +frame.dataset.immersiveProgress===1")
    await evaluate('controller.request(false,true)')
    await waitFor("frame.dataset.immersivePhase==='idle' && !frame.hasAttribute('data-immersive-progress')")
    assert.equal(owner.isFullScreen(), true, 'preserve a window that was already fullscreen')
    await setWindowFullscreen(owner, false)
    await evaluate('window.stopExit=window.__EMULSION__.immersive.onExit(()=>controller.request(false,false));controller.request(true,true)')
    await waitFor("frame.dataset.immersivePhase==='idle' && +frame.dataset.immersiveProgress===1")
    await setWindowFullscreen(owner, false)
    await waitFor("frame.dataset.immersivePhase==='idle' && !frame.hasAttribute('data-immersive-progress')")
    await evaluate('stopExit()')
    await evaluate('originalEditor.focus();document.execCommand("undo")')
    assert.equal(await evaluate('originalEditor.textContent'), 'draft')
    assert.deepEqual(await evaluate('errors'), [])
    assert.equal(BaseWindow.getAllWindows().length, 1)
    assert.equal(webContents.getAllWebContents().length, count)
    assert.equal(desktopEntry(wc).view, view)
    await api.enterImmersiveWindow(wc)
    await wc.loadURL('data:text/html,reloaded')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(owner.isFullScreen(), false, 'navigation restores fullscreen state')
    console.log('PASS: two-stage ordering, normal/maximized/fullscreen restore, reversal, reduced motion, disposal/navigation, same window/view/editor/undo/scroll')
  } catch (error) { console.error(error); process.exitCode = 1 }
  finally { owner.destroy(); app.exit(process.exitCode || 0) }
})
