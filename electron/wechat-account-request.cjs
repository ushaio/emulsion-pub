const { pipeline } = require('node:stream')
const { net, session } = require('electron')

const origin = 'https://mp.weixin.qq.com'

function allowed(url, method) {
  if (url.origin !== origin || url.username || url.password) return false
  if (method === 'GET') {
    return url.pathname === '/' || url.pathname === '/cgi-bin/home' ||
      (url.pathname === '/cgi-bin/appmsgpublish' && url.searchParams.get('sub') === 'list')
  }
  if (method !== 'POST') return false
  return (url.pathname === '/cgi-bin/filetransfer' && url.searchParams.get('action') === 'upload_material') ||
    (url.pathname === '/cgi-bin/operate_appmsg' && ['create', 'update'].includes(url.searchParams.get('sub')))
}

function handleWechatAccountRequest(req, res, token, resolvePage) {
  const account = req.headers['x-wechat-account']
  const target = req.headers['x-wechat-target']
  if (req.headers.authorization !== 'Bearer ' + token) {
    res.writeHead(403).end()
    return
  }
  if (typeof account !== 'string' || !/^[\w-]+$/.test(account) || !URL.canParse(target) || !allowed(new URL(target), req.method)) {
    res.writeHead(400).end()
    return
  }
  const key = 'wechat_mp#' + account
  const partition = session.fromPartition('persist:platform-' + key)
  let url = target
  if (target === origin + '/' && req.method === 'GET') {
    const page = resolvePage(key)
    const address = page?.session === partition ? page.getURL() : ''
    const current = URL.canParse(address) ? new URL(address) : null
    if (current?.pathname === '/cgi-bin/home' && allowed(current, 'GET')) url = current.href
  }
  const upstream = net.request({
    session: partition, useSessionCookies: true, redirect: 'manual', method: req.method, url,
  })
  for (const name of ['content-type', 'accept', 'x-requested-with']) {
    if (req.headers[name]) upstream.setHeader(name, req.headers[name])
  }
  upstream.setHeader('Referer', origin + '/')
  if (req.method === 'POST') upstream.setHeader('Origin', origin)
  const fail = (status, reason) => {
    if (!res.headersSent && !res.destroyed) res.writeHead(status, { 'X-Wechat-Bridge-Error': reason }).end()
    else if (!res.writableEnded) res.destroy()
    upstream.abort()
  }
  upstream.on('redirect', (status, method, location) => {
    const url = new URL(location, target)
    res.setHeader('X-Wechat-Upstream-Status', status)
    res.setHeader('X-Wechat-Redirect-Path', url.pathname)
    if (req.method === 'GET' && url.origin === origin && url.pathname === '/cgi-bin/loginpage') return fail(401, 'login_required')
    if (req.method !== 'GET' || method !== 'GET' || !allowed(url, 'GET')) return fail(502, 'redirect_rejected')
    upstream.followRedirect()
  })
  upstream.on('response', response => {
    res.writeHead(response.statusCode, { 'Content-Type': 'application/octet-stream' })
    pipeline(response, res, () => {})
  })
  upstream.on('error', error => fail(502, String(error.code || 'network_error').replace(/[^A-Za-z0-9_-]/g, '')))
  res.on('close', () => { if (!res.writableEnded) upstream.abort() })
  req.on('error', () => upstream.abort())
  req.pipe(upstream)
}

module.exports = { handleWechatAccountRequest }

