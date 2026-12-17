'use client'

import { useEffect, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { Check, CircleAlert, Clock3, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Spinner } from '@/components/ui/spinner'
import { EASE_OUT_EXPO } from '@/lib/ui/motion-presets'
import { webviewPartition, type WebviewElement } from '@/lib/desktop/webview-registry'
import { isTerminalPublishState, useWeChatPublish } from '@/store/wechat-publish'

function WeChatBackgroundPage({ accountId, sessionId }: { accountId: string; sessionId: string }) {
  const container = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = container.current
    if (!host) return
    const key = `wechat_mp#${accountId}/publish-${sessionId}`
    const guest = document.createElement('webview') as WebviewElement
    guest.setAttribute('partition', webviewPartition(key))
    guest.setAttribute('src', 'https://mp.weixin.qq.com/')
    guest.setAttribute('title', '微信公众平台发布确认')
    guest.className = 'flex h-full w-full'
    const register = () => {
      const id = guest.getWebContentsId?.()
      if (id) window.__EMULSION__?.pane?.registerGuest(id, key)
    }
    guest.addEventListener('dom-ready', register)
    host.appendChild(guest)
    return () => {
      guest.removeEventListener('dom-ready', register)
      guest.remove()
    }
  }, [accountId, sessionId])
  return <div ref={container} inert aria-hidden="true" style={{ position: 'fixed', right: '100%', top: 0, width: 1100, height: 820, visibility: 'hidden', pointerEvents: 'none' }} />
}

const publishStages = ['核对资料与账号', '准备图文草稿', '提交发布请求', '微信确认'] as const
const draftStages = ['核对资料与账号', '准备封面与正文', '保存到微信草稿箱'] as const

