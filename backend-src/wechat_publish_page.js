function inspectWechatPublication(draftID, step, groupSend) {
  const url = new URL(location.href)
  const result = { pagePath: url.pathname }
  if (url.origin !== 'https://mp.weixin.qq.com') return JSON.stringify(result)
  if (!draftID) return JSON.stringify({ ...result, official: true })
  if (url.pathname !== '/cgi-bin/appmsg' || url.searchParams.get('appmsgid') !== draftID) return JSON.stringify(result)

  const shown = element => {
    if (!element || element.getClientRects().length === 0) return false
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return false
    return typeof element.checkVisibility !== 'function' ||
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  }
  const text = element => ((element && (element.innerText || element.textContent)) || '').replace(/\s+/g, ' ').trim()
  const visible = selector => Array.from(document.querySelectorAll(selector)).filter(shown)
  const lastVisible = selector => visible(selector).at(-1)
  const chrome = element => !element.closest('[contenteditable],#js_editor,.ProseMirror')
  const mark = (element, action) => {
    if (!element) return false
    const key = 'emulsion' + action
    const at = Number(element.dataset[key] || 0)
    if (at && Date.now() - at < 4000) return false
    element.dataset[key] = String(Date.now())
    return true
  }
  const press = (element, action) => {
    if (!element || !mark(element, action)) return false
    element.click()
    result.action = action
    return true
  }
  const readQr = root => {
    const images = Array.from(root.querySelectorAll('img,canvas')).filter(shown)
    const labeled = element => {
      if (element.closest('[id*="qr" i],[class*="qr" i]')) return true
      if (/二维码/.test(element.getAttribute('alt') || '')) return true
      return /safeqrcode|safe\/|showqrcode|qrcode|qr_code|qr-code/i.test(element.currentSrc || element.src || '')
    }
    const candidates = images.filter(labeled)
    if (!candidates.length) {
      for (const element of images) {
        const width = element instanceof HTMLCanvasElement ? element.width : element.naturalWidth
        const height = element instanceof HTMLCanvasElement ? element.height : element.naturalHeight
        if (width >= 100 && height >= 100 && width === height) candidates.push(element)
      }
    }
    for (const element of candidates) {
      if (element instanceof HTMLCanvasElement) {
        try {
          const png = element.toDataURL('image/png')
          if (png) return png
        } catch {}
        continue
      }
      if (!element.complete || !element.naturalWidth) continue
      const size = element.naturalWidth
      if (size !== element.naturalHeight || size < 21 || size > 2048) continue
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = Math.min(512, size)
      const context = canvas.getContext('2d', { willReadFrequently: true })
      context.fillStyle = 'white'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.imageSmoothingEnabled = false
      try {
        context.drawImage(element, 0, 0, canvas.width, canvas.height)
      } catch {
        continue
      }
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
      let dark = 0
      for (let index = 0; index < data.length; index += 4) {
        if (Math.max(data[index], data[index + 1], data[index + 2]) < 100) dark += 1
      }
      const total = canvas.width * canvas.height
      if (dark > total * 0.05 && dark < total * 0.9) return canvas.toDataURL('image/png')
    }
    return ''
  }

  const bar = document.querySelector('.js_bot_bar')
  const inBar = bar ? Array.from(bar.querySelectorAll('.mass_send,button,a,[role="button"]')) : []
  const dialogs = visible('.new_mass_send_dialog,.double_check_dialog,.weui-desktop-dialog,.weui-desktop-dialog__wrp,.dialog_wrp,[role="dialog"]')
  const inDialog = element => Boolean(element.closest('.new_mass_send_dialog,.double_check_dialog,.weui-desktop-dialog,.weui-desktop-dialog__wrp,.dialog_wrp,[role="dialog"]'))
  const holds = (element, selector) => Boolean(element.querySelector(selector))
  const sendButton =
    inBar.find(element => shown(element) && text(element) === '发表') ||
    visible('.mass_send').find(shown) ||
    visible('button,a,[role="button"],.weui-desktop-btn')
      .find(element => chrome(element) && !inDialog(element) && text(element) === '发表')
  const previewButton =
    inBar.find(element => shown(element) && text(element) === '预览') ||
    visible('button,a,[role="button"],.weui-desktop-btn')
      .find(element => chrome(element) && !inDialog(element) && text(element) === '预览')

  // 微信不同版本会把同一个弹窗渲染成 .new_mass_send_dialog / .weui-desktop-dialog / wrapper，
  // 所以按内容识别，不只认类名。
  const massDialog =
    dialogs.find(element => /群发通知/.test(text(element)) && holds(element, '.mass-send__td,input.weui-desktop-switch__input')) ||
    dialogs.find(element => /群发通知/.test(text(element)))
  const doubleDialog =
    dialogs.find(element => element.matches('.double_check_dialog')) ||
    dialogs.find(element => /继续发表/.test(text(element)) && holds(element, 'button'))
  const verifyDialog =
    dialogs.find(element => /微信验证|扫码验证|扫描.{0,8}二维码|管理员.{0,8}(?:扫码|验证)|请用微信扫码/.test(text(element)) && holds(element, 'img,canvas')) ||
    dialogs.find(element => /微信验证|扫码验证|扫描.{0,8}二维码|管理员.{0,8}(?:扫码|验证)|请用微信扫码/.test(text(element)))
  const genericDialog = dialogs.filter(element => element.matches('.weui-desktop-dialog')).at(-1)
  const hasDialog = dialogs.length > 0

  Object.assign(result, {
    official: true,
    publishReady: Boolean(sendButton) && !hasDialog,
    dialog: verifyDialog ? 'verification' : doubleDialog ? 'double_confirm' : massDialog ? 'group_send' : hasDialog ? 'unknown' : 'none',
    dialogText: text(verifyDialog || doubleDialog || massDialog || dialogs.at(-1)).slice(0, 1024),
  })
  if (step === 'ready') return JSON.stringify(result)
  if (step === 'start') {
    if (result.publishReady && press(sendButton, 'Send')) result.clicked = true
    return JSON.stringify(result)
  }
  if (step === 'preview') {
    if (previewButton && press(previewButton, 'Preview')) result.clicked = true
    return JSON.stringify(result)
  }
  if (step === 'preview-qr') {
    const previewDialog = dialogs.find(element =>
      /微信扫码预览|扫码后可将预览消息转发|扫描.{0,8}二维码预览/.test(text(element)))
    if (previewDialog) {
      result.dialog = 'preview'
      const image = previewDialog.querySelector('img.preview_qrcode_img')
      const source = image ? (image.currentSrc || image.src || '') : ''
      result.confirmationPng = source || readQr(previewDialog)
    }
    return JSON.stringify(result)
  }

  const notices = visible('[role="alert"],.weui-desktop-toast,.weui-desktop-toast__content,.weui-desktop-tips,.mass_send_success')
    .map(text)
  result.notice = notices.join(' | ').slice(0, 1024)
  if (notices.some(notice => /(?:已成功发表|发表成功|已发表成功|发布成功)/.test(notice))) {
    return JSON.stringify({ ...result, published: true })
  }
  const failure = notices.concat(
    verifyDialog ? [text(verifyDialog)] : [],
    massDialog ? [text(massDialog)] : [],
    doubleDialog ? [text(doubleDialog)] : [],
  ).find(notice =>
    /发表失败|发布失败|无发表权限|已达到发表上限|(?:请|必须|尚未|未)(?:先)?(?:选择|设置|上传|添加)封面|封面(?:图|图片)?不能为空|(?:二维码|确认码).{0,8}(?:过期|失效)/.test(notice))
  if (failure) return JSON.stringify({ ...result, failure })

  if (verifyDialog) {
    if (/已扫码|已扫描|扫码成功|扫描成功|已验证|验证通过/.test(text(verifyDialog))) result.scanned = true
    const png = readQr(verifyDialog)
    if (png) result.confirmationPng = png
    return JSON.stringify(result)
  }

  if (doubleDialog) {
    const footer = doubleDialog.querySelector('.weui-desktop-dialog__ft') || doubleDialog
    const primary = footer.querySelector('.weui-desktop-btn_primary') ||
      Array.from(footer.querySelectorAll('button')).find(button => /^(?:继续发表|确认发表|发表|确定)$/.test(text(button)))
    if (press(primary || footer.querySelector('button'), 'Continue')) result.clicked = true
    return JSON.stringify(result)
  }

  if (massDialog) {
    const section = massDialog.querySelector('.mass-send__td')
    if (section && /群发通知/.test(text(section)) && !section.querySelector('label.weui-desktop-switch')) {
      return JSON.stringify({ ...result, failure: '未能读取微信「群发通知」开关，已停止在发表前' })
    }
    const switchLabel = section && section.querySelector('label.weui-desktop-switch')
    const switchInput = section && section.querySelector('input.weui-desktop-switch__input')
    if (switchLabel && switchInput) {
      if (Boolean(switchInput.checked) !== Boolean(groupSend)) {
        const last = Number(section.dataset.emulsionSwitchAt || 0)
        const tries = Number(section.dataset.emulsionSwitchTries || 0)
        if (tries >= 12) return JSON.stringify({ ...result, failure: groupSend ? '未能开启微信「群发通知」开关' : '未能关闭微信「群发通知」开关，已停止在发表前' })
        if (!last || Date.now() - last >= 1500) {
          section.dataset.emulsionSwitchAt = String(Date.now())
          section.dataset.emulsionSwitchTries = String(tries + 1)
          switchLabel.click()
          result.action = groupSend ? 'GroupSendOn' : 'GroupSendOff'
        }
        return JSON.stringify(result)
      }
      delete section.dataset.emulsionSwitchAt
      delete section.dataset.emulsionSwitchTries
    }
    const footer = massDialog.querySelector('.weui-desktop-dialog__ft') || massDialog
    const primary = footer.querySelector('.weui-desktop-btn_primary') ||
      Array.from(footer.querySelectorAll('button')).find(button => /^(?:发表|确认发表|群发|确定)$/.test(text(button)))
    if (press(primary, 'MassSend')) result.clicked = true
    return JSON.stringify(result)
  }

  if (genericDialog && genericDialog !== verifyDialog) {
    if (/群发通知/.test(text(genericDialog))) {
      return JSON.stringify({ ...result, failure: '未能识别微信「群发通知」弹窗，已停止在发表前' })
    }
    const footer = genericDialog.querySelector('.weui-desktop-dialog__ft') || genericDialog
    const primary = footer.querySelector('.weui-desktop-btn_primary') ||
      Array.from(footer.querySelectorAll('button')).find(button => /^(?:发表|确认发表|继续发表|确定)$/.test(text(button)))
    if (press(primary, 'Confirm')) result.clicked = true
  }
  return JSON.stringify(result)
}
