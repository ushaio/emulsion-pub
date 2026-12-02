const guests = new Map()

function isWechatPublishKey(key) {
  return /^wechat_mp#[^/]+\/publish-[a-zA-Z0-9]+$/.test(key)
}

function official(url) {
  return URL.canParse(url) && new URL(url).origin === 'https://mp.weixin.qq.com'
}

function registerWechatPublishGuest(key, guest) {
  if (guests.has(key) || !official(guest.getURL())) return
  guests.set(key, guest)
  guest.setBackgroundThrottling(false)
  guest.on('will-navigate', (event, url) => {
    if (!official(url)) event.preventDefault()
  })
  guest.on('will-redirect', (event, url, _inPlace, mainFrame) => {
    if (mainFrame && !official(url)) event.preventDefault()
  })
  guest.setWindowOpenHandler(() => ({ action: 'deny' }))
  guest.once('destroyed', () => guests.delete(key))
}

function getWechatPublishGuest(key) {
  const guest = guests.get(key)
  return guest && !guest.isDestroyed() && official(guest.getURL()) ? guest : null
}

module.exports = { isWechatPublishKey, registerWechatPublishGuest, getWechatPublishGuest }
