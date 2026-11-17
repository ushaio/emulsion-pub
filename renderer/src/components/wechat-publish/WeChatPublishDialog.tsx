'use client'

import { useEffect } from 'react'
import { Loader2, QrCode, ShieldCheck } from 'lucide-react'

import { SetPlatformWindowVisible } from '@/../bindings/mo-gallery-desktop/app'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import {
  isTerminalPublishState,
  publishWindowKey,
  useWeChatPublish,
} from '@/store/wechat-publish'

/**
 * 「公众号发表」二维码弹窗（全应用唯一实例，挂在 `DesktopWindowFrame` 上）。
 *
 * 为什么需要它：公众号真正发表时平台会要求管理员用微信扫码确认 —— 以前这一步只能在
 * mp.weixin.qq.com 网页里做。现在 Go 侧（`app_wechat_publish.go`）在账号自己的 WebView2 里
 * 点发表、把弹出的二维码取出来（PNG data URL），这里放大显示，用户扫码即可，不必再去网页端。
 *
 * 和登录弹窗的差别：登录要嵌入**活网页**，这里只是一张二维码图片，所以是纯 DOM 弹窗；
 * 仍要在打开时把承载发表流程的原生网页窗口藏起来（它压在所有 HTML 之上，会把遮罩和弹窗盖住）。
 */

const FALLBACK_STATE_TEXT: Record<string, string> = {
  draft_created: '正在把你带到公众号后台…',
  publishing: '正在点「发表」，请稍候…',
  scanning: '请用微信扫一扫下方二维码，确认发表',
  published: '已发表成功',
  failed: '发表失败',
  canceled: '已取消发表',
  timeout: '等待发表结果超时',
}

export function WeChatPublishDialog() {
  const session = useWeChatPublish((state) => state.session)
  const accountName = useWeChatPublish((state) => state.accountName)
  const cancel = useWeChatPublish((state) => state.cancel)
  const sync = useWeChatPublish((state) => state.sync)
  const dismiss = useWeChatPublish((state) => state.dismiss)

  const terminal = isTerminalPublishState(session?.state)
  const succeeded = session?.state === 'published'
  const open = Boolean(session) && (!terminal || succeeded)

  const accountId = session?.accountId ?? ''
  const windowKey = accountId ? publishWindowKey(accountId) : ''

  // 原生网页窗口会盖住 HTML 弹窗：弹窗打开期间先藏起来（Go 侧抓二维码时也会再藏一次）。
  // 弹窗结束时若没成功发表，把它放回来，让用户能看到页面停在哪儿。
  useEffect(() => {
    if (!windowKey) return
    void SetPlatformWindowVisible(windowKey, false).catch(() => undefined)
    return () => {
      if (session && session.state !== 'published') {
        void SetPlatformWindowVisible(windowKey, true).catch(() => undefined)
      }
    }
    // 只在弹窗开合时切换，不跟随每次事件更新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, windowKey])

  // 兜底轮询：事件漏收时一秒半内也能纠正；顺便反复把原生网页窗口按住隐藏
  // （窗口是 Go 侧异步创建的，弹窗打开的第一帧它可能还没出现，出现后要立刻藏）。
  useEffect(() => {
    if (!open || terminal) return
    const holdHidden = () => {
      if (windowKey) void SetPlatformWindowVisible(windowKey, false).catch(() => undefined)
    }
    holdHidden()
    const timer = window.setInterval(() => {
      holdHidden()
      void sync()
    }, 1200)
    return () => window.clearInterval(timer)
  }, [open, terminal, sync, windowKey])

  // 成功时短暂停留报个成功，再自动收掉弹窗。
  useEffect(() => {
    if (!succeeded) return
    const timer = window.setTimeout(() => dismiss(), 1400)
    return () => window.clearTimeout(timer)
  }, [succeeded, dismiss])

  const title = accountName ? `发表到公众号 · ${accountName}` : '发表到公众号'

  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !terminal ? void cancel() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogTitle className="flex items-center gap-2">
          <ShieldCheck aria-hidden className="text-primary" />
          {title}
        </DialogTitle>

        <div className="flex flex-col items-center gap-3 py-2">
          {session?.qrImage ? (
            <div className="rounded-xl border border-border bg-white p-3 shadow-sm">
              <img
                src={session.qrImage}
                alt="公众号发表扫码确认二维码"
                className="size-56 object-contain"
              />
            </div>
          ) : succeeded ? (
            <div className="flex size-56 items-center justify-center rounded-xl border border-border bg-muted/40 text-primary">
              <ShieldCheck aria-hidden size={56} />
            </div>
          ) : (
            <div className="flex size-56 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-muted/30 text-muted-foreground">
              <QrCode aria-hidden size={40} />
              <span className="flex items-center gap-1.5 text-label-sm">
                <Loader2 className="animate-spin" aria-hidden size={14} />
                正在获取二维码…
              </span>
            </div>
          )}

          <p className="min-h-5 text-center text-ui text-muted-foreground">
            {session?.message || (session ? FALLBACK_STATE_TEXT[session.state] : '')}
          </p>
        </div>

        <div className="flex justify-end gap-2">
          {terminal ? (
            <Button size="sm" onClick={() => dismiss()}>
              关闭
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => void cancel()}>
              取消发表
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
