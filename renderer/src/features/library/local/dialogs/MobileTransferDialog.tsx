import { useEffect, useMemo, useRef, useState } from 'react'
import { Events } from '@wailsio/runtime'
import { AlertCircle, Check, Copy, Loader2, RefreshCw, Smartphone, TriangleAlert, X } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { FolderTreeSelect } from '@/features/library/local/workbench/FolderTreeSelect'
import { localLibraryApi } from '@/features/library/local/api'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import type { FolderItem, MobileTransferItem, MobileTransferState } from '@/features/library/local/types'
import { getErrorMessage } from '@/pages/settings/shared'
import { toast } from 'sonner'

function formatBytes(value: number): string {
  if (!value) return ''
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

function formatTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}

/** 把会话 url 的主机换成选中的网卡地址，端口与配对 token 保持不变。 */
function transferUrlWithHost(url: string, host: string | undefined): string {
  if (!url) return ''
  if (!host) return url
  try {
    const parsed = new URL(url)
    parsed.hostname = host
    return parsed.toString()
  } catch {
    return url
  }
}

/**
 * 局域网传图面板：打开即起接收服务，展示二维码与已接收列表，关闭即停掉服务。
 *
 * 二维码内容是后端返回的 url（http://<局域网IP>:<端口>/t/<一次性 token>/）。
 * 电脑开着代理时，默认路由往往被 TUN 虚拟网卡接管（如 Clash 的 198.18.0.1），
 * 手机连不上——后端已跳过这类地址；有多个真实网卡时这里再让用户手动切换。
 */
