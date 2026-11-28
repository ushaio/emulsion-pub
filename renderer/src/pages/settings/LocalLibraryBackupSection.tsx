// 系统设置 · 资源库 · 本地资源库：数据库备份
// 这块原本是资源库顶栏的一颗「数据库备份」按钮 + 独立弹窗（features/library/local/dialogs/
// LocalLibraryBackupDialog）。备份是低频维护动作，和「修复缩略图」「存储占用」同一性质，
// 因此搬进设置页并改成内嵌面板：设置页本身可滚动，不必再套一层弹窗。
// 只做一件事——列出 .mo-gallery 下的数据库快照，可手动备份 / 恢复 / 删除；恢复的确认
// 交给设置页统一的 SimpleDeleteDialog（它 portal 到 body，不受卡片 backdrop-blur 影响）。

import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DatabaseBackup, Loader2, RotateCcw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { t } from '@/lib/i18n'
import { formatBytes } from '@/lib/utils'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { localLibraryApi, parseLocalLibraryError } from '@/features/library/local/api'
import type { BackupInfo, BackupOverview } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import { usePreferences } from '@/store/preferences'
import { Skeleton } from '@/components/admin/Skeleton'
import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { btnOutline, Section } from './shared'

type BackupOperation = 'create' | 'restore' | 'delete' | null

/** 快照的来源：手动、每日自动、升级前、恢复前自动留的那一份。 */
function backupKindLabel(kind: string, copy: LocalLibraryCopy) {
  if (kind === 'daily') return copy.backupKindDaily
  if (kind === 'upgrade') return copy.backupKindUpgrade
  if (kind === 'pre-restore') return copy.backupKindPreRestore
  return copy.backupKindManual
}

/** 版本 / 库结构版本 / 资源数，缺哪项就省哪项，不留「· · 」。 */
function backupMetaLine(backup: BackupInfo, copy: LocalLibraryCopy) {
  return [
    backup.appVersion ? `v${backup.appVersion}` : '',
    backup.schemaVersion ? `${copy.backupMetaSchema} ${backup.schemaVersion}` : '',
    backup.assetCount ? copy.backupMetaAssets.replace('{count}', backup.assetCount.toLocaleString()) : '',
  ].filter(Boolean).join(' · ')
}

