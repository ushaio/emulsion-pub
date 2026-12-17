function inspectWechatLogin() {
  const page = new URL(location.href)
  if (page.origin !== 'https://mp.weixin.qq.com') return JSON.stringify({ official: false, pagePath: page.pathname })
  const visible = element => element.getClientRects().length > 0 && element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  const notice = Array.from(document.querySelectorAll('p,span,div,h1,h2,h3,[role="alert"]'))
    .filter(element => element.childElementCount === 0 && visible(element))
    .map(element => (element.textContent || '').replace(/\s+/g, ' ').trim())
    .filter(text => text.length <= 160 && /扫码|扫描|二维码|验证|过期|失效|登录|确认/.test(text))
    .slice(0, 12).join(' | ')
  const qrPresent = Array.from(document.querySelectorAll('img,canvas')).some(element => visible(element) &&
    (element.closest('[id*="qr" i],[class*="qr" i]') || /qrcode|二维码/.test(element.getAttribute('alt') || element.getAttribute('src') || '')))
  return JSON.stringify({
    official: true, pagePath: page.pathname, notice, qrPresent,
    scanned: /已扫码|已扫描|扫码成功|扫描成功/.test(notice),
    expired: /(?:二维码|确认码).{0,8}(?:过期|失效)/.test(notice),
  })
}
