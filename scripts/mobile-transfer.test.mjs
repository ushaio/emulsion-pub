import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(new URL('../renderer/package.json', import.meta.url))
const { build } = createRequire(require.resolve('vite'))('esbuild')
await mkdir(path.join(root, '.tmp'), { recursive: true })
const temp = await mkdtemp(path.join(root, '.tmp', 'mobile-transfer-ui-'))
const componentPath = 'renderer/src/features/library/local/dialogs/MobileTransferDialog.tsx'
const fixture = `
const pendingItem = { id:'one',batchId:'phone-a',name:'one.jpg',status:'waiting',bytes:3,receivedAt:'' }
window.fixture = {
  active:false,id:'',pending:1,items:[pendingItem],received:0,stops:[],starts:[],errors:[],listeners:[],delay:null,stopDelay:null,failStop:false,expireAfterState:false,
  state(){ return {sessionId:this.id,librarySessionId:'library-a',libraryName:'Original library',active:this.active,pendingCount:this.pending,url:'http://192.168.1.2:1234/t/token/',port:1234,addresses:['192.168.1.2'],startedAt:'',expiresAt:'',maxBytes:2147483648,destination:'采集箱',warnings:[],items:this.items} },
}
export const localLibraryApi = {
  async startMobileTransfer(id='legacy') { const f=window.fixture; f.starts.push(id); if(f.delay) await f.delay;if(f.active&&f.id!==id)throw new Error('another transfer is active');f.active=true;f.id=id;return f.state() },
  async stopMobileTransfer(id='legacy',force=false) { const f=window.fixture;f.stops.push({id,force});if(f.stopDelay)await f.stopDelay;if(f.failStop)throw new Error('connection failed');if(id!==f.id)return {requiresConfirmation:false,state:{}};if(f.pending&&!force)return {requiresConfirmation:true,state:f.state()};f.active=false;return {requiresConfirmation:false,state:f.state()} },
  async mobileTransferState(){const f=window.fixture;const state=f.state();if(f.expireAfterState){f.expireAfterState=false;f.active=false}return state},
  async setMobileTransferDestination(){},
}
export const Events = {On(_name,fn){window.fixture.listeners.push(fn);return ()=>{window.fixture.listeners=window.fixture.listeners.filter(x=>x!==fn)}}}
export const toast = {error(message){window.fixture.errors.push(message)}}
export const getErrorMessage = error=>error.message
`
const entry = `
import React,{Activity} from 'react'
import {createRoot} from 'react-dom/client'
import {useMobileTransfer} from './renderer/src/features/library/local/useMobileTransfer'
import {MobileTransferDialog,MobileTransferIndicator} from './${componentPath}'
import {localLibraryCopy} from './renderer/src/features/library/local/copy'
const root=createRoot(document.getElementById('root'))
let serial=0
function Host(){
  const transfer=useMobileTransfer(()=>window.fixture.received++)
  return <>
    <MobileTransferIndicator transfer={transfer} copy={localLibraryCopy.zh}/>
    <button id="launch" onClick={()=>void transfer.show()}>导入</button>
    <MobileTransferDialog key={transfer.state?.sessionId} transfer={transfer} copy={localLibraryCopy.zh} folders={[]} librarySessionId={window.librarySessionId}/>
  </>
}
window.librarySessionId='library-a'
window.mount=()=>root.render(<Host key={++serial}/>)
window.unmount=()=>root.render(null)
window.mountActivity=()=>{++serial;window.setActivity('visible')}
window.setActivity=mode=>root.render(<Activity mode={mode}><Host key={serial}/></Activity>)
window.ready=true
`
const bundle = await build({stdin:{contents:entry,resolveDir:root,loader:'tsx'},bundle:true,platform:'browser',format:'iife',write:false,outfile:path.join(temp,'app.js'),nodePaths:[path.join(root,'renderer/node_modules')],jsx:'automatic',alias:{'@':path.join(root,'renderer/src')},plugins:[{name:'isolated-transfer',setup(build){
  build.onResolve({filter:/^(?:@\/features\/library\/local\/api|@wailsio\/runtime|sonner|@\/pages\/settings\/shared)$/},()=>({path:'fixture',namespace:'fixture'}))
  build.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:fixture,loader:'js'}))
}}]})
for(const file of bundle.outputFiles)await writeFile(file.path,file.text)
await writeFile(path.join(temp,'index.html'),'<link rel="stylesheet" href="app.css"><div id="root"></div><script src="app.js"></script>')
const browserTests = `async () => {
 const ok=(v,m)=>{if(!v)throw new Error(m)}
 const tick=()=>new Promise(r=>setTimeout(r,10))
 const wait=async(predicate,message)=>{for(let i=0;i<300;i++){if(predicate())return;await tick()}throw new Error(message)}
 const button=text=>Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()===text)
 const dialog=()=>document.querySelector('[data-slot="dialog-content"]')
 const confirm=()=>document.querySelector('[role="alertdialog"]')
 const escape=()=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true}))
 const indicator=()=>document.querySelector('[aria-label="局域网传输"]')
 const emit=type=>fixture.listeners.slice().forEach(fn=>fn({data:{type,sessionId:fixture.id}}))
 const openPanel=async()=>{(indicator()||document.getElementById('launch')).click();await wait(()=>dialog()&&button('结束接收')&&!button('结束接收').disabled,'panel missing');await tick()}
 const hide=async(fn)=>{fn();await wait(()=>!dialog()&&indicator(),'background indicator missing');ok(fixture.active,'hiding stopped transfer')}
 await wait(()=>window.ready,'not ready')
 window.mount()
 await wait(()=>fixture.listeners.length===1,'not subscribed')
 ok(!indicator()&&!fixture.starts.length,'opening library started receiver')
 fixture.active=true;fixture.id='previous-renderer';emit('started')
 await wait(indicator,'another receiver was not discovered')
 await openPanel();ok(fixture.starts.length===0&&document.body.textContent.includes('Original library'),'existing transfer was restarted')
 await hide(()=>document.querySelector('[data-slot="dialog-close"]').click())
 await openPanel();await hide(escape)
 await openPanel()
 const backdrop=document.querySelector('[data-slot="dialog-overlay"]')
 backdrop.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'}))
 backdrop.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,button:0,pointerType:'mouse'}))
 backdrop.dispatchEvent(new MouseEvent('click',{bubbles:true,button:0}))
 await wait(()=>indicator()&&!dialog(),'backdrop did not hide dialog')
 fixture.items[0].status='uploading';emit('state-changed')
 indicator().dispatchEvent(new PointerEvent('pointerover',{bubbles:true,pointerType:'mouse'}))
 await wait(()=>document.querySelector('[data-slot="hover-card-content"]')?.textContent.includes('正在上传'),'hover did not show live queue')
 fixture.items[0].status='importing';emit('state-changed')
 await wait(()=>document.body.textContent.includes('正在传入资源库'),'background queue did not update')
 fixture.items[0].status='failed';emit('received');await tick();ok(fixture.received===1,'background receive did not refresh library')
 await openPanel();button('结束接收').click();await wait(confirm,'stop did not ask to abort')
 await wait(()=>document.activeElement===button('继续传输'),'safe action did not receive focus')
 await tick();escape();await wait(()=>!confirm(),'confirmation did not dismiss');ok(dialog()&&fixture.active,'confirmation Escape stopped transfer')
 button('结束接收').click();await wait(confirm,'repeat confirmation missing');button('继续传输').click();await wait(()=>!confirm(),'continue failed')
 fixture.failStop=true;button('结束接收').click();await wait(()=>fixture.errors.includes('connection failed'),'stop error was hidden')
 ok(dialog()&&fixture.active,'failed stop closed panel');fixture.failStop=false
 button('结束接收').click();await wait(confirm,'abort confirmation missing');button('中止传输并关闭').click()
 await wait(()=>!dialog()&&!indicator()&&!fixture.active,'abort left receiver visible')
 let release;fixture.delay=new Promise(r=>release=r);document.getElementById('launch').click()
 await wait(()=>button('关闭面板')&&fixture.starts.length===1,'start did not begin')
 button('关闭面板').click();await wait(()=>!dialog(),'could not hide during startup');release();fixture.delay=null
 await wait(indicator,'late start did not expose receiver')
 const activeId=fixture.id;window.unmount();await tick();window.librarySessionId='library-b';window.mount()
 await wait(indicator,'remount did not restore receiver');await openPanel()
 ok(fixture.id===activeId&&document.querySelector('[aria-label="传入到"]').disabled,'changed library accepted destination')
 const originalTimeout=window.setTimeout.bind(window),originalClear=window.clearTimeout.bind(window)
 const timers=new Map();let sequence=0
 window.setTimeout=(fn,delay,...args)=>{if(delay===60000||delay===30000){const id=--sequence;timers.set(id,{delay,fn});return id}return originalTimeout(fn,delay,...args)}
 window.clearTimeout=id=>{timers.delete(id);originalClear(id)}
 const changeStatus=(status,pending)=>{fixture.pending=pending;fixture.items[0].status=status;emit('state-changed')}
 changeStatus('failed',1);await tick();ok(timers.size===0,'retry started auto-hide')
 changeStatus('imported',0);await wait(()=>[...timers.values()].some(t=>t.delay===60000),'default timer not one minute')
 changeStatus('uploading',1);await wait(()=>timers.size===0,'new upload did not cancel timer')
 const preference=()=>document.querySelector('[aria-label="传输完成后关闭面板"]')
 preference().click();await wait(()=>button('30 秒'),'duration menu missing');button('30 秒').click();await tick()
 changeStatus('duplicate',0);await wait(()=>[...timers.values()].some(t=>t.delay===30000),'custom duration was not used')
 ;[...timers.values()][0].fn();await wait(()=>!dialog()&&indicator(),'auto-hide stopped receiver');ok(fixture.active,'timer stopped service')
 await openPanel();await tick();ok(timers.size===0,'reviewing finished batch immediately rearmed timer')
 ok(preference().textContent.includes('30 秒'),'custom preference lost')
 preference().click();await wait(()=>button('手动关闭'),'manual option missing');button('手动关闭').click()
 fixture.items.push({...fixture.items[0],id:'two'});changeStatus('waiting',1);await tick();changeStatus('imported',0);await tick()
 ok(timers.size===0&&dialog(),'manual mode started timer')
 window.setTimeout=originalTimeout;window.clearTimeout=originalClear
 window.unmount();await tick();window.librarySessionId='library-a';window.mountActivity();await wait(indicator,'Activity missing receiver')
 await openPanel();window.setActivity('hidden');await wait(()=>fixture.listeners.length===0,'Activity retained subscription')
 window.setActivity('visible');await wait(()=>fixture.listeners.length===1&&button('结束接收'),'Activity did not resume')
 ok(fixture.active&&fixture.id===activeId,'Activity replaced transfer');button('结束接收').click()
 await wait(()=>!dialog()&&!indicator()&&!fixture.active,'idle stop failed')
 await openPanel();fixture.active=false;emit('stopped');await wait(()=>!dialog()&&!indicator(),'remote stop left expired QR')
 return {desktop:'passed',errors:fixture.errors}

}`
const phoneHTML = (await readFile(path.join(root,'backend-src/mobile_transfer_page.html'),'utf8')).replaceAll('{{TOKEN}}','token').replaceAll('{{MAX_MB}}','2048').replaceAll('{{DEST}}','采集箱')
await writeFile(path.join(temp,'phone.html'),phoneHTML)
const phoneTests = `async()=>{
 const ok=(v,m)=>{if(!v)throw new Error(m)}
 ok(!document.getElementById('input').hasAttribute('accept'),'file picker still restricts file types');
 const picked=[]
 for(const id of ['input','album','camera'])document.getElementById(id).click=()=>picked.push(id)
 const sources=document.getElementById('sources'),pick=document.getElementById('pick')
 pick.click();ok(sources.open&&!picked.length,'first tap launched native picker')
 document.getElementById('cancel-pick').click();ok(!sources.open&&!picked.length,'cancel opened picker')
 for(const id of ['album','input','camera']){
   pick.click();sources.querySelector('[data-picker="'+id+'"]').click()
   ok(!sources.open&&picked.at(-1)===id,'wrong picker for '+id)
 }
 ok(document.getElementById('album').accept==='image/*,video/*'&&document.getElementById('album').multiple,'album does not accept photos and videos')
 ok(document.getElementById('camera').getAttribute('capture')==='environment','camera did not request capture')
 let release;const batches=[],uploads=[]
 window.fetch=(_url,options)=>{batches.push(JSON.parse(options.body));return new Promise(r=>{release=()=>r({ok:true,json:async()=>({items:batches.at(-1).files.map(x=>({...x,status:'waiting'}))})})})}
 window.XMLHttpRequest=class {constructor(){this.upload={};uploads.push(this)}open(_method,url){this.url=url}setRequestHeader(){}send(file){this.file=file}}
 addFiles([new File(['one'],'notes.txt',{type:'text/plain'}),new File(['two'],'archive.zip',{type:'application/zip'}),new File(['three'],'README',{type:''})])
 ok(batches.length===1&&batches[0].files.length===3,'whole waiting queue was not registered together');ok(uploads.length===0,'uploads began before batch acknowledgement');ok(JSON.stringify(batches[0].files.map(x=>x.name))===JSON.stringify(['notes.txt','archive.zip','README']),'file names changed')
 release();await new Promise(r=>setTimeout(r,20));ok(uploads.length===2,'two upload slots not started');ok(queue[2].state==='waiting','third item was not queued')
 uploads[0].status=500;uploads[0].responseText=JSON.stringify({error:'retry'});uploads[0].onload();ok(uploads.length===3,'waiting third file did not start');ok(queue[0].state==='failed','failed file lost retry state')
 document.querySelector('#row-1 .retry').click();uploads[1].status=200;uploads[1].responseText=JSON.stringify({ok:true});uploads[1].onload();ok(uploads.length===4&&uploads[3].url===uploads[0].url,'retry did not keep file identity');ok(batches.length===1,'retry registered another file')
 return {phone:'passed'}
}`
const main = `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(path.join(temp,'profile'))});app.setPath('temp',${JSON.stringify(temp)});app.disableHardwareAcceleration();app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1441,height:901,webPreferences:{contextIsolation:true}});try{await win.loadFile(${JSON.stringify(path.join(temp,'index.html'))});console.log(JSON.stringify(await win.webContents.executeJavaScript('('+${JSON.stringify(browserTests)}+')()')));await win.loadFile(${JSON.stringify(path.join(temp,'phone.html'))});console.log(JSON.stringify(await win.webContents.executeJavaScript('('+${JSON.stringify(phoneTests)}+')()')));win.destroy();app.exit(0)}catch(error){console.error(error.stack);win.destroy();app.exit(1)}})`
await writeFile(path.join(temp,'main.cjs'),main)
const env={...process.env,TMP:temp,TEMP:temp};delete env.ELECTRON_RUN_AS_NODE
const child=spawn(createRequire(new URL('../package.json',import.meta.url))('electron'),[path.join(temp,'main.cjs')],{cwd:root,env,windowsHide:true,stdio:'pipe'})
let output='';child.stdout.on('data',chunk=>{output+=chunk;process.stdout.write(chunk)});child.stderr.on('data',chunk=>process.stderr.write(chunk))
const timeout=setTimeout(()=>child.kill(),45000)
const code=await new Promise(resolve=>child.on('exit',resolve));clearTimeout(timeout)
assert.equal(code,0,'Electron UI checks failed')
assert.match(output,/"desktop":"passed"/);assert.match(output,/"phone":"passed"/)