export function MobileTransferDialog({ open, copy, folders, onClose, onReceived }: {
  copy: LocalLibraryCopy
  open: boolean
  /** 资源库文件夹列表，用来选择接收落点。 */
  folders: FolderItem[]
  onClose: () => void
  /** 每收到一张就回调，让资源库刷新网格与计数。 */
  onReceived: () => void
}) {
  const [state, setState] = useState<MobileTransferState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [nicIndex, setNicIndex] = useState(0)
  // 回调放进 ref，避免父组件每次渲染换一个新函数时把 effect 重跑（会重开接收页）。
  const onReceivedRef = useRef(onReceived)
  onReceivedRef.current = onReceived

  const start = () => {
    setBusy(true)
    setError('')
    localLibraryApi.startMobileTransfer()
      .then(next => { setState(next); setNicIndex(0) })
      .catch(err => setError(getErrorMessage(err)))
      .finally(() => setBusy(false))
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setState(null)
    setBusy(true)
    setError('')
    localLibraryApi.startMobileTransfer()
      .then(next => {
        if (!cancelled) { setState(next); setNicIndex(0) }
      })
      .catch(err => {
        if (!cancelled) setError(getErrorMessage(err))
      })
      .finally(() => {
        if (!cancelled) setBusy(false)
      })

    const off = Events.On('mobile-transfer:event', (event) => {
      const payload = event.data as { type?: string; item?: MobileTransferItem } | undefined
      if (!payload || payload.type !== 'received' || !payload.item) return
      const item = payload.item
      setState(prev => {
        if (!prev) return prev
        if (prev.items.some(existing => existing.receivedAt === item.receivedAt && existing.name === item.name)) return prev
        return { ...prev, items: [...prev.items, item] }
      })
      onReceivedRef.current()
    })

    return () => {
      cancelled = true
      off()
      // 面板关闭 / 窗口销毁都停掉接收页：链接随即失效，不会留一个后台端口。
      void localLibraryApi.stopMobileTransfer().catch(() => {})
    }
  }, [open])

  const activeHost = state?.addresses[nicIndex] ?? state?.addresses[0]
  const qrValue = useMemo(() => transferUrlWithHost(state?.url ?? '', activeHost), [state?.url, activeHost])

  // 树里不重复出现「采集箱」：它在树顶以「默认收件箱」的根节点呈现，选中即落采集箱。
  const destinationFolders = useMemo(
    () => folders.filter(item => item.relativePath !== '采集箱'),
    [folders],
  )
  const destinationValue = state?.destination && state.destination !== '采集箱' ? state.destination : ''

  const changeDestination = async (next: string) => {
    const target = next || '采集箱'
    if (!state || target === state.destination) return
    const previous = state.destination
    setState(current => (current ? { ...current, destination: target } : current))
    try {
      await localLibraryApi.setMobileTransferDestination(target)
    } catch (err) {
      setState(current => (current ? { ...current, destination: previous } : current))
      toast.error(getErrorMessage(err))
    }
  }

  const close = () => {
    void localLibraryApi.stopMobileTransfer().catch(() => {})
    onClose()
  }

  const copyLink = async () => {
    if (!qrValue) return
    try {
      await navigator.clipboard.writeText(qrValue)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error(copy.mobileTransferCopy)
    }
  }

  const imported = state?.items.filter(item => item.status === 'imported').length ?? 0
  const duplicate = state?.items.filter(item => item.status === 'duplicate').length ?? 0
  const failed = state?.items.filter(item => item.status === 'failed').length ?? 0
  const limitMb = state ? Math.round(state.maxBytes / 1024 / 1024) : 0

  let displayAddress = ''
  try {
    displayAddress = qrValue ? new URL(qrValue).host : ''
  } catch {
    displayAddress = qrValue
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close() }}>
      <DialogContent aria-describedby={undefined} layerZ={80} className="flex max-h-[86vh] flex-col gap-3.5 sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Smartphone size={16} className="text-muted-foreground" />
            {copy.mobileTransferTitle}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-1.5">
          <Label className="text-[11px] font-medium">{copy.mobileTransferDestination}</Label>
          <FolderTreeSelect
            value={destinationValue}
            folders={destinationFolders}
            placeholder={copy.mobileTransferInbox}
            searchPlaceholder={copy.folderSearchPlaceholder}
            searchEmpty={copy.folderSearchEmpty}
            emptyText={copy.mobileTransferNoFolders}
            disabled={busy || !state?.active}
            ariaLabel={copy.mobileTransferDestination}
            onChange={(next) => void changeDestination(next)}
          />
        </div>

        {busy && (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
            <Loader2 className="animate-spin" /> {copy.mobileTransferWaiting}
          </div>
        )}

        {!busy && error && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="leading-5">{error}</p>
              <Button type="button" size="sm" variant="outline" className="mt-2 h-7 gap-1.5 text-[11px]" onClick={start}>
                <RefreshCw size={12} /> {copy.mobileTransferRetry}
              </Button>
            </div>
          </div>
        )}

        {!busy && state?.active && (
          <>
            <div className="flex flex-col items-center gap-1.5 rounded-xl border bg-secondary/30 px-4 py-3.5">
              <div className="rounded-lg bg-white p-1.5 shadow-sm">
                <QRCodeSVG value={qrValue} size={140} level="M" marginSize={0} />
              </div>
              <p className="text-[11px] text-muted-foreground">{copy.mobileTransferScan}</p>
            </div>

            {state.warnings.length > 0 && (
              <p className="flex items-start gap-1.5 text-[10px] leading-4 text-amber-600 dark:text-amber-400">
                <TriangleAlert size={12} className="mt-0.5 shrink-0" />
                <span className="min-w-0">{state.warnings.join('；')}</span>
              </p>
            )}

            <div className="space-y-1">
              <div className="flex items-center gap-1.5 rounded-lg border bg-background px-2 py-1">
                <span className="shrink-0 text-[10px] text-muted-foreground">{copy.mobileTransferAddress}</span>
                <code className="min-w-0 flex-1 truncate font-mono text-[11px]" title={qrValue}>{displayAddress}</code>
                <Button type="button" size="sm" variant="ghost" className="h-6 shrink-0 gap-1 px-1.5 text-[10px]" onClick={() => void copyLink()}>
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  {copied ? copy.mobileTransferCopied : copy.mobileTransferCopy}
                </Button>
              </div>
              <p className="px-1 text-[10px] leading-4 text-muted-foreground">{copy.mobileTransferPairingHint}</p>
            </div>

            {state.addresses.length > 1 && (
              <div className="space-y-1.5">
                <p className="text-[10px] text-muted-foreground">{copy.mobileTransferNicSwitch}</p>
                <div className="flex flex-wrap gap-1.5">
                  {state.addresses.map((ip, index) => (
                    <Button
                      key={ip}
                      type="button"
                      size="sm"
                      variant={index === nicIndex ? 'secondary' : 'outline'}
                      className="h-6 gap-1 px-2 font-mono text-[10px]"
                      aria-pressed={index === nicIndex}
                      onClick={() => setNicIndex(index)}
                    >
                      {ip}
                    </Button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between border-t pt-2.5 text-[10px] text-muted-foreground">
              <span>{copy.mobileTransferReceived.replace('{count}', String(state.items.length))}</span>
              {limitMb > 0 && <span>{copy.mobileTransferLimit.replace('{mb}', String(limitMb))}</span>}
            </div>

            <ScrollArea className="max-h-44 rounded-lg border" contentClassName="grid gap-1 p-1.5">
              {state.items.length === 0 ? (
                <p className="py-5 text-center text-[11px] text-muted-foreground">{copy.mobileTransferEmpty}</p>
              ) : (
                state.items.slice().reverse().map(item => {
                  const ok = item.status === 'imported'
                  const dup = item.status === 'duplicate'
                  return (
                    <div key={`${item.receivedAt}-${item.name}`} className="flex items-center gap-2 rounded-md px-1.5 py-1">
                      {ok ? <Check size={13} className="shrink-0 text-emerald-600" /> : dup ? <Check size={13} className="shrink-0 text-muted-foreground" /> : <X size={13} className="shrink-0 text-destructive" />}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[11px] font-medium" title={item.name}>{item.name}</p>
                        <p className="truncate text-[10px] text-muted-foreground">
                          {ok ? copy.mobileTransferImported : dup ? copy.mobileTransferDuplicate : (item.error || copy.mobileTransferFailed)}
                        </p>
                      </div>
                      <span className="shrink-0 text-[10px] text-muted-foreground">
                        {formatBytes(item.bytes)}{item.bytes ? ' · ' : ''}{formatTime(item.receivedAt)}
                      </span>
                    </div>
                  )
                })
              )}
            </ScrollArea>

            {(imported > 0 || duplicate > 0 || failed > 0) && (
              <p className="text-[10px] text-muted-foreground">
                {imported > 0 && `${copy.mobileTransferImported} ${imported}`}
                {duplicate > 0 && `　${copy.mobileTransferDuplicate} ${duplicate}`}
                {failed > 0 && `　${copy.mobileTransferFailed} ${failed}`}
              </p>
            )}
          </>
        )}

        <div className="flex items-center justify-between gap-3 border-t pt-2.5">
          <p className="min-w-0 text-[10px] leading-4 text-muted-foreground">{copy.mobileTransferExpire}</p>
          <Button type="button" size="sm" className="shrink-0" onClick={close}>{copy.mobileTransferStop}</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
