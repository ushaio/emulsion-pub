import { useEffect, useState } from 'react'
import type { ReactNode, Ref } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, Check, ChevronDown, CircleAlert, Download, FileImage, FileText, Hash, ImagePlus, LayoutTemplate, Loader2, Redo2, RefreshCw, SlidersHorizontal, Type, Undo2 } from 'lucide-react'
import { toast } from 'sonner'

import { t } from '@/lib/i18n'
import { exportZineSpreadImage, type ZineRasterFormat } from '@/lib/zine/render/spread-raster'
import type { ZineViewOptionKey } from '@/lib/zine/editor/view-options'
import { getProjectMode } from '@/lib/zine/project/mode'
import { usePreferences } from '@/store/preferences'
import { useZineStore } from '@/store/zine'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import { TemplateGallery } from './TemplateGallery'
import { ZineExportDialog } from './ZineExportDialog'
import { ZineModeSwitch } from './ZineModeSwitch'

function ToolbarDivider() {
  return <div className="mx-1 h-5 w-px shrink-0 bg-border" />
}

interface ToolIconButtonProps {
  label: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}

// Nova Button（ghost + icon 尺寸）替代手写图标按钮；title 保留浏览器原生提示，避免为工具栏引入整屏 Tooltip 层
function ToolIconButton({ label, onClick, disabled, children }: ToolIconButtonProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="shrink-0 text-foreground/75 hover:text-foreground disabled:opacity-35"
    >
      {children}
    </Button>
  )
}

interface ToolTextButtonProps {
  label: string
  onClick?: () => void
  disabled?: boolean
  icon: ReactNode
  trailing?: ReactNode
  ref?: Ref<HTMLButtonElement>
}

// 窄窗口只留图标（title 兜底），避免工具栏溢出把导出按钮挤出视口
// ref 透传给按钮本身：Popover / DropdownMenu 的 asChild 触发需要一个真实 DOM 作为锚点
function ToolTextButton({ label, onClick, disabled, icon, trailing, ref }: ToolTextButtonProps) {
  return (
    <Button
      ref={ref}
      type="button"
      variant="ghost"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="h-8 shrink-0 gap-1.5 px-2.5 text-xs font-medium text-foreground/75 hover:text-foreground disabled:opacity-35"
    >
      {icon}
      <span className="hidden lg:inline">{label}</span>
      {trailing}
    </Button>
  )
}

