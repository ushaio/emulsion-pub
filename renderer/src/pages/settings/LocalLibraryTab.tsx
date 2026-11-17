// 系统设置 · 本地资源库
// 缩略图修复原本挂在资源库窗口底栏（LibraryStatusBar）的「修复」下拉里：整个动作区一排
// 按钮本来就挤，而这属于低频维护动作。这里把它收进设置页的「修复」分组，文案沿用资源库
// 那套 localLibraryCopy；每个动作各自成行（补缺失 / 全部重建 / 补充缺失 EXIF），不再套一层
// 选择弹窗（「全部重建」会先删光缩略图，故单独配一枚确认弹窗）。

import { useState, useCallback, useRef, useEffect } from 'react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { toast } from 'sonner'
import { t } from '@/lib/i18n'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { localLibraryApi, parseLocalLibraryError } from '@/features/library/local/api'
import { localLibraryCopy } from '@/features/library/local/copy'
import { usePreferences } from '@/store/preferences'
import {
  effectiveImportMode,
  shouldAskImportMode,
  type LocalLibraryImportMode,
  type LocalLibraryPreferences,
} from '@/features/library/local/types'
import { formatBytes } from '@/lib/utils'
import { Skeleton } from '@/components/admin/Skeleton'
import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import {GetLocalLibraryCacheStats} from '@/../bindings/mo-gallery-desktop/app'
import * as local_library from '@/../bindings/mo-gallery-desktop/local_library/models'
import {
  Loader2,
  HardDrive,
  RefreshCw,
  Database,
  Images,
  ChevronRight,
  MessageCircleQuestion,
  Image as ImageIcon,
  Wrench,
  Camera,
} from 'lucide-react'
import { getErrorMessage, btnOutline, Section, SettingRow, ProgressBar } from './shared'
import { LocalLibraryBackupSection } from './LocalLibraryBackupSection'
// ─── 本地资源库 ──────────────────────────────────────

type LocalLibraryCacheInfo = {
  loading: boolean
  stats: local_library.LocalLibraryCacheStats | null
  error: string | null
}

const IMPORT_MODE_LABELS: Record<LocalLibraryImportMode, string> = {
  copy: '复制到资源库',
  move: '移动到资源库',
}

export function useLocalLibraryCacheInfo() {
  const [cacheInfo, setCacheInfo] = useState<LocalLibraryCacheInfo>({ loading: true, stats: null, error: null })
  const requestIdRef = useRef(0)

  const refresh = useCallback(async () => {
    const requestId = ++requestIdRef.current
    setCacheInfo(prev => ({ ...prev, loading: true, error: null }))
    try {
      const stats = await GetLocalLibraryCacheStats()
      if (requestId !== requestIdRef.current) return
      setCacheInfo({ loading: false, stats, error: null })
    } catch (error: unknown) {
      if (requestId !== requestIdRef.current) return
      setCacheInfo({
        loading: false,
        stats: null,
        error: error instanceof Error ? error.message : '本地资源库不可用',
      })
    }
  }, [])

  useCachedPageEffect(() => { void refresh() }, [refresh])
  return { ...cacheInfo, refresh }
}

type LocalLibraryEntryInfo = {
  loading: boolean
  active: boolean
  /** 当前打开的库名与根目录（active 为 false 时为空）。 */
  name: string
  root: string
  /** 有值表示最近那个库需要用户手动升级，此时它并没有被打开。 */
  upgradeRoot: string
  error: string | null
}

/** 读一次入口态，供「本地资源库」卡片右侧标注当前打开的是哪个库。 */
function useLocalLibraryEntryInfo() {
  const [info, setInfo] = useState<LocalLibraryEntryInfo>({
    loading: true, active: false, name: '', root: '', upgradeRoot: '', error: null,
  })
  const requestIdRef = useRef(0)

  const refresh = useCallback(async () => {
    const requestId = ++requestIdRef.current
    setInfo(prev => ({ ...prev, loading: true }))
    try {
      const state = await localLibraryApi.entryState()
      if (requestId !== requestIdRef.current) return
      setInfo({
        loading: false,
        active: state.active,
        name: state.snapshot?.name ?? '',
        root: state.snapshot?.rootPath ?? '',
        upgradeRoot: state.upgrade?.rootPath ?? '',
        error: null,
      })
    } catch (error: unknown) {
      if (requestId !== requestIdRef.current) return
      setInfo({ loading: false, active: false, name: '', root: '', upgradeRoot: '', error: getErrorMessage(error) })
    }
  }, [])

  useCachedPageEffect(() => { void refresh() }, [refresh])
  return { ...info, refresh }
}

