/**
 * 相似图检查面板：用感知哈希（pHash）把视觉上几乎相同的照片聚成组。
 *
 * 它是左栏「相似图检查」开关打开的覆盖层，与 embedding 语义检索并存、互不替代——
 * 不依赖向量模型和索引，只比较 64 位指纹，因此对「同一张图的副本 / 轻微再压缩 /
 * 不同尺寸导出」这类近重复特别敏感，也比较轻量（不需要下载模型）。
 *
 * 缩略图地址一律用后端给的 thumbnailUrl，前端不做任何裁剪几何，避免两套算法。
 *
 * 交互与资源库网格对齐：单击选中（右侧信息栏显示信息）、双击打开大图、
 * 右键菜单复用网格的同一份 `AssetContextMenuItems`。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CopyCheck, Loader2, RefreshCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/ContextMenu'
import { useLanguage } from '@/contexts/LanguageContext'
import { localLibraryApi } from '@/features/library/local/api'
import { localLibraryCopy } from '@/features/library/local/copy'
import type { LocalAsset, NearDuplicateReport } from '@/features/library/local/types'
import { AssetContextMenuItems, type LocalAssetContextMenuProps } from './asset-context-menu'

interface Props {
  onClose: () => void
  /** 当前在右侧信息栏显示的资源；与资源库网格共用同一份选中。 */
  selectedId?: string
  onSelect: (asset: LocalAsset) => void
  onOpen: (asset: LocalAsset) => void
  /** 与资源库网格共用的右键菜单上下文。 */
  menuProps: LocalAssetContextMenuProps
  /** 工作台的资源版本号：资源被删除 / 重命名 / 移动后自增，面板据此重扫。 */
  reloadKey?: number
}

/** 汉明距离阈值预设：越小越严，0 表示完全相同。 */
const THRESHOLD_PRESETS: Array<{ value: number; key: 'nearDuplicatesTight' | 'nearDuplicatesNormal' | 'nearDuplicatesLoose' }> = [
  { value: 4, key: 'nearDuplicatesTight' },
  { value: 8, key: 'nearDuplicatesNormal' },
  { value: 12, key: 'nearDuplicatesLoose' },
]

