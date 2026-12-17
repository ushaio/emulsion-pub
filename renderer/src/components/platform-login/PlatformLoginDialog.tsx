'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Globe, Loader2, X } from 'lucide-react'
import {
  HideAllPlatformWebViews,
  ListOpsPlatforms,
  PlacePlatformLoginWindow,
} from '@/../bindings/mo-gallery-desktop/app'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { isTerminalLoginState, usePlatformLogin } from '@/store/platform-login'

/**
 * 「绑定新账号」登录弹窗（全应用唯一实例，挂在 `DesktopWindowFrame` 上）。
 *
 * 为什么是这个形状：平台网页由 Go 侧 platformweb 承载在**独立原生表面**上（WebView2），
 * 它永远压在 HTML 之上，所以弹窗不能是纯 DOM。这里的做法是——弹窗卡片照常用 Radix Dialog
 * 画（遮罩、标题、状态、底部操作都在 HTML 里），中间留一块空白「洞」；Go 侧把那个无边框、
 * 不进任务栏、拥有者是主窗口的原生网页窗口精确摆进洞里（`PlacePlatformLoginWindow`）。
 * 于是用户看到的是一个完整的应用内弹窗，而不是「又弹了个窗」。
 *
 * 打开时还会 `HideAllPlatformWebViews()`：内嵌的平台网页同为原生表面，不先让位就会盖住遮罩。
 */

/**
 * 只有在 Go 侧没给 message 时才用的兜底文案。
 * 正常路径下状态行显示 `session.message`——那是按平台下发的（微信系「请用微信扫一扫…」、
 * 小红书「请用手机号验证码或扫码登录」、Instagram/X「请用账号密码登录」…），
 * 见 Go 侧 `platformLoginAdapter.LoginHint`。这里绝不能写死「等待扫码登录」：
 * 账号密码类平台根本没有二维码可扫。
 */
const FALLBACK_STATE_TEXT: Record<string, string> = {
  pending: '正在打开登录页…',
  scanning: '请在网页里完成登录',
  confirming: '请确认账号信息',
  success: '登录成功',
  failed: '登录失败',
  canceled: '已取消',
  timeout: '登录超时',
}

