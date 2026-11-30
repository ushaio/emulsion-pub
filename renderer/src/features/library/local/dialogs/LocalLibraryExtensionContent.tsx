import { ImageOff } from 'lucide-react'
import { formatBytes } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { LibrarySelectionIntent } from '@/lib/library/selection'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import type { LibraryExtensionCommand, LibraryExtensionGroup, LibraryExtensionParameter, LibraryExtensionTask } from '@/features/library/local/library-extension-types'

export function extensionTaskStatus(task: LibraryExtensionTask | undefined, copy: LocalLibraryCopy) {
  return task ? ({ queued: copy.extensionQueued, running: copy.extensionRunning, completed: copy.extensionCompleted, failed: copy.extensionFailed, cancelled: copy.extensionCancelled }[task.state] ?? copy.extensionUnknown) : copy.extensionIdle
}

/** 状态徽标的配色：只有「失败」和「跑完」需要抢注意力，排队/取消一律用中性灰。 */
export function extensionStatusTone(state?: LibraryExtensionTask['state']) {
  if (state === 'failed') return 'border-destructive/30 bg-destructive/10 text-destructive'
  if (state === 'completed') return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
  if (state === 'queued' || state === 'running') return 'border-primary/30 bg-primary/10 text-primary'
  return 'border-border bg-muted text-muted-foreground'
}

/** 单个参数是否已经能提交。用来把「整体无效」落到具体那个输入框上。 */
function parameterValid(parameter: LibraryExtensionParameter, value: unknown): boolean {
  if (parameter.type === 'boolean') return typeof value === 'boolean'
  if (parameter.type === 'string') return typeof value === 'string'
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return false
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return false
  if (parameter.type === 'integer' && !Number.isSafeInteger(numeric)) return false
  if (parameter.minimum !== undefined && numeric < parameter.minimum) return false
  if (parameter.maximum !== undefined && numeric > parameter.maximum) return false
  return true
}

export function ExtensionParameters({ command, values, disabled, copy, onChange }: {
  command: LibraryExtensionCommand
  values: Record<string, unknown>
  disabled: boolean
  copy: LocalLibraryCopy
  onChange: (key: string, value: unknown) => void
}) {
  if (!command.parameters.length) return null
  return <div className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2 xl:grid-cols-3">
    {command.parameters.map((parameter) => {
      // 布尔参数排成一行（名字在左、开关在右）：原来是一个 16px 方块孤零零夹在 label 中间，
      // 既不像开关也没有可点的面积。换成 Nova 的 Checkbox，整行仍是可点区域。
      if (parameter.type === 'boolean') return <Label key={parameter.key}
        className="flex h-8 min-w-0 items-center justify-between gap-3 rounded-lg border border-input px-2.5 font-normal transition-colors">
        <span className="min-w-0 truncate text-[11px] text-muted-foreground">{parameter.label}</span>
        <Checkbox disabled={disabled} checked={values[parameter.key] === true}
          onCheckedChange={(value) => onChange(parameter.key, value === true)} />
      </Label>
      const ok = parameterValid(parameter, values[parameter.key])
      const bounded = parameter.minimum !== undefined || parameter.maximum !== undefined
      // 类型受宿主约束，只有 integer / number / string 会走到这里；未知类型仍退回到一句提示。
      if (!['integer', 'number', 'string'].includes(parameter.type)) {
        return <p key={parameter.key} className="text-[11px] text-destructive">{copy.extensionInvalid}</p>
      }
      const numeric = parameter.type !== 'string'
      return <Label key={parameter.key} className="flex min-w-0 flex-col items-stretch gap-1 font-normal">
        <span className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate text-[11px] text-muted-foreground" title={parameter.label}>{parameter.label}</span>
          {bounded && <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground/70">
            {parameter.minimum ?? '−∞'} – {parameter.maximum ?? '∞'}
          </span>}
        </span>
        <Input
          type={numeric ? 'number' : 'text'} disabled={disabled} aria-invalid={!ok || undefined}
          title={ok ? undefined : copy.extensionInvalid}
          min={parameter.minimum} max={parameter.maximum} step={parameter.type === 'integer' ? 1 : 'any'}
          value={typeof values[parameter.key] === 'string' || typeof values[parameter.key] === 'number' ? String(values[parameter.key]) : ''}
          onChange={(event) => onChange(parameter.key, event.target.value)}
          className={`h-7 text-xs tabular-nums ${numeric ? 'text-right' : ''}`}
        />
      </Label>
    })}
  </div>
}