/** 卡片标题右侧的「当前资源库」标记：库名 + 完整路径走 title，不占正文行。 */
function CurrentLibraryBadge({ info }: { info: LocalLibraryEntryInfo }) {
  if (info.loading) return <Skeleton className="h-6 w-44 rounded-full" />

  if (info.active) {
    return (
      <span
        className="flex min-w-0 max-w-[18rem] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px]"
        style={{ borderColor: 'var(--border)' }}
        title={info.root || undefined}
      >
        <HardDrive size={11} className="shrink-0" style={{ color: 'var(--muted-foreground)' }} />
        <span className="truncate font-medium" style={{ color: 'var(--foreground)' }}>{info.name || '当前资源库'}</span>
      </span>
    )
  }

  if (info.upgradeRoot) {
    const folder = info.upgradeRoot.split(/[\\/]/).filter(Boolean).pop() ?? info.upgradeRoot
    return (
      <span
        className="flex min-w-0 max-w-[18rem] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px]"
        style={{ borderColor: 'var(--border)' }}
        title={info.upgradeRoot}
      >
        <HardDrive size={11} className="shrink-0" style={{ color: 'var(--muted-foreground)' }} />
        <span className="truncate" style={{ color: 'var(--muted-foreground)' }}>{folder}</span>
        <span className="shrink-0 font-medium" style={{ color: '#b45309' }}>待升级</span>
      </span>
    )
  }

  return (
    <span className="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px]"
      style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>
      <HardDrive size={11} style={{ color: 'var(--muted-foreground)' }} />
      未打开资源库
    </span>
  )
}

