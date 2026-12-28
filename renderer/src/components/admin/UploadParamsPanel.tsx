'use client'

import { useEffect, useMemo, useState } from 'react'
import { BookOpen, CheckCircle, ChevronDown, Film, FolderOpen, HardDrive, X } from 'lucide-react'
import { GetAlbums, GetFilmRolls, GetStories } from '@/lib/api/desktop-library'
import { loadSiteScopedResource } from '@/lib/cache/persistent-cache'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import { useCloudService, type CloudService } from '@/store/cloud-service'
// 存储源清单读桌面插件注册表（Go 绑定）：上传最终走 uploadWithStoragePlugin，
// 源 id 必须是注册表里的那个 id（加载与过滤见下面的 useEffect）。
import { GetStorageSources } from '@/../bindings/mo-gallery-desktop/app'
// 插件名与设置页走同一份解析（索引优先 → 包内 manifest → 插件 id）：两边各算一遍，
// 同一个插件就会在设置页和这里显示成两个名字（webdav 的包内名字还带「飞牛云 / 通用」）。
import { loadStoragePluginDisplayNames } from '@/lib/plugin/marketplace-text'
import { usePreferences } from '@/store/preferences'
import type * as wailsTypes from '@/../bindings/mo-gallery-desktop/types/models'
import type * as services from '@/types/service-models'
import type { Album } from '@/types/index'
import type { FilmRollDTO } from '@/features/library/cloud/film-rolls/types'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import type { CompressionFormat } from '@/lib/upload/compress'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

/**
 * 上传参数（共用）：字段沿用**图片上传页**那份 settings 的形状
 * （compressEnabled / stripGPS / storagePathFull），两个消费方映射起来都是直译。
 */
export interface UploadParamsSettings {
  title: string
  tags: string[]
  albumIds: string[]
  storyId: string
  filmRollId: string
  storageSourceId: string
  /**
   * 选中源的插件 id。桌面 Go 侧在为空时会按 storageSourceId 反查
   * （services/upload.go 的 uploadWithStoragePlugin），这里照传只为保留
   * 图片上传页原有的行为。
   */
  storagePluginId: string
  storagePath: string
  storagePathFull: boolean
  compressEnabled: boolean
  compressionFormat: CompressionFormat
  maxSizeMB: number
  showFlag: boolean
  stripGPS: boolean
}

/** 默认值与图片上传页的 DEFAULT_UPLOAD_SETTINGS 一致。 */
export const DEFAULT_UPLOAD_PARAMS: UploadParamsSettings = {
  title: '',
  tags: [],
  albumIds: [],
  storyId: '',
  filmRollId: '',
  storageSourceId: '',
  storagePluginId: '',
  storagePath: '',
  storagePathFull: false,
  compressEnabled: true,
  compressionFormat: 'avif',
  maxSizeMB: 4,
  showFlag: true,
  stripGPS: false,
}

interface UploadParamsPanelProps {
  /** 数码 / 胶片：胶片才出「胶卷」分区（MO云 的照片没有胶片元数据）。 */
  mode: 'digital' | 'film'
  /** 文件数，只用于标题的「多文件时作为前缀」语义。 */
  fileCount: number
  onSettingsChange: (settings: UploadParamsSettings) => void
  initialSettings?: Partial<UploadParamsSettings>
  /** 弹窗内嵌在某篇文章里时，故事固定为那篇，选择器收起。 */
  hideStorySelector?: boolean
  initialStoryId?: string
  /** 是否渲染「存储源 / 路径前缀」分区：MO云 直传没有这一层。 */
  showStorage?: boolean
  /** 标题带必填星号（图片上传页语义；弹窗里标题可空）。 */
  titleRequired?: boolean
  /** 画廊可见性文案（MO云 的对应维度是站点元数据「站内展示」）。 */
  galleryVisibilityLabel?: string
  /** 绑定的云服务（资源库的云端来源传入）；省略时回落到站点优先的默认云服务。 */
  service?: CloudService
}

