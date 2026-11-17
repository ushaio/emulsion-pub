import { CheckCircle2, Database, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { LibraryUpgradeInfo } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import { releaseNotesFor } from '@/features/library/local/release-notes'

interface Props {
  copy: LocalLibraryCopy
  info: LibraryUpgradeInfo
  phase: 'confirm' | 'running' | 'completed' | 'failed'
  error?: string
  /** Position in a "upgrade all" run; a total of 0 or 1 means a single library. */
  progress?: { current: number; total: number }
  onStart: () => void
  onUpgradeAll: () => void
  onCancel: () => void
  onConfirm: () => void
}

function replaceVersion(copy: string, info: LibraryUpgradeInfo) {
  return copy.replace('{current}', String(info.currentVersion)).replace('{target}', String(info.targetVersion))
}

export function LocalLibraryUpgradeDialog({ copy, info, phase, error, progress, onStart, onUpgradeAll, onCancel, onConfirm }: Props) {
  const busy = phase === 'running'
  const completed = phase === 'completed'
  // What the user is actually getting, which is the upgrade target's notes
  // rather than the version they are leaving.
  const notes = releaseNotesFor(info.targetVersion)
  const batchTotal = progress?.total ?? 0
  const runningLabel = batchTotal > 1
    ? copy.upgradeStep.replace('{current}', String(progress?.current ?? 1)).replace('{total}', String(batchTotal))
    : copy.upgradeRunning

  return (
    // 弹窗壳交给 Nova Dialog：Escape / 点遮罩关闭由 Radix 负责，关不掉时的拦截留在 onCancel 里。
    <Dialog open onOpenChange={(next) => { if (!next) onCancel() }}>
      <DialogContent
        showCloseButton={false}
        aria-labelledby="local-library-upgrade-title"
        // 层级沿用原来的 z-[160]（放在 cn() 末尾压过 Dialog 默认的 z-50）。
        className="z-[160] flex max-h-[min(560px,calc(100vh-40px))] w-full sm:max-w-md flex-col gap-0 overflow-hidden rounded-xl border bg-background p-0 shadow-2xl"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex shrink-0 items-start gap-3 border-b p-5" style={{ borderColor: 'var(--border)' }}>
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary">
            {completed ? <CheckCircle2 size={18} className="text-emerald-500" /> : <Database size={17} />}
          </span>
          <div className="min-w-0 flex-1">
            <DialogTitle id="local-library-upgrade-title" className="font-sans text-sm font-semibold">{completed ? copy.upgradeDoneTitle : copy.upgradeTitle}</DialogTitle>
            <DialogDescription className="mt-2 text-xs leading-5 text-muted-foreground">{completed ? copy.upgradeDoneBody : copy.upgradeBody}</DialogDescription>
          </div>
          <DialogClose asChild>
            <Button variant="ghost" size="icon-sm" aria-label={copy.upgradeCancel} disabled={busy || completed}><X size={15} /></Button>
          </DialogClose>
        </div>

        {/* The only scrolling region, so the header and the buttons stay put. */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
          <div className="rounded-lg border bg-card px-3 py-2 text-xs" style={{ borderColor: 'var(--border)' }}>
            <div className="font-medium">{replaceVersion(copy.upgradeVersion, info)}</div>
            <div className="mt-1 truncate text-[10px] text-muted-foreground">{info.rootPath}</div>
          </div>
          {busy && <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 size={14} className="animate-spin" />{runningLabel}</div>}
          {phase === 'failed' && <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">{error || copy.upgradeFailed}</div>}

          {notes.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[10px] text-muted-foreground">
                <span>{copy.upgradeNotes}</span>
                <span>{copy.upgradeNotesVersion.replace('{version}', String(info.targetVersion))}</span>
              </div>
              <ul className="space-y-1.5 rounded-lg border bg-secondary px-3 py-2.5" style={{ borderColor: 'var(--border)' }}>
                {notes.map((note) => (
                  <li key={note} className="flex gap-2 text-[11px] leading-5">
                    <span className="mt-[7px] size-1 shrink-0 rounded-full bg-current opacity-40" />
                    <span className="min-w-0">{note}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="flex shrink-0 justify-end gap-2 border-t p-4" style={{ borderColor: 'var(--border)' }}>
          {!completed && <Button variant="outline" size="sm" disabled={busy} onClick={onCancel}>{copy.upgradeCancel}</Button>}
          {phase === 'confirm' || phase === 'failed' ? (
            <>
              <Button variant="outline" size="sm" title={copy.upgradeAllHint} onClick={onUpgradeAll}>{copy.upgradeAll}</Button>
              <Button size="sm" onClick={onStart}>{copy.upgradeStart}</Button>
            </>
          ) : completed ? (
            <Button size="sm" onClick={onConfirm}>{copy.upgradeConfirm}</Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