export function NearDuplicatePanel({ onClose, selectedId, onSelect, onOpen, menuProps, reloadKey }: Props) {
  const { lang } = useLanguage()
  const copy = localLibraryCopy[lang]
  const [threshold, setThreshold] = useState(8)
  const [report, setReport] = useState<NearDuplicateReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [contextMenuAssetId, setContextMenuAssetId] = useState<string | null>(null)
  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  const contextMenuAsset = useMemo(
    () => (report && contextMenuAssetId
      ? report.groups.flatMap((group) => group.assets).find((asset) => asset.id === contextMenuAssetId) ?? null
      : null),
    [contextMenuAssetId, report],
  )

  const load = useCallback(async (next: number) => {
    setLoading(true)
    setError(null)
    try {
      const result = await localLibraryApi.findNearDuplicates(next)
      setReport(result)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setReport(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(threshold)
  }, [load, threshold])

  // 资源被删除 / 重命名 / 移动后工作台自增版本号：重扫一次，已消失的资源与不足两张的分组随之收敛。
  const lastReloadKeyRef = useRef(reloadKey)
  useEffect(() => {
    if (reloadKey === lastReloadKeyRef.current) return
    lastReloadKeyRef.current = reloadKey
    void load(threshold)
  }, [load, reloadKey, threshold])

  // 右键的那张资源被删掉后收起菜单。
  useEffect(() => {
    if (!contextMenuAsset) setContextMenuOpen(false)
  }, [contextMenuAsset])

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 头部：标题 + 阈值预设 + 重新检查 + 关闭 */}
      <div className="flex items-center gap-2 border-b border-border/70 px-4 py-2.5">
        <CopyCheck size={16} className="shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{copy.nearDuplicatesTitle}</div>
          <div className="truncate text-[11px] text-muted-foreground">{copy.nearDuplicatesHint}</div>
        </div>
        <div className="flex items-center gap-1">
          {THRESHOLD_PRESETS.map((preset) => (
            <button
              key={preset.value}
              type="button"
              onClick={() => setThreshold(preset.value)}
              className={`rounded-md px-2 py-1 text-[11px] transition-colors ${
                threshold === preset.value
                  ? 'bg-primary/10 text-primary font-medium'
                  : 'text-muted-foreground hover:bg-secondary/70'
              }`}
            >
              {copy[preset.key]}
            </button>
          ))}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 w-7 px-0"
          onClick={() => void load(threshold)}
          title={copy.nearDuplicatesRefresh}
          aria-label={copy.nearDuplicatesRefresh}
        >
          {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 w-7 px-0"
          onClick={onClose}
          title={copy.nearDuplicatesClose}
          aria-label={copy.nearDuplicatesClose}
        >
          <X size={16} />
        </Button>
      </div>

      {/* 正文：右键菜单与资源库网格同源（同一组件、同一组动作），因此面板里也能直接删除 / 重命名 / 移动。 */}
      <ContextMenu open={contextMenuOpen && !!contextMenuAsset} onOpenChange={setContextMenuOpen}>
        <ContextMenuTrigger
          asChild
          onContextMenu={(event) => {
            const card = (event.target as Element).closest('[data-near-dup-asset-id]')
            if (!card) {
              event.preventDefault()
              return
            }
            setContextMenuAssetId(card.getAttribute('data-near-dup-asset-id'))
          }}
          onPointerDown={(event) => {
            if (event.pointerType === 'mouse') return
            setContextMenuOpen(false)
            const card = (event.target as Element).closest('[data-near-dup-asset-id]')
            setContextMenuAssetId(card?.getAttribute('data-near-dup-asset-id') ?? null)
          }}
        >
          <div className="min-h-0 flex-1">
            <ScrollArea className="h-full" contentClassName="px-4 py-3">
              {error ? (
                <div className="flex h-full items-center justify-center px-4 text-center text-xs text-destructive">
                  {copy.nearDuplicatesFailed}：{error}
                </div>
              ) : loading && !report ? (
                <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
                  <Loader2 size={14} className="animate-spin" />
                  {copy.nearDuplicatesScanning}
                </div>
              ) : !report || report.groups.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-1.5 text-center">
                  <CopyCheck size={30} className="text-muted-foreground/40" />
                  <div className="text-sm font-medium">{copy.nearDuplicatesEmpty}</div>
                  <div className="text-[11px] text-muted-foreground">{copy.nearDuplicatesEmptyHint}</div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>{copy.nearDuplicatesGroups}：{report.groups.length}</span>
                    <span>
                      {copy.nearDuplicatesScanned}：{report.scanned}
                      {report.pending > 0 ? ` · ${copy.nearDuplicatesPending}：${report.pending}` : ''}
                    </span>
                  </div>
                  {report.groups.map((group, index) => (
                    <section key={index} className="rounded-lg border border-border/70 bg-card/40 p-2.5">
                      <div className="mb-2 flex items-center gap-2 text-[11px] text-muted-foreground">
                        <span className="font-medium text-foreground">#{index + 1}</span>
                        <span>{copy.nearDuplicatesPhotos}：{group.assets.length}</span>
                        <span>· Δ{group.maxDistance}</span>
                      </div>
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(108px,1fr))] gap-2">
                        {group.assets.map((asset) => {
                          const selected = asset.id === selectedId
                          return (
                            <button
                              key={asset.id}
                              type="button"
                              data-near-dup-asset-id={asset.id}
                              onClick={() => onSelect(asset)}
                              onDoubleClick={() => onOpen(asset)}
                              title={asset.fileName}
                              className={`flex flex-col overflow-hidden rounded-md border bg-muted/30 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                selected
                                  ? 'border-primary ring-2 ring-primary/50'
                                  : 'border-border/60 hover:border-primary/40'
                              }`}
                            >
                              <img
                                src={asset.thumbnailUrl}
                                alt={asset.displayTitle || asset.fileName}
                                loading="lazy"
                                draggable={false}
                                className="aspect-square w-full object-cover"
                              />
                              <span className="truncate px-1.5 py-1 text-[10px] text-muted-foreground">
                                {asset.displayTitle || asset.fileName}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </ScrollArea>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          {contextMenuAsset && <AssetContextMenuItems asset={contextMenuAsset} {...menuProps} />}
        </ContextMenuContent>
      </ContextMenu>
    </div>
  )
}