// 原手写开关（自绘滑块）已换成 Nova Switch，保留同一组受控语义。
function ToggleSwitch({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return <Switch checked={checked} onCheckedChange={(value) => onChange(value === true)} />
}

/**
 * 上传参数面板（共用实现）：**图片上传页的表单就是这一份**，
 * 「文章创作 → 上传设置」弹窗渲染的是同一份 —— 表单控件、字段顺序与默认值都以
 * 图片上传页（pages/UploadPage.tsx）为准，弹窗不再有自己的一套。
 *
 * 之前这里有两份各自维护的副本（图片上传页的「上传设置」卡片与弹窗的
 * PhotoUploadParams），同一件事要改两处 —— 存储源取数走站点 HTTP 还是桌面插件
 * 注册表就是在两份副本里走岔的（弹窗那份的存储源永远是空的）。
 *
 * 选项数据也收在面板内：相册/故事/胶卷经 desktop-library 按云服务分派
 * （自部署走 Go 代理站点，MO云 走官网上接口），存储源读 Go 插件注册表。
 * 面板通过 onSettingsChange 把整份参数交给调用方。
 */
export function UploadParamsPanel({
  mode,
  fileCount,
  onSettingsChange,
  initialSettings,
  hideStorySelector = false,
  initialStoryId,
  showStorage = true,
  titleRequired = false,
  galleryVisibilityLabel = '在画廊中显示',
  service: serviceProp,
}: UploadParamsPanelProps) {
  const fallbackService = useCloudService((state) => state.service)
  const cloudService = serviceProp ?? fallbackService
  const relatedDataRevision = useDataRevision('albums', 'stories', 'film-rolls', 'storage-sources')
  // 插件名按界面语言取索引文案，口径与设置页一致
  const language = usePreferences((state) => state.language)
  const english = language === 'en'

  // 整份参数放一个状态对象：表单每个控件只改自己那个字段，效果与图片上传页一致。
  const [settings, setSettings] = useState<UploadParamsSettings>(() => ({ ...DEFAULT_UPLOAD_PARAMS, ...initialSettings }))
  const [tagInput, setTagInput] = useState('')
  const [showPrefixDropdown, setShowPrefixDropdown] = useState(false)

  const [albums, setAlbums] = useState<Album[]>([])
  const [stories, setStories] = useState<services.StoryDTO[]>([])
  const [filmRolls, setFilmRolls] = useState<FilmRollDTO[]>([])
  const [storageSources, setStorageSources] = useState<wailsTypes.StorageSourceDTO[]>([])
  // 插件 id → 插件显示名，供存储源下拉右侧的小标签使用（取法见 lib/plugin/marketplace-text）
  const [pluginNames, setPluginNames] = useState<Record<string, string>>({})

  // 进面板就把选项取回来（图片上传页原本也是页面进来就加载）：
  // 相册/故事/胶卷经 desktop-library 按云服务分派，失败只提示一次、不挡住表单。
  useCachedPageEffect(() => {
    void (async () => {
      const failed: string[] = []
      try {
        setAlbums(await loadSiteScopedResource<Album[]>(cloudService, 'albums', () => GetAlbums(cloudService)) || [])
      } catch {
        failed.push('相册')
      }
      try {
        setStories(await loadSiteScopedResource<services.StoryDTO[]>(cloudService, 'stories', () => GetStories(cloudService)) || [])
      } catch {
        failed.push('故事')
      }
      if (mode === 'film') {
        try {
          setFilmRolls(await loadSiteScopedResource<FilmRollDTO[]>(cloudService, 'film-rolls', () => GetFilmRolls(cloudService)) || [])
        } catch {
          failed.push('胶卷')
        }
      }
      if (failed.length) toast.error(`${failed.join('、')}列表加载失败，相关选项暂不可用`)
    })()
  }, [relatedDataRevision, cloudService, mode])

  // 存储源清单读桌面插件注册表（Go 绑定）。不能走共享 api-client 的站点接口：
  // 桌面端从未写过 localStorage 的 `mo-gallery-server`（见 pages/HomePage.tsx 的说明），
  // buildApiUrl 只能拼出相对路径，请求打到应用自身的资产服务器上必然失败 ——
  // 那条路会让「存储源」永远没有选项，弹窗的确认按钮（disabled={!storageSourceId}）
  // 随之永久禁用。
  useCachedPageEffect(() => {
    if (!showStorage) {
      setStorageSources([])
      return
    }
    void (async () => {
      try {
        const [sources, names] = await Promise.all([
          GetStorageSources(),
          // 插件名只用于右侧小标签，单独兜底：取不到就退回插件 id，不影响选源
          loadStoragePluginDisplayNames(english).catch(() => ({})),
        ])
        setPluginNames(names)
        // 只保留插件已安装且已启用的源：卸载或停用插件都会保留源配置（便于重装、
        // 重新启用后恢复），但这类源无法上传，列在下拉里只会让用户选了之后才失败。
        const list = (sources || []).filter(source => source.pluginInstalled !== false && source.pluginEnabled !== false)
        setStorageSources(list)
        // 恢复出来的源仍在清单里就保留，否则退回第一个可选源
        setSettings(prev => {
          if (list.some(source => source.id === prev.storageSourceId)) return prev
          const first = list[0]
          return {
            ...prev,
            storageSourceId: first?.id || '',
            storagePluginId: first?.pluginId || '',
          }
        })
      } catch {
        // 存储源加载失败会导致上传按钮一直不可用，必须显式提示
        toast.error('存储源加载失败，无法上传。请检查服务器连接后重新进入本页')
      }
    })()
  }, [showStorage, relatedDataRevision, english])

  // 弹窗内嵌在某一篇故事里时，故事就是固定的
  useEffect(() => {
    if (!initialStoryId) return
    setSettings(prev => (prev.storyId === initialStoryId ? prev : { ...prev, storyId: initialStoryId }))
  }, [initialStoryId])

  // 整份参数交回调用方
  useEffect(() => {
    onSettingsChange(settings)
  }, [settings, onSettingsChange])

  const albumOptions = useMemo(() => albums.map(a => ({ value: a.id, label: a.name })), [albums])
  const storyOptions = useMemo(() => stories.map(s => ({ value: s.id, label: s.title })), [stories])
  const filmRollOptions = useMemo(
    () => filmRolls.map(r => ({ value: r.id, label: `${r.name} · ${r.brand} · ${r.format}` })),
    [filmRolls],
  )
  // 左侧是用户起的存储源名称，右侧小标签是它所属的插件名（如「S3 兼容存储」「WebDAV」），
  // 名称相近的来源靠这个区分；插件名取不到时退回插件 id。
  const storageSourceOptions = useMemo(
    () => storageSources.map(s => ({ value: s.id, label: s.name, meta: pluginNames[s.pluginId || ''] || s.pluginId || s.type })),
    [storageSources, pluginNames],
  )

  // 路径前缀：默认前缀取选中存储源的 basePath（逻辑与原先内联 IIFE 一致）
  const selectedSourceForPrefix = storageSources.find(s => s.id === settings.storageSourceId)
  const basePath = selectedSourceForPrefix?.basePath
  const displayPrefix = (!settings.storagePathFull && basePath) ? basePath : '/'

  return (
    <div className="space-y-4">
      {/* 标题 */}
      <div>
        <Label className="mb-1.5 block text-xs font-medium text-muted-foreground">
          标题{titleRequired && <span className="text-destructive"> *</span>}
        </Label>
        <Input type="text" value={settings.title}
          onChange={e => setSettings(s => ({ ...s, title: e.target.value }))}
          placeholder={fileCount > 1 ? '多文件时作为前缀' : '照片标题'}
          disabled={fileCount > 1}
          className="h-9 rounded-lg text-sm md:text-sm disabled:opacity-50" />
      </div>

      {/* 标签 + 相册 */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label className="mb-1.5 block text-xs font-medium text-muted-foreground">标签</Label>
          <div className="flex min-h-[34px] cursor-text flex-wrap items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5"
            onClick={(e) => { if (e.target === e.currentTarget || !(e.target as HTMLElement).closest('button')) (e.currentTarget.querySelector('input') as HTMLInputElement)?.focus() }}>
            {settings.tags.map(c => (
              <span key={c} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-[11px] text-foreground">
                {c}
                <Button type="button" variant="ghost" size="icon-xs"
                  onClick={() => setSettings(s => ({ ...s, tags: s.tags.filter(x => x !== c) }))}
                  className="size-4 rounded-sm text-muted-foreground hover:bg-transparent hover:text-destructive">
                  <X size={10} />
                </Button>
              </span>
            ))}
            <Input type="text"
              value={tagInput}
              onChange={e => setTagInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && tagInput.trim()) {
                  e.preventDefault()
                  if (!settings.tags.includes(tagInput.trim())) {
                    setSettings(s => ({ ...s, tags: [...s.tags, tagInput.trim()] }))
                  }
                  setTagInput('')
                }
                if (e.key === 'Backspace' && !tagInput && settings.tags.length > 0) {
                  setSettings(s => ({ ...s, tags: s.tags.slice(0, -1) }))
                }
              }}
              className="h-6 min-w-[60px] flex-1 rounded-none border-0 bg-transparent px-0 py-0 text-xs shadow-none focus-visible:ring-0 md:text-xs"
              placeholder={settings.tags.length === 0 ? '输入后回车' : ''} />
          </div>
        </div>
        <div>
          <Label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <FolderOpen size={11} /> 相册
          </Label>
          <SelectDropdown
            value={settings.albumIds}
            options={albumOptions}
            onChange={(value) => setSettings(s => ({ ...s, albumIds: value as string[] }))}
            placeholder="选择相册"
            multiple
            ariaLabel="选择相册"
          />
        </div>
      </div>

      {/* 故事（弹窗内嵌在某篇文章里时收起） */}
      {!hideStorySelector && (
        <div>
          <Label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <BookOpen size={11} /> 故事
          </Label>
          <SelectDropdown
            value={settings.storyId}
            options={storyOptions}
            onChange={(value) => setSettings(s => ({ ...s, storyId: value as string }))}
            placeholder="不关联"
            clearLabel="不关联"
            size="md"
            icon={BookOpen}
            ariaLabel="关联故事"
          />
        </div>
      )}

      {/* 胶卷（仅胶片模式；MO云 没有胶片元数据，该分区整体收起） */}
      {showStorage && mode === 'film' && (
        <div>
          <Label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Film size={11} /> 胶卷
          </Label>
          <SelectDropdown
            value={settings.filmRollId}
            options={filmRollOptions}
            onChange={(value) => setSettings(s => ({ ...s, filmRollId: value as string }))}
            placeholder="选择胶卷"
            clearLabel="不选择"
            size="md"
            icon={Film}
            ariaLabel="选择胶卷"
          />
        </div>
      )}

      {/* 存储源 + 路径：插件/站点专有，MO云 直传没有这一层 */}
      {showStorage && (
        <div className="border-t border-border pt-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                存储源 <span className="text-destructive">*</span>
              </Label>
              <SelectDropdown
                value={settings.storageSourceId}
                options={storageSourceOptions}
                onChange={(value) => {
                  const source = storageSources.find(item => item.id === value)
                  setSettings(prev => ({
                    ...prev,
                    storageSourceId: value as string,
                    storagePluginId: source?.pluginId || '',
                    storagePath: '',
                    // 换源就回到该源的默认前缀（basePath），图片上传页原本也是这个行为
                    storagePathFull: false,
                  }))
                }}
                placeholder="选择存储源"
                icon={HardDrive}
                ariaLabel="选择存储源"
              />
            </div>
            <div>
              <Label className="mb-1.5 block text-xs font-medium text-muted-foreground">路径前缀</Label>
              <div className="flex items-stretch">
                {/* 前缀切换改用 Nova Popover：外部点击与 Escape 由 Radix 提供，原先手写的浮层容器已删除 */}
                <Popover open={showPrefixDropdown} onOpenChange={setShowPrefixDropdown}>
                  <PopoverTrigger asChild>
                    <Button type="button"
                      variant="outline"
                      disabled={!basePath}
                      className="h-auto shrink-0 gap-0.5 rounded-r-none border-r-0 px-2 font-mono text-[10px] font-normal text-muted-foreground"
                      >
                      <span className="max-w-[80px] truncate">{displayPrefix}/</span>
                      {basePath && <ChevronDown size={10} className={cn('shrink-0 transition-transform', showPrefixDropdown && 'rotate-180')} />}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" side="bottom" sideOffset={4} className="w-auto min-w-40 gap-0 p-1">
                    <Button type="button"
                      variant="ghost"
                      onClick={() => { setSettings(s => ({ ...s, storagePathFull: true, storagePath: '' })); setShowPrefixDropdown(false) }}
                      className={cn('h-6 w-full justify-between px-2 font-mono text-[10px] font-normal', settings.storagePathFull ? 'text-primary' : 'text-foreground')}>
                      <span>/</span>
                      {settings.storagePathFull && <CheckCircle size={10} />}
                    </Button>
                    <Button type="button"
                      variant="ghost"
                      onClick={() => { setSettings(s => ({ ...s, storagePathFull: false, storagePath: '' })); setShowPrefixDropdown(false) }}
                      className={cn('h-6 w-full justify-between px-2 font-mono text-[10px] font-normal', !settings.storagePathFull ? 'text-primary' : 'text-foreground')}>
                      <span>{basePath}/</span>
                      {!settings.storagePathFull && <CheckCircle size={10} />}
                    </Button>
                  </PopoverContent>
                </Popover>
                <Input type="text" value={settings.storagePath}
                  onChange={e => setSettings(s => ({ ...s, storagePath: e.target.value }))}
                  placeholder="path"
                  className="h-auto min-w-0 flex-1 rounded-l-none font-mono text-xs md:text-xs" />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 压缩 */}
      <div className="space-y-3 border-t border-border pt-3">
        <div className="flex items-center justify-between gap-3">
          <Label className="flex shrink-0 cursor-pointer items-center gap-2.5">
            <Checkbox checked={settings.compressEnabled}
              onCheckedChange={v => setSettings(s => ({ ...s, compressEnabled: v === true }))} />
            <span className="text-sm">压缩格式</span>
          </Label>
          {settings.compressEnabled && (
            <SelectDropdown
              value={settings.compressionFormat}
              options={[{ value: 'avif', label: 'AVIF' }, { value: 'webp', label: 'WebP' }]}
              onChange={value => setSettings(s => ({ ...s, compressionFormat: value as CompressionFormat }))}
              ariaLabel="压缩格式"
              className="w-24"
            />
          )}
        </div>
        {settings.compressEnabled && (
          <div className="pl-6">
            <Label className="text-xs font-normal text-muted-foreground">
              目标大小: {settings.maxSizeMB > 0 ? `${settings.maxSizeMB.toFixed(1)} MB` : '不限'}
            </Label>
            {/* 原生 range 已改为 Nova Slider（Radix），拇指与轨道样式由主题 token 提供 */}
            <Slider min={0} max={20} step={0.1}
              value={[settings.maxSizeMB]}
              onValueChange={([v]) => setSettings(s => ({ ...s, maxSizeMB: v }))}
              aria-label="目标大小"
              className="mt-3" />
          </div>
        )}

        {/* 画廊显示（MO云 的对应维度是站点元数据「站内展示」） */}
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted-foreground">{galleryVisibilityLabel}</span>
          <ToggleSwitch checked={settings.showFlag}
            onChange={v => setSettings(s => ({ ...s, showFlag: v }))} />
        </div>

        {/* GPS */}
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted-foreground">移除 GPS 信息</span>
          <ToggleSwitch checked={settings.stripGPS}
            onChange={v => setSettings(s => ({ ...s, stripGPS: v }))} />
        </div>
      </div>
    </div>
  )
}