function PublishSteps({ labels, label, stage, complete, problem, message }: {
  labels: readonly string[]; label: string; stage: number; complete: boolean; problem: boolean; message: string
}) {
  const reduceMotion = useReducedMotion()
  return <ol aria-label={label} className="mx-auto mt-5 w-full max-w-64">
    {labels.map((step, index) => {
      const done = complete || index < stage
      const current = !complete && index === stage
      const state = done ? 'done' : current ? (problem ? 'problem' : 'current') : 'pending'
      return <motion.li
        key={step}
        aria-current={current ? 'step' : undefined}
        initial={reduceMotion ? false : { opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={reduceMotion ? { duration: 0 } : { duration: 0.22, delay: index * 0.045, ease: EASE_OUT_EXPO }}
        className="relative flex gap-3 pb-3 last:pb-0"
      >
        {index < labels.length - 1 && <>
          <span aria-hidden className="absolute bottom-0 left-[7px] top-4 w-px bg-border" />
          <motion.span
            aria-hidden
            className="absolute bottom-0 left-[7px] top-4 w-px origin-top bg-emerald-500/45"
            initial={false}
            animate={{ scaleY: done ? 1 : 0 }}
            transition={reduceMotion ? { duration: 0 } : { duration: 0.32, ease: EASE_OUT_EXPO }}
          />
        </>}
        <motion.span
          key={state}
          aria-hidden
          initial={reduceMotion ? false : { scale: 0.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 520, damping: 26, mass: 0.6 }}
          className={`relative mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border ${done
            ? 'border-transparent bg-emerald-600 text-white' : current
            ? problem ? 'border-amber-600 text-amber-700 dark:text-amber-400' : 'border-emerald-600 text-emerald-600'
            : 'border-border bg-background'}`}>
          {done ? <Check className="size-3" strokeWidth={3} /> : current && <span className="size-1.5 rounded-full bg-current" />}
          {current && !reduceMotion && <motion.span
            aria-hidden
            className={`absolute inset-0 rounded-full border ${problem ? 'border-amber-600/50 dark:border-amber-400/50' : 'border-emerald-600/50 dark:border-emerald-400/50'}`}
            initial={{ scale: 1, opacity: 0.6 }}
            animate={{ scale: 2, opacity: 0 }}
            transition={{ duration: 1.8, repeat: Infinity, ease: 'easeOut' }}
          />}
        </motion.span>
        <div className="min-w-0">
          <p className={`text-ui-sm transition-colors duration-300 ${current ? 'font-semibold' : done ? 'text-foreground' : 'text-muted-foreground'}`}>{step}</p>
          {current && <motion.p
            role={problem ? 'alert' : 'status'}
            aria-atomic="true"
            className="mt-1 break-words text-label leading-relaxed text-muted-foreground"
            initial={reduceMotion ? false : { opacity: 0, y: -2 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reduceMotion ? { duration: 0 } : { duration: 0.2, ease: EASE_OUT_EXPO }}
          >{message}</motion.p>}
        </div>
      </motion.li>
    })}
  </ol>
}

export function WeChatPublishDialog() {
  const { session, draftOnly, accountName, articleTitle, stopping, connectionError, editFields, continuePublish, cancel, sync, dismiss } = useWeChatPublish()
  const [publishingNext, setPublishingNext] = useState(false)
  const terminal = isTerminalPublishState(session?.state)
  const sessionId = session?.sessionId
  useEffect(() => {
    if (!sessionId || terminal) return
    const timer = window.setInterval(() => void sync(), 1200)
    return () => window.clearInterval(timer)
  }, [sessionId, terminal, sync])

  if (!session || session.state === 'canceled') return null
  const preview = session.preview === true
  const qr = !stopping && !connectionError && session.state === 'scanning' && session.confirmationPng
  const failed = session.state === 'failed' || session.state === 'timeout'
  const complete = session.state === 'published' || session.state === 'draft_saved'
  const savingDraft = draftOnly && !terminal
  const message = connectionError || (stopping && !terminal ? '正在停止本次等待…' : session.message)
  const resultLabel = draftOnly
    ? { failed: '保存失败', draft_saved: '草稿已保存' }[session.state as 'failed' | 'draft_saved']
    : preview
    ? { failed: '预览失败', timeout: '预览已失效' }[session.state as 'failed' | 'timeout']
    : { failed: '发布失败', timeout: '等待超时', published: '发布成功' }[session.state as 'failed' | 'timeout' | 'published']
  const close = () => { if (terminal) dismiss(); else if (!savingDraft && !stopping) void cancel() }
  const startPublish = async () => {
    const next = continuePublish
    if (!next || publishingNext) return
    setPublishingNext(true)
    try {
      if (!terminal) await cancel()
      const state = useWeChatPublish.getState().session?.state
      if (state && !isTerminalPublishState(state)) return
      dismiss()
      next()
    } finally {
      setPublishingNext(false)
    }
  }
  return (
    <>
      {sessionId && !terminal && <WeChatBackgroundPage key={sessionId} accountId={session.accountId} sessionId={sessionId} />}
      <Dialog open onOpenChange={open => { if (!open) close() }}>
        <DialogContent
          showCloseButton={!savingDraft}
          onEscapeKeyDown={event => { if (savingDraft) event.preventDefault() }}
          onInteractOutside={event => { if (savingDraft) event.preventDefault() }}
          className="flex max-h-[88vh] flex-col gap-0 p-0 sm:max-w-sm"
        >
          <DialogHeader className="gap-1.5 px-6 pt-5 pr-12">
            <DialogTitle className="break-words leading-snug">{articleTitle}</DialogTitle>
            <DialogDescription className="break-words text-label">
              {draftOnly ? '保存到公众号草稿箱' : preview ? '预览文章' : '发布至公众号'} · {accountName}
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="min-h-0 flex-auto" contentClassName="px-5 py-5">
            <div data-slot={draftOnly ? 'draft-save-status' : 'publish-qr-frame'} className={`mx-auto flex flex-col items-center justify-center overflow-hidden rounded-xl border ${draftOnly ? 'h-28 w-full max-w-64' : 'size-56'} ${qr ? 'bg-white' : 'bg-muted/30'}`}>
              {qr ? <img src={qr} alt={preview ? '本篇文章的微信预览二维码' : '本篇文章的微信发布确认码'} className="size-48 object-contain [image-rendering:pixelated]" />
                : <>
                  <div aria-hidden className={`grid size-12 place-items-center rounded-full ${failed || connectionError ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400' : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'}`}>
                    {session.state === 'timeout' ? <Clock3 className="size-6" /> : failed || connectionError ? <CircleAlert className="size-6" />
                      : complete ? <Check className="size-6" /> : <Spinner className="size-6 motion-reduce:animate-none" />}
                  </div>
                  <p role={draftOnly ? 'status' : undefined} className="mt-3 text-ui-sm font-medium">{resultLabel ?? (savingDraft ? '正在保存草稿' : connectionError ? '连接中断' : stopping ? '正在停止' : '等待微信处理')}</p>
                </>}
            </div>
            {preview ? (
              <p role={failed || connectionError ? 'alert' : 'status'} aria-atomic="true" className="mt-4 break-words text-center text-label leading-relaxed text-muted-foreground">{message}</p>
            ) : (
              <PublishSteps labels={draftOnly ? draftStages : publishStages} label={draftOnly ? '保存草稿进度' : '发布进度'} stage={session.stage} complete={complete} problem={failed || Boolean(connectionError)} message={message} />
            )}
          </ScrollArea>
          <DialogFooter className="border-t px-5 py-3">
            {!preview && failed && editFields && /封面|正文|标题|摘要|作者/.test(session.message) && <Button size="sm" onClick={() => { dismiss(); editFields() }}>补充资料</Button>}
            <Button size="sm" variant="outline" disabled={savingDraft || (!terminal && stopping)} onClick={close}>
              {terminal ? '关闭' : savingDraft ? '保存中…' : preview ? '关闭预览' : '停止等待'}
            </Button>
            {preview ? (
              <Button
                size="sm"
                className="gap-1.5"
                disabled={!continuePublish || publishingNext || (!terminal && stopping)}
                aria-busy={publishingNext}
                onClick={() => void startPublish()}
              >
                {publishingNext ? <Spinner className="motion-reduce:animate-none" aria-label="处理中" /> : <Send aria-hidden />}
                {publishingNext ? '处理中…' : '发布'}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