export function LocalLibraryBackupSection({ copy }: { copy: LocalLibraryCopy }) {
  const language = usePreferences((state) => state.language)
  const [overview, setOverview] = useState<BackupOverview>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [operation, setOperation] = useState<BackupOperation>(null)
  const [restoreTarget, setRestoreTarget] = useState<BackupInfo>()
  const [deleteTarget, setDeleteTarget] = useState<BackupInfo>()

  const busy = operation !== null

  // 未打开资源库时后端会直接报错（BackupOverview 需要当前 session），这里把错误原文
  // 留在面板里，和「存储占用」的未打开态长得一样，而不是弹 toast 打断人。
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const next = await localLibraryApi.backups()
      setOverview(next)
      setError('')
    } catch (cause) {
      setOverview(undefined)
      setError(parseLocalLibraryError(cause).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useCachedPageEffect(() => { void load() }, [load])

  // 三个动作都返回布尔给确认弹窗：成功才关窗，失败让人看着错误决定下一步。
  const create = async () => {
    if (busy) return false
    setOperation('create')
    try {
      await localLibraryApi.createBackup()
      toast.success(copy.backupCreated)
      await load()
      return true
    } catch (cause) {
      toast.error(parseLocalLibraryError(cause).message)
      return false
    } finally {
      setOperation(null)
    }
  }

  const restore = async (id: string) => {
    if (busy) return false
    setOperation('restore')
    try {
      await localLibraryApi.restoreBackup(id)
      toast.success(copy.backupRestored)
      await load()
      return true
    } catch (cause) {
      toast.error(parseLocalLibraryError(cause).message)
      return false
    } finally {
      setOperation(null)
    }
  }

  const remove = async (id: string) => {
    if (busy) return false
    setOperation('delete')
    try {
      await localLibraryApi.deleteBackup(id)
      toast.success(copy.backupDeleted)
      await load()
      return true
    } catch (cause) {
      toast.error(parseLocalLibraryError(cause).message)
      return false
    } finally {
      setOperation(null)
    }
  }

  const backups = overview?.backups ?? []

  return (
    <Section
      title={copy.databaseBackups}
      description="在资源库 .mo-gallery 目录保存数据库快照；升级或批量整理前留一份，随时可以回滚。"
      action={
        <Button variant="outline" size="sm"
          type="button"
          disabled={busy || loading || !overview}
          onClick={() => void create()}
          className={`${btnOutline} shrink-0`}
          title={overview ? copy.backupNow : '打开本地资源库后可备份'}
        >
          {operation === 'create' ? <Loader2 size={13} className="animate-spin" /> : <DatabaseBackup size={13} />}
          {operation === 'create' ? copy.backingUp : copy.backupNow}
        </Button>
      }
    >
      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-12 w-full rounded-md" />
          <Skeleton className="h-12 w-full rounded-md" />
        </div>
      ) : error || !overview ? (
        <div className="rounded-lg border border-dashed py-8 text-center" style={{ borderColor: 'var(--border)' }}>
          <p className="text-xs font-medium text-foreground">未打开本地资源库</p>
          <p className="mt-1 text-[11px] text-muted-foreground">{error || '打开任意本地资源库后可管理数据库备份。'}</p>
        </div>
      ) : backups.length === 0 ? (
        <div className="rounded-lg border border-dashed py-8 text-center" style={{ borderColor: 'var(--border)' }}>
          <p className="text-xs font-medium text-foreground">{copy.noBackups}</p>
          <p className="mt-1 truncate text-[11px] text-muted-foreground" title={overview.libraryRoot}>{overview.libraryName} · {overview.libraryRoot}</p>
        </div>
      ) : (
        // 高度封顶、列表自己在框内滚动：备份是每天自动留一份的（每日备份会一直攒），
        // 直接平铺会把设置页越撑越长，后面几节的入口被推到很远。行高约 56~64px，
        // 300px 正好露出四行多一点，滚动条的「还有更多」本身也是提示。
        <ScrollArea className="max-h-[300px]" contentClassName="pr-1">
          <div className="divide-y divide-border/40">
            {backups.map((backup) => {
              const metaLine = backupMetaLine(backup, copy)
              return (
                <div key={backup.id} className="flex items-center gap-3 py-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md" style={{ backgroundColor: 'var(--muted)' }}>
                    <DatabaseBackup size={15} style={{ color: 'var(--muted-foreground)' }} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium">{backupKindLabel(backup.kind, copy)}</p>
                    <p className="mt-0.5 text-[10px] leading-4" style={{ color: 'var(--muted-foreground)' }}>
                      {new Date(backup.createdAt).toLocaleString()} · {formatBytes(backup.sizeBytes)}
                    </p>
                    {metaLine && <p className="mt-0.5 text-[10px] leading-4" style={{ color: 'var(--muted-foreground)' }}>{metaLine}</p>}
                    {backup.note && <p className="mt-0.5 truncate text-[11px]" title={backup.note}>{backup.note}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button variant="outline" size="sm"
                      type="button"
                      disabled={busy}
                      onClick={() => { setRestoreTarget(backup); setDeleteTarget(undefined) }}
                      className={`${btnOutline} shrink-0`}
                    >
                      <RotateCcw size={12} />
                      {copy.restoreBackup}
                    </Button>
                    <Button variant="outline" size="sm"
                      type="button"
                      aria-label={copy.backupDelete}
                      title={copy.backupDelete}
                      disabled={busy}
                      onClick={() => { setDeleteTarget(backup); setRestoreTarget(undefined) }}
                      className="flex items-center justify-center rounded-md border p-1.5 text-muted-foreground transition hover:border-destructive hover:text-destructive disabled:opacity-50"
                    >
                      <Trash2 size={12} />
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        </ScrollArea>
      )}

      <SimpleDeleteDialog
        isOpen={restoreTarget != null}
        title={copy.restoreBackupTitle}
        message={`${copy.restoreBackupBody} ${copy.backupRestoreWarning}`}
        confirmLabel={copy.restoreBackup}
        pendingLabel={copy.restoringBackup}
        confirmIcon="refresh"
        confirmVariant="primary"
        onConfirm={async () => {
          if (!restoreTarget) return
          if (await restore(restoreTarget.id)) setRestoreTarget(undefined)
        }}
        onCancel={() => setRestoreTarget(undefined)}
        t={(key) => t(key, language)}
      />

      <SimpleDeleteDialog
        isOpen={deleteTarget != null}
        title={copy.backupDeleteTitle}
        message={copy.backupDeleteBody}
        confirmLabel={copy.backupDelete}
        pendingLabel={copy.backupDeleting}
        onConfirm={async () => {
          if (!deleteTarget) return
          if (await remove(deleteTarget.id)) setDeleteTarget(undefined)
        }}
        onCancel={() => setDeleteTarget(undefined)}
        t={(key) => t(key, language)}
      />
    </Section>
  )
}
