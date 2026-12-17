import { useEffect, useMemo, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { usePreferences } from '@/store/preferences'
import type { useMobileTransfer } from '../useMobileTransfer'
import { AlertCircle, Check, ChevronRight, Clock3, Copy, Files, FolderOpen, Inbox, Link2, Loader2, RefreshCw, ScanLine, TriangleAlert, Wifi, X } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { FolderTreeSelect } from '@/features/library/local/workbench/FolderTreeSelect'
import { localLibraryApi } from '@/features/library/local/api'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import type { FolderItem, MobileTransferState } from '@/features/library/local/types'
import { getErrorMessage } from '@/pages/settings/shared'
import { toast } from 'sonner'

type Transfer = ReturnType<typeof useMobileTransfer>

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

function TransferQueue({ state, copy }: { state: MobileTransferState; copy: LocalLibraryCopy }) {
  return (
    <ScrollArea className="max-h-44 rounded-lg bg-muted/25" contentClassName="divide-y divide-border/60 px-3">
      {state.items.length === 0 ? (
        <p className="flex items-center justify-center gap-2 py-5 text-xs text-muted-foreground"><Inbox size={16} />{copy.mobileTransferEmpty}</p>
      ) : (
        state.items.slice().reverse().map(item => {
          const ok = item.status === 'imported'
          const dup = item.status === 'duplicate'
          const pending = item.status === 'waiting' || item.status === 'uploading' || item.status === 'importing'
          const status = ok ? copy.mobileTransferImported : dup ? copy.mobileTransferDuplicate : item.status === 'waiting' ? copy.mobileTransferQueued : item.status === 'uploading' ? copy.mobileTransferUploading : item.status === 'importing' ? copy.mobileTransferImporting : (item.error || copy.mobileTransferFailed)
          return (
            <div key={`${item.batchId}-${item.id}`} className="flex items-center gap-2.5 py-2">
              {ok ? <Check size={14} className="shrink-0 text-emerald-600 dark:text-emerald-400" /> : dup ? <Files size={14} className="shrink-0 text-muted-foreground" /> : pending ? <Loader2 size={14} className="shrink-0 motion-safe:animate-spin text-muted-foreground" /> : <X size={14} className="shrink-0 text-destructive" />}
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium" title={item.name}>{item.name}</p>
                <p className="truncate text-[11px] text-muted-foreground" title={status}>{status}</p>
              </div>
              <span className="shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
                {formatBytes(item.bytes)}<span className="block">{formatTime(item.receivedAt)}</span>
              </span>
            </div>
          )
        })
      )}
    </ScrollArea>
  )
}

export function MobileTransferIndicator({ transfer, copy }: { transfer: Transfer; copy: LocalLibraryCopy }) {
  const reducedMotion = useReducedMotion()
  const { state } = transfer
  if (!state || transfer.open) return null
  const transferring = state.items.some(item => item.status === 'uploading' || item.status === 'importing')
  return (
    <HoverCard>
      <HoverCardTrigger asChild>
        <Button type="button" size="icon-sm" variant="outline" aria-label={copy.mobileTransferTitle} onClick={() => void transfer.show()}>
          <motion.span className={transferring ? 'text-primary' : 'text-muted-foreground'}
            animate={{ opacity: transferring && !reducedMotion ? [1, 0.35, 1] : 1 }}
            transition={{ duration: 1.2, repeat: transferring && !reducedMotion ? Infinity : 0 }}>
            <Wifi size={16} />
          </motion.span>
        </Button>
      </HoverCardTrigger>
      <HoverCardContent align="end" className="w-72 space-y-2">
        <p className="font-medium">{copy.mobileTransferQueue}</p>
        <TransferQueue state={state} copy={copy} />
      </HoverCardContent>
    </HoverCard>
  )
}

function AutoCloseSetting({ state, copy, paused, onClose }: {
  state: MobileTransferState
  copy: LocalLibraryCopy
  paused: boolean
  onClose: () => void
}) {
  const seconds = usePreferences(s => s.mobileTransferAutoCloseSeconds)
  const setSeconds = usePreferences(s => s.setMobileTransferAutoCloseSeconds)
  const completed = state.pendingCount === 0 ? state.items.length : 0
  const completedAtOpen = useRef(completed)
  useEffect(() => {
    if (!seconds || paused || !completed || completed === completedAtOpen.current) return
    const timer = window.setTimeout(onClose, seconds * 1000)
    return () => window.clearTimeout(timer)
  }, [completed, seconds, paused, onClose])

  return (
    <div className="space-y-1.5">
      <span className="flex items-center gap-2 text-xs font-medium"><Clock3 size={14} className="text-muted-foreground" />{copy.mobileTransferAutoClose}</span>
      <SelectDropdown
        ariaLabel={copy.mobileTransferAutoClose}
        triggerClassName="h-8 px-2.5"
        value={String(seconds)}
        onChange={value => setSeconds(Number(value))}
        options={[30, 60, 300, 600, 0].map(value => ({
          value: String(value),
          label: value === 0 ? copy.mobileTransferNever : value < 60
            ? copy.mobileTransferSeconds.replace('{n}', String(value)) : copy.mobileTransferMinutes.replace('{n}', String(value / 60)),
        }))}
      />
    </div>
  )
}

export function MobileTransferDialog({ transfer, copy, folders, librarySessionId }: {
  transfer: Transfer
  copy: LocalLibraryCopy
  folders: FolderItem[]
  librarySessionId: string
}) {
  const { state, busy, error, stopping: closing, confirmStop: confirmClose } = transfer
  const [copied, setCopied] = useState(false)
  const [nicIndex, setNicIndex] = useState(0)
  const activeHost = state?.addresses[nicIndex] ?? state?.addresses[0]
  const qrValue = useMemo(() => transferUrlWithHost(state?.url ?? '', activeHost), [state?.url, activeHost])

  // 树里不重复出现「采集箱」：它在树顶以「默认收件箱」的根节点呈现，选中即落采集箱。
  const destinationFolders = useMemo(
    () => folders.filter(item => item.relativePath !== '采集箱'),
    [folders],
  )
  const destinationValue = state?.destination && state.destination !== '采集箱' ? state.destination : ''
  const libraryChanged = !!state && state.librarySessionId !== librarySessionId

  const changeDestination = async (next: string) => {
    const target = next || '采集箱'
    if (!state || libraryChanged || target === state.destination) return
    try {
      await localLibraryApi.setMobileTransferDestination(state.sessionId, target)
      await transfer.refresh()
    } catch (err) {
      toast.error(getErrorMessage(err))
    }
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
  const warningsText = state?.warnings.join('；') ?? ''

  let displayAddress = ''
  try {
    displayAddress = qrValue ? new URL(qrValue).host : ''
  } catch {
    displayAddress = qrValue
  }

  return (
    <Dialog open={transfer.open} onOpenChange={next => { if (!next && !confirmClose) transfer.hide() }}>
      <DialogContent layerZ={80} className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[37rem]">
        <DialogHeader icon={Wifi} className="shrink-0 items-center border-b px-5 py-4 pr-14">
          <DialogTitle>{copy.mobileTransferTitle}</DialogTitle>
          <DialogDescription className="text-xs">{copy.mobileTransferSameWifi}</DialogDescription>
        </DialogHeader>

        <ScrollArea className="min-h-0" contentClassName="grid gap-5 p-5">
          {busy && (
            <div role="status" className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 size={16} className="motion-safe:animate-spin" /> {copy.mobileTransferStarting}
            </div>
          )}

          {!busy && error && (
            <div className="flex min-w-0 items-center gap-3 rounded-lg bg-destructive/5 p-3 text-sm">
              <AlertCircle size={16} className="shrink-0 text-destructive" />
              <p className="min-w-0 flex-1 break-words">{error}</p>
              <Button type="button" size="sm" variant="outline" onClick={() => void transfer.show()}>
                <RefreshCw /> {copy.mobileTransferRetry}
              </Button>
            </div>
          )}

          {!busy && state?.active && (
            <>
              <div className="grid items-center gap-5 min-[540px]:grid-cols-[12rem_minmax(0,1fr)] min-[540px]:gap-6">
                <figure className="mx-auto flex w-48 flex-col items-center gap-2">
                  <div className="rounded-xl bg-white p-1 ring-1 ring-black/10">
                    <QRCodeSVG value={qrValue} size={168} level="M" marginSize={4} title={copy.mobileTransferScan} />
                  </div>
                  <figcaption className="flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
                    <ScanLine size={14} className="shrink-0" />{copy.mobileTransferScan}
                  </figcaption>
                </figure>

                <div className="grid min-w-0 gap-4">
                  <div className="grid min-w-0 gap-1.5">
                    <div className="flex items-center gap-2">
                      <span className="flex shrink-0 items-center gap-2 text-xs font-medium"><FolderOpen size={14} className="text-muted-foreground" />{copy.mobileTransferDestination}</span>
                      <span className="ml-auto truncate text-xs text-muted-foreground" title={copy.mobileTransferLibrary.replace('{name}', state.libraryName)}>{state.libraryName}</span>
                    </div>
                    <FolderTreeSelect
                      value={destinationValue}
                      folders={destinationFolders}
                      placeholder={copy.mobileTransferInbox}
                      searchPlaceholder={copy.folderSearchPlaceholder}
                      searchEmpty={copy.folderSearchEmpty}
                      emptyText={copy.mobileTransferNoFolders}
                      disabled={closing || libraryChanged}
                      ariaLabel={copy.mobileTransferDestination}
                      onChange={next => void changeDestination(next)}
                    />
                    {libraryChanged && <p className="text-xs text-muted-foreground">{copy.mobileTransferLibraryChanged}</p>}
                  </div>
                  <AutoCloseSetting state={state} copy={copy} paused={closing || confirmClose} onClose={transfer.hide} />
                  <div className="flex min-w-0 items-center gap-2 border-t pt-2">
                    <Link2 size={14} className="shrink-0 text-muted-foreground" />
                    <code className="min-w-0 flex-1 truncate text-xs tabular-nums text-muted-foreground" title={qrValue}>{displayAddress}</code>
                    <Button type="button" size="sm" variant="ghost" className="shrink-0 px-2 text-xs" onClick={() => void copyLink()}>
                      {copied ? <Check /> : <Copy />}{copied ? copy.mobileTransferCopied : copy.mobileTransferCopy}
                    </Button>
                  </div>
                </div>
              </div>

              {state.addresses.length > 1 ? (
                <details className="group rounded-lg border px-3 text-xs">
                  <summary className="flex cursor-pointer list-none items-center gap-2 py-2.5 font-medium focus-visible:outline-ring">
                    {warningsText ? <TriangleAlert size={14} className="shrink-0 text-amber-600 dark:text-amber-400" /> : <Wifi size={14} className="shrink-0" />}
                    <span className="shrink-0">{copy.mobileTransferNetwork}</span>
                    {warningsText && <span className="min-w-0 flex-1 truncate font-normal text-muted-foreground" title={warningsText}>{warningsText}</span>}
                    <ChevronRight size={14} className="ml-auto shrink-0 text-muted-foreground group-open:rotate-90" />
                  </summary>
                  <div className="grid gap-2 pb-3 text-muted-foreground">
                    <p>{copy.mobileTransferNicHint}</p>
                    <div className="flex flex-wrap gap-2">
                      {state.addresses.map((ip, index) => (
                        <Button key={ip} type="button" size="sm" variant={index === nicIndex ? 'secondary' : 'outline'}
                          className="gap-1.5 font-mono text-xs" aria-pressed={index === nicIndex} onClick={() => setNicIndex(index)}>
                          {index === nicIndex && <Check />}{ip}
                        </Button>
                      ))}
                    </div>
                  </div>
                </details>
              ) : warningsText && (
                <div className="flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs">
                  <TriangleAlert size={14} className="shrink-0 text-amber-600 dark:text-amber-400" />
                  <span className="shrink-0 font-medium">{copy.mobileTransferNetwork}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground" title={warningsText}>{warningsText}</span>
                </div>
              )}

              <section className="min-w-0 space-y-2 border-t pt-4">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="text-sm font-semibold">{copy.mobileTransferQueue}
                    {state.items.length > 0 && <span className="ml-2 font-normal tabular-nums text-muted-foreground">{state.items.length}</span>}
                  </h3>
                  {limitMb > 0 && <span className="text-xs text-muted-foreground">{copy.mobileTransferLimit.replace('{mb}', String(limitMb))}</span>}
                </div>
                <TransferQueue state={state} copy={copy} />
                {(imported > 0 || duplicate > 0 || failed > 0) && (
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground">
                    {imported > 0 && <span>{copy.mobileTransferImported} {imported}</span>}
                    {duplicate > 0 && <span>{copy.mobileTransferDuplicate} {duplicate}</span>}
                    {failed > 0 && <span className="text-destructive">{copy.mobileTransferFailed} {failed}</span>}
                  </div>
                )}
              </section>
            </>
          )}
        </ScrollArea>

        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t bg-muted/25 px-5 py-3">
          <p className="min-w-32 flex-1 text-xs text-muted-foreground">{copy.mobileTransferExpire}</p>
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={closing || !state?.active} onClick={() => void transfer.stop(false)}>{copy.mobileTransferStop}</Button>
            <Button type="button" size="sm" onClick={transfer.hide}>{copy.mobileTransferHide}</Button>
          </div>
        </div>
        <AlertDialog open={confirmClose} onOpenChange={next => { if (!next && !closing) transfer.cancelStop() }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{copy.mobileTransferCloseTitle}</AlertDialogTitle>
              <AlertDialogDescription>{copy.mobileTransferCloseBody.replace('{count}', String(state?.pendingCount ?? 0))}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={closing}>{copy.mobileTransferContinue}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" disabled={closing} onClick={event => { event.preventDefault(); void transfer.stop(true) }}>
                {copy.mobileTransferAbort}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}