export function ExtensionResults({ groups, selected, disabled, failedImages, copy, wouldEmptyGroup, onSelect, onImageError, onToggleGroup }: {
  groups: LibraryExtensionGroup[]
  selected: Set<string>
  disabled: boolean
  failedImages: Set<string>
  copy: LocalLibraryCopy
  wouldEmptyGroup: (ids: Set<string>) => boolean
  onSelect: (id: string, intent?: LibrarySelectionIntent) => void
  onImageError: (id: string) => void
  onToggleGroup: (group: LibraryExtensionGroup, select: boolean) => void
}) {
  return <div className="space-y-6">
    {groups.filter((group) => group.assets.length).map((group, index) => {
      const allSelected = group.assets.every((asset) => selected.has(asset.id))
      // 组里只剩一项未选时「全选」也会因「每组至少保留一项」而无从下手，此时不给这个入口。
      const selectable = group.assets.length > 1
      return <section key={group.id} className="space-y-2">
        {/* sticky：结果多时要能一直看到自己在哪一组、这组多少张、还能不能全选。 */}
        <div className="sticky top-0 z-20 -mx-1 flex items-center gap-2 border-b bg-background/95 px-1 py-1.5">
          <p className="min-w-0 flex-1 truncate text-[12px] font-medium">
            {group.title || `${index + 1}`}
            <span className="ml-1.5 text-[11px] font-normal tabular-nums text-muted-foreground">{group.assets.length}</span>
          </p>
          {(group.description || group.metrics?.length) && <details className="shrink-0 text-muted-foreground">
            <summary className="cursor-pointer rounded px-1 text-[10px] focus-visible:outline-2 focus-visible:outline-ring">{copy.extensionDetails}</summary>
            <div className="absolute right-0 z-30 mt-1 max-w-md space-y-1.5 rounded-lg border bg-popover p-2.5 text-[11px] leading-5 shadow-lg">
              {group.description && <p className="break-words">{group.description}</p>}
              {group.metrics?.map((metric, metricIndex) => <p key={metricIndex} className="break-words">{metric.label}: <span className="tabular-nums">{metric.value}</span></p>)}
            </div>
          </details>}
          {selectable && <Button type="button" variant="ghost" size="xs" disabled={disabled} onClick={() => onToggleGroup(group, !allSelected)}
            className="shrink-0 text-[10px] text-muted-foreground">
            {allSelected ? copy.extensionUnselectGroup : copy.extensionSelectGroup}
          </Button>}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
          {group.assets.map((asset) => {
            const isSelected = selected.has(asset.id)
            const keep = wouldEmptyGroup(new Set([asset.id]))
            return <button key={asset.id} type="button" disabled={disabled || keep} aria-pressed={isSelected} aria-label={asset.fileName}
              onClick={(event) => onSelect(asset.id, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })}
              onKeyDown={(event) => {
                if (event.key !== ' ' && event.key !== 'Enter') return
                event.preventDefault()
                onSelect(asset.id, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })
              }}
              title={keep ? copy.extensionKeepOne : asset.relativePath}
              className={`group relative min-w-0 text-left focus-visible:outline-2 focus-visible:outline-ring overflow-hidden rounded-lg border transition-colors ${keep ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'} ${isSelected ? 'border-primary bg-secondary/40' : 'border-border bg-card hover:border-muted-foreground/50'}`}>
              <div className="relative flex aspect-square items-center justify-center overflow-hidden bg-muted/60">
                {asset.thumbnailUrl && !failedImages.has(asset.id) ? <img
                  src={asset.thumbnailUrl} alt={asset.fileName} loading="lazy" draggable={false}
                  className="h-full w-full object-cover" onError={() => onImageError(asset.id)}
                /> : <span className="flex flex-col items-center gap-1.5 p-2 text-center text-[10px] text-muted-foreground">
                  <ImageOff size={16} aria-hidden="true" />{copy.extensionNoThumbnail}
                </span>}
                {/* 文件名与路径压在图上：缩略图在网格里已经能认出是哪张，就不必为每张卡常驻三行字。
                    选中时也显示（那些是要被移走的，值得再确认一眼）。 */}
                <div className={`pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent p-1.5 pt-5 transition-opacity ${isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                  <p className="truncate text-[10px] font-medium text-white">{asset.fileName}</p>
                  <p className="truncate text-[9px] text-white/70">{asset.relativePath}</p>
                </div>
              </div>
              <div className="flex items-center justify-between gap-1 px-1.5 py-1 text-[10px] tabular-nums text-muted-foreground">
                <span>{formatBytes(asset.byteSize)}</span>
                <span>{asset.width}×{asset.height}</span>
              </div>
            </button>
          })}
        </div>
      </section>
    })}
  </div>
}