export function PlatformLoginDialog() {
  const session = usePlatformLogin((state) => state.session)
  const cancel = usePlatformLogin((state) => state.cancel)
  const sync = usePlatformLogin((state) => state.sync)
  const confirm = usePlatformLogin((state) => state.confirm)
  const dismiss = usePlatformLogin((state) => state.dismiss)

  const holeRef = useRef<HTMLDivElement | null>(null)
  const [platformNames, setPlatformNames] = useState<Record<string, string>>({})
  const [confirmName, setConfirmName] = useState('')
  const [confirmHandle, setConfirmHandle] = useState('')
  const [confirmError, setConfirmError] = useState('')
  const [confirmBusy, setConfirmBusy] = useState(false)

  const open = Boolean(session) && !isTerminalLoginState(session?.state)
  const confirming = session?.state === 'confirming'
  const showLoginWeb = Boolean(session) && (session?.state === 'pending' || session?.state === 'scanning')
  const platformTitle = useMemo(() => {
    const slug = session?.platform ?? ''
    return platformNames[slug] || slug
  }, [platformNames, session?.platform])

  // 平台中文名走 Go 侧平台目录，不在前端再抄一份平台知识。
  useEffect(() => {
    if (!open || Object.keys(platformNames).length > 0) return
    void ListOpsPlatforms()
      .then((list) => {
        const map: Record<string, string> = {}
        for (const item of list ?? []) map[item.slug] = item.name
        setPlatformNames(map)
      })
      .catch(() => undefined)
  }, [open, platformNames])

  // 内嵌网页是原生子窗口，会盖住遮罩与卡片：弹窗期间先让位（关闭后由各 pane 自己恢复）。
  useEffect(() => {
    if (!showLoginWeb) return
    HideAllPlatformWebViews()
  }, [showLoginWeb])

  // 兜底轮询：事件漏收时一秒半内也能纠正；本地 IPC，代价可忽略。
  useEffect(() => {
    if (!open) return
    const timer = window.setInterval(() => void sync(), 1500)
    return () => window.clearInterval(timer)
  }, [open, sync])

  // 把原生网页摆进「洞」里：洞的位置/尺寸一变就重摆（窗口缩放、卡片布局、状态行换行）。
  const place = useCallback(() => {
    const element = holeRef.current
    const sessionId = session?.sessionId
    if (!element || !sessionId) return
    const rect = element.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return
    void PlacePlatformLoginWindow(
      sessionId,
      Math.round(rect.left),
      Math.round(rect.top),
      Math.round(rect.width),
      Math.round(rect.height),
      window.devicePixelRatio || 1,
    ).catch(() => undefined)
  }, [session?.sessionId])

  useEffect(() => {
    if (!showLoginWeb) return
    let raf = 0
    const schedule = () => {
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(place)
    }
    const observer = new ResizeObserver(schedule)
    if (holeRef.current) observer.observe(holeRef.current)
    window.addEventListener('resize', schedule)
    // 拖动窗口不会触发 resize，用低频重摆兜住（与内嵌网页面板同一套做法）。
    const timer = window.setInterval(schedule, 400)
    schedule()
    return () => {
      if (raf) cancelAnimationFrame(raf)
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      window.clearInterval(timer)
    }
  }, [showLoginWeb, place])

  useEffect(() => {
    if (!confirming) return
    setConfirmName(session?.name ?? '')
    setConfirmHandle(session?.handle ?? '')
    setConfirmError('')
    setConfirmBusy(false)
    // 只在进入确认态（或换了一次会话）时用识别资料初始化表单，不能覆盖用户正在改的输入。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirming, session?.sessionId])

  const handleConfirm = useCallback(async () => {
    if (confirmBusy) return
    if (!confirmName.trim()) {
      setConfirmError('请填写账号名称')
      return
    }
    setConfirmBusy(true)
    setConfirmError('')
    try {
      await confirm(confirmName, confirmHandle)
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : String(err))
      setConfirmBusy(false)
    }
  }, [confirm, confirmBusy, confirmHandle, confirmName])

  // 终态：原生网页已在 Go 侧关掉，这里立刻收掉弹窗（等待方在 store 里已经结算）。
  useEffect(() => {
    if (!session || !isTerminalLoginState(session.state)) return
    const id = window.setTimeout(() => dismiss(), 0)
    return () => window.clearTimeout(id)
  }, [dismiss, session])

  // Go 侧的 message 是按平台下发的权威文案（含「正在读取账号资料」「窗口已关闭」这类过程信息），
  // 有就优先用它，没有才退回状态兜底文案。
  const status = session
    ? session.message || FALLBACK_STATE_TEXT[session.state] || ''
    : ''
  const working = session?.state === 'pending' || session?.state === 'scanning'

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) void cancel()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className={
          confirming
            ? 'flex w-[min(520px,92vw)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none'
            : 'flex h-[min(780px,86vh)] w-[min(1080px,92vw)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none'
        }
      >
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
          <Globe className="size-4 text-muted-foreground" aria-hidden />
          <DialogTitle>
            {confirming
              ? platformTitle
                ? `${platformTitle} · 确认账号`
                : '确认创建账号'
              : platformTitle
                ? `${platformTitle} · 登录`
                : '登录平台账号'}
          </DialogTitle>
          <span className="ml-1 flex items-center gap-1.5 text-label-sm text-muted-foreground">
            {working ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            {status}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="ml-auto text-muted-foreground"
            onClick={() => void cancel()}
            aria-label="关闭登录弹窗"
          >
            <X />
          </Button>
        </header>

        {confirming ? (
          <form
            className="flex flex-col gap-4 px-4 py-4"
            onSubmit={(event) => {
              event.preventDefault()
              void handleConfirm()
            }}
          >
            <p className="text-caption leading-relaxed text-muted-foreground">
              登录已完成。请确认下面的账号信息，点击「确认创建」后才会创建账号。
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="platform-login-confirm-name">账号名称</Label>
              <Input
                id="platform-login-confirm-name"
                value={confirmName}
                onChange={(event) => {
                  setConfirmName(event.target.value)
                  if (confirmError) setConfirmError('')
                }}
                disabled={confirmBusy}
                autoFocus
                placeholder="社媒平台上的账号名称"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="platform-login-confirm-handle">账号 ID（可选）</Label>
              <Input
                id="platform-login-confirm-handle"
                value={confirmHandle}
                onChange={(event) => setConfirmHandle(event.target.value)}
                disabled={confirmBusy}
                placeholder="平台账号 ID"
              />
            </div>
            {confirmError ? (
              <p role="alert" className="text-caption text-destructive">
                {confirmError}
              </p>
            ) : null}
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" onClick={() => void cancel()} disabled={confirmBusy}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={confirmBusy}>
                {confirmBusy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                确认创建
              </Button>
            </div>
          </form>
        ) : (
          <>
            {/* 这块空白由原生网页窗口覆盖，见文件头的说明。 */}
            <div ref={holeRef} className="min-h-0 flex-1 bg-white" />

            <footer className="flex h-11 shrink-0 items-center gap-2 border-t bg-muted/30 px-4 text-label-sm text-muted-foreground">
              <span>登录后请确认账号信息；确认创建后才会写入账号列表，同平台可并存多个账号。</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="ml-auto"
                onClick={() => void cancel()}
              >
                取消
              </Button>
            </footer>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