export function LocalLibraryTab({ onManageCache }: { onManageCache: () => void }) {
  const [preferences, setPreferences] = useState<LocalLibraryPreferences | null>(null)
  const [preferencesLoading, setPreferencesLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [repairBusy, setRepairBusy] = useState(false)
  // EXIF 补充是同步动作（后端逐条重读文件），耗时按张数走，和排队型的缩略图修复不同，
  // 所以单独一个 busy 标记用来在按钮上显示进度，同时挡住其它维护动作并发。
  const [exifBusy, setExifBusy] = useState(false)
  // 运行期间轮询后端进度槽位拿到的快照；跑完后就是这次运行的结果。
  const [exifStatus, setExifStatus] = useState<local_library.EXIFBackfillStatus | null>(null)
  const exifPollRef = useRef<number | null>(null)
  useEffect(() => () => {
    if (exifPollRef.current !== null) window.clearInterval(exifPollRef.current)
  }, [])
  const [rebuildAllDialogOpen, setRebuildAllDialogOpen] = useState(false)
  const localCacheInfo = useLocalLibraryCacheInfo()
  const libraryEntry = useLocalLibraryEntryInfo()
  const language = usePreferences((state) => state.language)
  const copy = localLibraryCopy[language]

  useCachedPageEffect(() => {
    void localLibraryApi.preferences()
      .then(setPreferences)
      .catch((error) => toast.error('读取本地资源库设置失败: ' + getErrorMessage(error)))
      .finally(() => setPreferencesLoading(false))
  }, [])

  const askEveryTime = preferences ? shouldAskImportMode(preferences) : false
  const defaultMode = effectiveImportMode(preferences ?? {})
  const defaultModeLabel = IMPORT_MODE_LABELS[defaultMode]

  const toggleAskEveryTime = async (next: boolean) => {
    if (saving || !preferences || next === askEveryTime) return
    const previous = preferences
    // 乐观更新：开关等一次 Wails 往返会显得迟滞，失败时回滚。
    setPreferences({ ...preferences, askEveryTime: next })
    setSaving(true)
    try {
      setPreferences(await localLibraryApi.setAskEveryTime(next))
      toast.success(next ? '已开启每次询问' : `已关闭每次询问，导入时按「${defaultModeLabel}」执行`)
    } catch (error) {
      setPreferences(previous)
      toast.error('保存失败: ' + getErrorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  // 与底栏原来那份 runThumbnailRepair 行为一致：成功提示排队的资源数，失败把后端错误原文
  // toast 出来（没打开资源库时后端就会在这里报错，不再额外做可用性门控）。设置页没有网格，
  // 重建后改刷新「存储占用」，替代工作台的 refreshAssets / refreshSnapshot。
  const runThumbnailRepair = async (mode: 'missing' | 'all') => {
    setRepairBusy(true)
    try {
      const count = await localLibraryApi.rebuildThumbnails(mode)
      toast.success(count > 0 ? `${copy.thumbnailsRepairStarted}（${count} 项）` : copy.thumbnailsRepairStarted)
      void localCacheInfo.refresh()
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally {
      setRepairBusy(false)
    }
  }

  // 补齐缺失 EXIF：后端只挑「库里没有 EXIF 记录」的照片重读，文件确实没有 EXIF 的
  // 直接跳过。调用是同步的（返回时这一轮已经跑完），所以进度只能靠轮询后端快照槽位
  // 拿到——400ms 与后端的 exifBackfillProgressInterval 对齐，再快也只是读到同一个数。
  // 跑完用返回值收尾，toast 报「检查 N 项 / 补齐 M 项」，中途取消则只报已补的数量。
  const stopExifPolling = () => {
    if (exifPollRef.current !== null) {
      window.clearInterval(exifPollRef.current)
      exifPollRef.current = null
    }
  }

  const runExifBackfill = async () => {
    setExifBusy(true)
    setExifStatus(null)
    stopExifPolling()
    exifPollRef.current = window.setInterval(() => {
      void localLibraryApi.exifBackfillStatus()
        .then((status) => setExifStatus(status))
        .catch(() => {})
    }, 400)
    try {
      const result = await localLibraryApi.backfillMissingExif()
      setExifStatus(result)
      if (result.state === 'canceled') {
        const summary = copy.exifBackfillDone
          .replace('{checked}', String(result.processed))
          .replace('{updated}', String(result.updated))
        toast.message(`${copy.exifBackfillCanceled}（${summary}）`)
        return
      }
      if (result.total === 0) {
        toast.success(copy.exifBackfillNothingToDo)
        return
      }
      const summary = copy.exifBackfillDone
        .replace('{checked}', String(result.total))
        .replace('{updated}', String(result.updated))
      const failed = result.failed > 0 ? `（${copy.exifBackfillFailed.replace('{failed}', String(result.failed))}）` : ''
      toast.success(`${summary}${failed}`)
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally {
      stopExifPolling()
      setExifBusy(false)
    }
  }

  const cancelExifBackfill = () => {
    void localLibraryApi.cancelExifBackfill().catch(() => {})
  }

  const exifPercent = exifStatus && exifStatus.total > 0
    ? Math.min(100, (exifStatus.processed / exifStatus.total) * 100)
    : 0
  const exifProgressText = copy.exifBackfillProgress
    .replace('{processed}', String(exifStatus?.processed ?? 0))
    .replace('{total}', String(exifStatus?.total ?? 0))
    .replace('{updated}', String(exifStatus?.updated ?? 0))

  const stats = localCacheInfo.stats

  return (
    <div className="space-y-6">
      <Section
        title="本地资源库"
        description="管理本地照片导入与存储占用偏好。"
        action={<CurrentLibraryBadge info={libraryEntry} />}
      >
        {preferencesLoading ? (
          <div className="flex h-14 items-center justify-center"><Loader2 size={16} className="animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="divide-y divide-border/40">
            <SettingRow
              title="导入库外照片时询问"
              description={
                askEveryTime
                  ? '每次导入库外照片时弹窗确认复制或移动'
                  : `已关闭，直接默认「${defaultModeLabel}」`
              }
              action={
                <Switch
                  aria-label="导入库外照片时询问"
                  disabled={saving}
                  checked={askEveryTime}
                  onCheckedChange={(checked) => void toggleAskEveryTime(checked)}
                />
              }
            />
          </div>
        )}
      </Section>

      <Section title={copy.repair} description={copy.repairBody}>
        <div className="divide-y divide-border/40">
          <SettingRow
            title={copy.repairMissingThumbnails}
            description={copy.repairMissingThumbnailsHint}
            action={
              <Button variant="outline" size="sm" type="button" onClick={() => void runThumbnailRepair('missing')} disabled={repairBusy || exifBusy}
                className={`${btnOutline} shrink-0`}>
                <Wrench size={13} />
                {copy.repair}
              </Button>
            }
          />
          <SettingRow
            title={copy.rebuildAllThumbnails}
            description={copy.rebuildAllThumbnailsHint}
            action={
              <Button variant="outline" size="sm" type="button" onClick={() => setRebuildAllDialogOpen(true)} disabled={repairBusy || exifBusy}
                className={`${btnOutline} shrink-0`}>
                <RefreshCw size={13} />
                {copy.rebuildAll}
              </Button>
            }
          />
          <SettingRow
            title={copy.repairMissingExif}
            description={exifBusy ? exifProgressText : copy.repairMissingExifHint}
            action={
              exifBusy ? (
                <Button variant="outline" size="sm" type="button" onClick={cancelExifBackfill}
                  className={`${btnOutline} shrink-0`}>
                  {copy.exifBackfillCancel}
                </Button>
              ) : (
                <Button variant="outline" size="sm" type="button" onClick={() => void runExifBackfill()}
                  disabled={repairBusy || exifBusy} className={`${btnOutline} shrink-0`}>
                  <Camera size={13} />
                  {copy.exifBackfillAction}
                </Button>
              )
            }
          >
            {exifBusy && (
              <div className="w-24 shrink-0">
                <ProgressBar
                  percent={exifPercent}
                  indeterminate={!exifStatus || exifStatus.total === 0}
                  ariaLabel={copy.repairMissingExif}
                />
              </div>
            )}
          </SettingRow>
        </div>
      </Section>

      {/* 「全部重建」会先删掉全部缩略图再重新生成，属于不可回退的批量动作，因此点按钮先确认；
          「补缺失」是增量的，仍点下即执行。弹窗复用设置页统一的 SimpleDeleteDialog，
          它 portal 到 body，不受 Section 卡片 backdrop-blur 包含块的影响。 */}
      <SimpleDeleteDialog
        isOpen={rebuildAllDialogOpen}
        title={copy.rebuildAllThumbnails}
        message={copy.rebuildAllThumbnailsHint}
        confirmLabel={copy.rebuildAll}
        onConfirm={async () => {
          await runThumbnailRepair('all')
          setRebuildAllDialogOpen(false)
        }}
        onCancel={() => setRebuildAllDialogOpen(false)}
        t={(key) => t(key, language)}
      />

      <Section
        title="存储占用"
        description="统计当前资源库 .mo-gallery 目录数据与缓存占用。"
        action={
          <Button variant="outline" size="sm" type="button" onClick={() => void localCacheInfo.refresh()} disabled={localCacheInfo.loading}
            className={`${btnOutline} shrink-0`} title="重新统计存储占用">
            <RefreshCw size={13} className={localCacheInfo.loading ? 'animate-spin' : ''} />
            刷新
          </Button>
        }
      >
        {localCacheInfo.loading ? (
          <div className="space-y-2">
            <Skeleton className="h-12 w-full rounded-md" />
            <Skeleton className="h-12 w-full rounded-md" />
            <Skeleton className="h-12 w-full rounded-md" />
          </div>
        ) : stats ? (
          <div className="divide-y divide-border/40">
            <StorageUsageRow icon={HardDrive} label=".mo-gallery 总占用" value={formatBytes(stats.internal.bytes)} detail={`${stats.internal.fileCount} 个文件`} />
            <StorageUsageRow icon={Database} label="资源库核心数据" value={formatBytes(stats.libraryData.bytes)} detail={`${stats.libraryData.fileCount} 个文件 · 数据库与元数据`} />
            <StorageUsageRow icon={Images} label="网格缩略图" value={formatBytes(stats.thumbnails.bytes)} detail={`${stats.thumbnails.fileCount} 个文件 · 快速浏览缓存`} />
            <StorageUsageRow icon={ImageIcon} label="大图预览" value={formatBytes(stats.previews.bytes)} detail={`${stats.previews.fileCount} 个文件 · 上限 ${formatBytes(stats.previewLimitBytes)}`} />
          </div>
        ) : (
          <div className="rounded-lg border border-dashed py-8 text-center" style={{ borderColor: 'var(--border)' }}>
            <p className="text-xs font-medium text-foreground">未打开本地资源库</p>
            <p className="mt-1 text-[11px] text-muted-foreground">{localCacheInfo.error || '打开任意本地资源库后可查看磁盘占用。'}</p>
          </div>
        )}

        <div className="flex justify-end pt-2">
          <Button variant="outline" size="sm" type="button" onClick={onManageCache} className={btnOutline}>
            <Database size={13} />
            前往缓存清理
            <ChevronRight size={13} />
          </Button>
        </div>
      </Section>

      {/* 数据库备份：原本是资源库顶栏的按钮 + 弹窗，属于低频维护动作，收进设置页；
          面板自己会去读备份列表，未打开资源库时给与「存储占用」同款空态。 */}
      <LocalLibraryBackupSection copy={copy} />

    </div>
  )
}

function StorageUsageRow({ icon: Icon, label, value, detail }: {
  icon: typeof Database
  label: string
  value: string
  detail: string
}) {
  return (
    <div className="flex min-h-14 items-center gap-3 py-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md" style={{ backgroundColor: 'var(--muted)' }}>
        <Icon size={15} style={{ color: 'var(--muted-foreground)' }} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium">{label}</p>
        <p className="mt-0.5 text-[10px] leading-4" style={{ color: 'var(--muted-foreground)' }}>{detail}</p>
      </div>
      <span className="shrink-0 text-xs font-medium tabular-nums">{value}</span>
    </div>
  )
}
