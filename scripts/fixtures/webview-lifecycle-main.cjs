const { app, BrowserWindow, webContents } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const root = process.env.WEBVIEW_TEST_DIR
app.setPath('userData', path.join(root, 'profile'))
app.disableHardwareAcceleration()
const server = http.createServer((request, response) => {
  if (request.url.startsWith('/guest/')) {
    response.setHeader('Content-Type', 'text/html')
    response.end('<!doctype html><title>本地测试网页</title><input><div style="height:2400px">测试内容</div>')
    return
  }
  const file = path.join(root, 'dist', request.url.split('?')[0] === '/' ? 'index.html' : request.url.split('?')[0])
  if (!fs.existsSync(file)) { response.writeHead(404).end(); return }
  response.setHeader('Content-Type', file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html')
  response.end(fs.readFileSync(file))
})
const timeout = setTimeout(() => { console.error('Lifecycle test timeout'); app.exit(1) }, 45000)
app.whenReady().then(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const win = new BrowserWindow({ show: false, width: 1400, height: 900, webPreferences: { webviewTag: true, backgroundThrottling: false } })
  win.webContents.on('console-message', (_event, level, message) => { if (level >= 3) console.error(message) })
  await win.loadURL(`${base}/?base=${encodeURIComponent(base)}#/accounts?account=test`)
  const result = await win.webContents.executeJavaScript('window.runTest()')
  await new Promise(resolve => setTimeout(resolve, 100))
  if (result.ids.some(id => webContents.fromId(id))) throw Error('Closed guests still exist')
  console.log(JSON.stringify(result))
  clearTimeout(timeout); server.close(); app.quit()
}).catch(error => { console.error(error); clearTimeout(timeout); server.close(); app.exit(1) })