export function ZineToolbar() {
  const navigate = useNavigate()
  const { language, zineViewOptions, setZineViewOption } = usePreferences()
  const project = useZineStore((state) => state.project)
  const activeSpreadId = useZineStore((state) => state.activeSpreadId)
  const saving = useZineStore((state) => state.saving)
  const dirty = useZineStore((state) => state.dirty)
  const saveStatus = useZineStore((state) => state.saveStatus)
  const canUndo = useZineStore((state) => state.undoStack.length > 0)
  const canRedo = useZineStore((state) => state.redoStack.length > 0)
  const rename = useZineStore((state) => state.rename)
  const undo = useZineStore((state) => state.undo)
  const redo = useZineStore((state) => state.redo)
  const addSpread = useZineStore((state) => state.addSpread)
  const addPlazaSpread = useZineStore((state) => state.addPlazaSpread)
  const addSlot = useZineStore((state) => state.addSlot)
  const setPageNumbers = useZineStore((state) => state.setPageNumbers)
  const save = useZineStore((state) => state.save)

  const [title, setTitle] = useState(project?.title ?? '')
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [pageNumbersOpen, setPageNumbersOpen] = useState(false)
  const [viewOptionsOpen, setViewOptionsOpen] = useState(false)
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [pdfDialogOpen, setPdfDialogOpen] = useState(false)
  const [exportingImage, setExportingImage] = useState<ZineRasterFormat | null>(null)

  useEffect(() => {
    setTitle(project?.title ?? '')
  }, [project?.title])

  if (!project) return null

  // CJK 字符按 2ch 估宽，让标题输入框贴合内容
  const titleDisplayLength = [...title].reduce((length, char) => {
    const code = char.codePointAt(0) ?? 0
    return length + (code > 0x2e7f ? 2 : 1)
  }, 0)

  function commitTitle() {
    if (!project) return
    const nextTitle = title.trim() || project.title
    setTitle(nextTitle)
    if (nextTitle !== project.title) rename(nextTitle)
  }

  async function exportSpreadImage(format: ZineRasterFormat) {
    if (!project || !spreadId || exportingImage) return
    setExportMenuOpen(false)
    setExportingImage(format)
    try {
      await exportZineSpreadImage(project, spreadId, format)
      toast.success(t('admin.zine_export_image_success', language, { format: format === 'jpeg' ? 'JPG' : 'PNG' }))
    } catch (error) {
      console.error(`${format.toUpperCase()} export failed`, error)
      const detail = error instanceof Error && error.message ? `: ${error.message}` : ''
      toast.error(`${t('admin.zine_export_image_failed', language, { format: format === 'jpeg' ? 'JPG' : 'PNG' })}${detail}`)
    } finally {
      setExportingImage(null)
    }
  }

  const mode = getProjectMode(project)
  const quickMode = mode === 'quick'
  const spreadId = activeSpreadId ?? project.spreads[0]?.id ?? null
  const pageNumberSettings = project.pageNumbers ?? { enabled: false, position: 'bottom-outer' as const }
  const pageNumberValue = pageNumberSettings.enabled
    ? pageNumberSettings.position === 'bottom-center'
      ? 'center'
      : 'outer'
    : 'off'
  const pageNumberOptions = [
    { key: 'off', label: t('admin.zine_page_numbers_off', language), apply: () => setPageNumbers({ ...pageNumberSettings, enabled: false }) },
    {
      key: 'center',
      label: t('admin.zine_page_numbers_center', language),
      apply: () => setPageNumbers({ enabled: true, position: 'bottom-center' as const }),
    },
    {
      key: 'outer',
      label: t('admin.zine_page_numbers_outer', language),
      apply: () => setPageNumbers({ enabled: true, position: 'bottom-outer' as const }),
    },
  ]
  const viewOptions: Array<{ key: ZineViewOptionKey; label: string }> = [
    { key: 'showBleed', label: t('admin.zine_view_show_bleed', language) },
    { key: 'showGuides', label: t('admin.zine_view_show_guides', language) },
    { key: 'snapToGuides', label: t('admin.zine_view_snap_to_guides', language) },
    { key: 'showImageOutlines', label: t('admin.zine_view_show_image_outlines', language) },
  ]

  return (
    // h-14 对齐菜单页标题栏（PageHeader）的高度，编辑器顶栏与其它菜单顶部同一条线。
    <header className="flex h-14 shrink-0 items-center gap-1 border-b border-border bg-card px-2">
      <ToolIconButton label={t('admin.zine_back', language)} onClick={() => navigate('/design/zine')}>
        <ArrowLeft size={16} />
      </ToolIconButton>

      <ToolbarDivider />

      <Input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onBlur={commitTitle}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
        }}
        className="h-auto min-w-0 shrink rounded-md border-transparent bg-transparent px-2 py-1 font-serif text-[15px] font-medium tracking-tight shadow-none hover:bg-muted focus-visible:bg-background focus-visible:ring-1"
        style={{ width: `${Math.min(64, Math.max(20, titleDisplayLength + 2))}ch` }}
        aria-label={t('admin.zine_untitled', language)}
        spellCheck={false}
      />

      <ToolbarDivider />
      <ZineModeSwitch />

      {/* 保存状态跟在模式 tab 右侧，标题区保持干净 */}
      {saveStatus === 'failed' ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={() => void save()}
          title={t('admin.zine_retry_save', language)}
          aria-label={t('admin.zine_retry_save', language)}
        >
          <CircleAlert size={12} />
          {t('admin.zine_save_failed', language)}
          <RefreshCw size={11} />
        </Button>
      ) : (
        <span className="ml-1 flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          {saving ? (
            <Loader2 size={11} className="animate-spin" />
          ) : dirty ? (
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
          ) : (
            <Check size={11} />
          )}
          {saving ? t('admin.zine_saving', language) : dirty ? t('admin.zine_unsaved', language) : t('admin.zine_saved', language)}
        </span>
      )}

      <div className="min-w-2 flex-1" />

      <ToolIconButton label={`${t('admin.zine_undo', language)} (Ctrl+Z)`} onClick={undo} disabled={!canUndo}>
        <Undo2 size={16} />
      </ToolIconButton>
      <ToolIconButton label={`${t('admin.zine_redo', language)} (Ctrl+Y)`} onClick={redo} disabled={!canRedo}>
        <Redo2 size={16} />
      </ToolIconButton>

      {!quickMode ? (
        <>
      <ToolbarDivider />

      <ToolTextButton
        label={t('admin.zine_add_image_slot', language)}
        icon={<ImagePlus size={15} />}
        onClick={() => spreadId && addSlot(spreadId, 'image')}
        disabled={!spreadId}
      />
      <ToolTextButton
        label={t('admin.zine_add_text_slot', language)}
        icon={<Type size={15} />}
        onClick={() => spreadId && addSlot(spreadId, 'text')}
        disabled={!spreadId}
      />

      <ToolbarDivider />

      {/* 模板面板改由 Popover 承载：点击外部关闭、Escape 与焦点归还都交给 Radix，原先的 fixed inset-0 遮罩按钮已删除 */}
      <Popover open={templatesOpen} onOpenChange={setTemplatesOpen}>
        <PopoverTrigger asChild>
          <ToolTextButton
            label={t('admin.zine_templates', language)}
            icon={<LayoutTemplate size={15} />}
            trailing={<ChevronDown size={13} className={`transition-transform ${templatesOpen ? 'rotate-180' : ''}`} />}
          />
        </PopoverTrigger>
        <PopoverContent align="end" sideOffset={8} className="block w-auto gap-0 overflow-y-auto p-0">
          <TemplateGallery
            onAddTemplate={(templateId) => {
              addSpread(templateId)
              setTemplatesOpen(false)
            }}
            onAddSpread={(spread) => {
              addPlazaSpread(spread)
              setTemplatesOpen(false)
            }}
          />
        </PopoverContent>
      </Popover>

      <DropdownMenu open={viewOptionsOpen} onOpenChange={setViewOptionsOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title={t('admin.zine_view_options', language)}
            aria-label={t('admin.zine_view_options', language)}
            className="shrink-0 text-foreground/75 hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground"
          >
            <SlidersHorizontal size={16} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          {viewOptions.map((option) => (
            <DropdownMenuCheckboxItem
              key={option.key}
              checked={zineViewOptions[option.key]}
              onCheckedChange={(checked) => setZineViewOption(option.key, checked === true)}
              onSelect={(event) => event.preventDefault()}
              className="py-2 text-xs"
            >
              {option.label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu open={pageNumbersOpen} onOpenChange={setPageNumbersOpen}>
        <DropdownMenuTrigger asChild>
          <ToolTextButton
            label={t('admin.zine_page_numbers', language)}
            icon={<Hash size={15} />}
            trailing={<ChevronDown size={13} className={`transition-transform ${pageNumbersOpen ? 'rotate-180' : ''}`} />}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          <DropdownMenuRadioGroup
            value={pageNumberValue}
            onValueChange={(next) => {
              pageNumberOptions.find((option) => option.key === next)?.apply()
              setPageNumbersOpen(false)
            }}
          >
            {pageNumberOptions.map((option) => (
              <DropdownMenuRadioItem key={option.key} value={option.key} className="text-xs">
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
        </>
      ) : null}

      <DropdownMenu open={exportMenuOpen} onOpenChange={setExportMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            disabled={Boolean(exportingImage)}
            className="ml-1 h-8 shrink-0 gap-1.5 px-3 text-xs font-semibold disabled:cursor-wait disabled:opacity-60"
          >
            {exportingImage ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
            {exportingImage ? t('admin.zine_exporting', language) : t('admin.zine_export', language)}
            <ChevronDown size={13} className={`transition-transform ${exportMenuOpen ? 'rotate-180' : ''}`} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem
            className="items-start gap-2.5 rounded-lg px-2.5 py-2"
            onSelect={() => {
              setExportMenuOpen(false)
              setPdfDialogOpen(true)
            }}
          >
            <FileText size={15} className="mt-0.5 shrink-0" />
            <span>
              <span className="block text-xs font-semibold">{t('admin.zine_export_pdf', language)}</span>
              <span className="mt-0.5 block text-[10px] text-muted-foreground">{t('admin.zine_export_pdf_desc', language)}</span>
            </span>
          </DropdownMenuItem>
          {(['jpeg', 'png'] as const).map((format) => (
            <DropdownMenuItem
              key={format}
              disabled={!spreadId}
              className="items-start gap-2.5 rounded-lg px-2.5 py-2"
              onSelect={() => void exportSpreadImage(format)}
            >
              <FileImage size={15} className="mt-0.5 shrink-0" />
              <span>
                <span className="block text-xs font-semibold">
                  {t(format === 'jpeg' ? 'admin.zine_export_jpg' : 'admin.zine_export_png', language)}
                </span>
                <span className="mt-0.5 block text-[10px] text-muted-foreground">{t('admin.zine_export_image_desc', language)}</span>
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <ZineExportDialog open={pdfDialogOpen} project={project} onClose={() => setPdfDialogOpen(false)} />
    </header>
  )
}
