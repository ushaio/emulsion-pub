import { useLayoutEffect, useRef, useState } from 'react'
import { BookOpen, Download, Loader2, Printer, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'

import { t } from '@/lib/i18n'
import { collectLowResSlots, getSpreadPageNumbers, getTotalPageCount, hasCoverSpread, isSaddleStitchReady, MIN_PRINT_DPI } from '@/lib/zine/pdf/print'
import type { ZinePrintIssue } from '@/lib/zine/pdf/preflight'
import type { ZineProject } from '@/lib/zine/types'
import { usePreferences } from '@/store/preferences'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import type { PreparedZinePdf, ZinePdfVariant } from '@/components/zine/export/ZinePdfExporter'

interface ZineExportDialogProps {
  open: boolean
  project: ZineProject
  onClose: () => void
  initialVariant?: ZinePdfVariant
  onLocateIssue?: (spreadIndex: number, slotId: string) => void
}

const LOW_RES_LIST_LIMIT = 5

/**
 * 导出 PDF 弹窗。外壳改用 Nova 的 Dialog（Radix）：portal、遮罩、Escape、焦点陷阱
 * 都由 Radix 提供，原先手写的 createPortal + AnimatePresence + motion 已删除。
 * 导出进行中（exporting）时不允许关闭 —— Escape 与遮罩点击都会被拦下。
 */
export function ZineExportDialog({ open, project, onClose, initialVariant = 'print', onLocateIssue }: ZineExportDialogProps) {
  const { language } = usePreferences()
  const [variant, setVariant] = useState<ZinePdfVariant>(initialVariant)
  const [exporting, setExporting] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [prepared, setPrepared] = useState<{ project: ZineProject; variant: ZinePdfVariant; result: PreparedZinePdf } | null>(null)
  const current = useRef({ project, variant, open })
  const ready = prepared?.project === project && prepared.variant === variant ? prepared.result : null

  useLayoutEffect(() => {
    current.current = { project, variant, open }
    return () => { current.current = { ...current.current, open: false } }
  }, [project, variant, open])

  if (typeof document === 'undefined') return null

  const totalPages = getTotalPageCount(project)
  const saddleReady = isSaddleStitchReady(project)
  const coverExists = hasCoverSpread(project)
  const lowResSlots = collectLowResSlots(project)

  function describeSpread(spreadIndex: number) {
    const pages = getSpreadPageNumbers(project, spreadIndex)
    if (pages === 'cover') return `${t('admin.zine_back_cover', language)}/${t('admin.zine_front_cover', language)}`
    return `P${pages.left}-P${pages.right}`
  }

  function close() {
    setPrepared(null)
    onClose()
  }

  function issueLabel(issue: ZinePrintIssue) {
    const keys: Record<ZinePrintIssue['code'], string> = {
      resolution: issue.critical ? 'admin.zine_export_check_critical_resolution' : 'admin.zine_export_check_resolution',
      'empty-image': 'admin.zine_export_check_empty',
      'safe-margin': 'admin.zine_export_check_margin',
      bleed: 'admin.zine_export_check_bleed',
      'text-overflow': 'admin.zine_export_check_overflow',
      'text-layout': 'admin.zine_export_check_layout',
      'invalid-geometry': 'admin.zine_export_check_geometry',
    }
    return t(keys[issue.code], language)
  }

  async function handleExport() {
    if (exporting) return
    setExporting(true)
    setProgress(null)
    try {
      const { downloadZinePdf, prepareZinePdf } = await import('@/components/zine/export/ZinePdfExporter')
      const result = ready ?? await prepareZinePdf(project, { variant, onAssetProgress: (done, total) => setProgress({ done, total }) })
      if (!current.current.open || current.current.project !== project || current.current.variant !== variant) {
        toast.info(t('admin.zine_export_stale', language))
        return
      }
      if (!ready && result.issues.length > 0) {
        setPrepared({ project, variant, result })
        return
      }
      downloadZinePdf(result)
      toast.success(t('admin.zine_export_success', language))
      close()
    } catch (error) {
      console.error('PDF export failed', error)
      const detail = error instanceof Error && error.message ? `：${error.message}` : ''
      toast.error(`${t('admin.zine_export_failed', language)}${detail}`)
    } finally {
      setExporting(false)
      setProgress(null)
    }
  }

  const modes: Array<{ id: ZinePdfVariant; icon: typeof Printer; title: string; description: string }> = [
    { id: 'print', icon: Printer, title: t('admin.zine_export_mode_print', language), description: t('admin.zine_export_mode_print_desc', language) },
    { id: 'spread', icon: BookOpen, title: t('admin.zine_export_mode_spread', language), description: t('admin.zine_export_mode_spread_desc', language) },
  ]

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !exporting) close()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="z-[121] max-h-[90vh] w-full sm:max-w-md gap-0 overflow-y-auto rounded-xl border border-border bg-background p-6"
      >
        <DialogHeader className="mb-4 flex flex-row items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
            <Download size={18} className="text-primary" />
          </div>
          <div>
            <DialogTitle className="font-serif text-lg font-medium tracking-tight">{t('admin.zine_export_pdf', language)}</DialogTitle>
            <DialogDescription className="mt-1 text-[11px] tabular-nums">
              {t('admin.zine_page_total', language, { count: totalPages })}
            </DialogDescription>
          </div>
        </DialogHeader>

        <div className="space-y-2">
          {modes.map((mode) => {
            const active = variant === mode.id
            const Icon = mode.icon
            return (
              <Button
                key={mode.id}
                type="button"
                variant="ghost"
                aria-pressed={active}
                onClick={() => setVariant(mode.id)}
                disabled={exporting}
                className={cn(
                  'flex h-auto w-full items-start gap-3 whitespace-normal rounded-lg border p-3 text-left font-normal transition hover:border-primary hover:bg-transparent disabled:opacity-60',
                  active ? 'border-primary bg-accent ring-1 ring-primary' : 'border-border',
                )}
              >
                <Icon size={16} className={cn('mt-0.5 shrink-0', active ? 'text-primary' : 'text-muted-foreground')} />
                <span className="min-w-0">
                  <span className="block text-xs font-semibold">{mode.title}</span>
                  <span className="mt-0.5 block text-[11px] leading-relaxed text-muted-foreground">
                    {mode.description}
                  </span>
                </span>
              </Button>
            )
          })}
        </div>

        <div className="mt-3 space-y-2">
          {variant === 'print' && !saddleReady && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] leading-relaxed text-foreground">
              <TriangleAlert size={13} className="mt-0.5 shrink-0 text-amber-500" />
              {t('admin.zine_export_saddle_warning', language, { count: totalPages })}
            </div>
          )}

          {variant === 'print' && !coverExists && (
            <div className="rounded-lg border border-border p-2.5 text-[11px] leading-relaxed text-muted-foreground">
              {t('admin.zine_export_no_cover_hint', language)}
            </div>
          )}

          {!ready && lowResSlots.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] leading-relaxed">
              <TriangleAlert size={13} className="mt-0.5 shrink-0 text-amber-500" />
              <div className="min-w-0">
                <p className="font-medium">{t('admin.zine_export_low_res_title', language, { count: lowResSlots.length, min: MIN_PRINT_DPI })}</p>
                <ul className="mt-1 space-y-0.5 text-muted-foreground tabular-nums">
                  {lowResSlots.slice(0, LOW_RES_LIST_LIMIT).map((warning) => (
                    <li key={warning.slotId} className="truncate">
                      {describeSpread(warning.spreadIndex)} · {warning.assetFileName}（{warning.effectiveDpi} PPI）
                    </li>
                  ))}
                  {lowResSlots.length > LOW_RES_LIST_LIMIT && <li>…</li>}
                </ul>
              </div>
            </div>
          )}

          {ready && ready.issues.length > 0 && (
            <div role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-[11px] leading-relaxed">
              <p className="font-semibold">{t('admin.zine_export_preflight_title', language)}</p>
              <p className="mt-1 text-muted-foreground">
                {t(ready.blob ? 'admin.zine_export_preflight_hint' : 'admin.zine_export_preflight_errors', language)}
              </p>
              <ul className="mt-2 max-h-52 space-y-2 overflow-y-auto">
                {ready.issues.map((issue) => (
                  <li key={`${issue.spreadIndex}-${issue.slotId}-${issue.code}`}>
                    <span className={issue.critical || issue.severity === 'error' ? 'font-medium text-destructive' : 'font-medium'}>
                      {describeSpread(issue.spreadIndex)} · {issueLabel(issue)}
                    </span>
                    {(issue.detail || issue.effectiveDpi !== undefined) && (
                      <span className="block break-words text-muted-foreground">
                        {issue.detail}{issue.effectiveDpi !== undefined && ` (${issue.effectiveDpi} PPI)`}
                      </span>
                    )}
                    {onLocateIssue && <Button type="button" variant="link" size="xs" disabled={exporting} className="mt-1 h-auto justify-start p-0 text-primary underline underline-offset-2" onClick={() => {
                      close()
                      onLocateIssue(issue.spreadIndex, issue.slotId)
                    }}>{language === 'zh' ? '返回编辑此处' : 'Edit this item'}</Button>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {variant === 'print' && (
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {t('admin.zine_export_rgb_note', language)}
            </p>
          )}
        </div>

        <div className="mt-5 flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={close}
            disabled={exporting}
            className="flex-1 px-3 py-2 text-xs font-medium"
          >
            {t('common.cancel', language)}
          </Button>
          <Button
            type="button"
            onClick={() => void handleExport()}
            disabled={exporting || (ready !== null && !ready.blob)}
            className="flex flex-1 items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold disabled:cursor-wait"
          >
            {exporting ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
            {exporting
              ? progress
                ? t('admin.zine_export_progress', language, { done: progress.done, total: progress.total })
                : t('admin.zine_exporting', language)
              : t(ready ? 'admin.zine_export_reviewed_download' : 'admin.zine_export_confirm', language)}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
