import { useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { Check, ChevronRight, Search, Sparkles } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import './ModelSettingsPopover.css'

/**
 * 浮层只用到这三个字段：`provider` 是分组标题（桌面模型源是供应商，外部 CLI 清单
 * 是模型来源），`label` 是显示名，`model` 是标题文本。放宽成结构类型之后，桌面
 * 模型源目录与 CLI 自己的模型清单可以走同一个浮层。
 */
export type ModelSettingsModelOption = { id: string; label?: string; model?: string; provider?: string }

type ModelSettingsPopoverProps = {
  id: string
  anchorRef: RefObject<HTMLButtonElement | null>
  imageMode: boolean
  models: ModelSettingsModelOption[]
  modelId: string
  modelLabel: string
  /** 浮层里横向空间足够，显示未裁剪的完整名称；不传则退回 `modelLabel`。 */
  modelLabelFull?: string
  modelOverride: boolean
  onResetRoute?: () => void
  onModelSelect: (id: string) => void
  onClose: (restoreFocus?: boolean) => void
}

/**
 * Non-modal, anchored settings: focus may freely leave the popover.
 * 定位、外点关闭、Escape、焦点归还全部交给 Nova 的 Popover（虚拟锚点挂在输入区的模型按钮上），
 * 这里只保留业务内容与两处自有行为：可选中的焦点落点、Escape 时把焦点还给触发按钮。
 */
export function ModelSettingsPopover(props: ModelSettingsPopoverProps) {
  const { locale } = useLanguage()
  const text = (zh: string, en: string) => locale === 'zh' ? zh : en
  const [choosingModel, setChoosingModel] = useState(true)
  const [groupOpen, setGroupOpen] = useState<Record<string, boolean>>({})
  const [query, setQuery] = useState('')
  const modelRowRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const closeRef = useRef(props.onClose)
  closeRef.current = props.onClose
  // 浮层里不裁剪：模型按钮上只留模型名（宽度只有 17rem），这里空间够，显示完整名称。
  const fullLabel = props.modelLabelFull || props.modelLabel

  const groups = useMemo(() => {
    const search = query.trim().toLowerCase()
    const grouped = new Map<string, ModelSettingsModelOption[]>()
    for (const model of props.models) {
      if (![model.label, model.model, model.provider].some(value => value?.toLowerCase().includes(search))) continue
      const provider = model.provider?.trim() || (locale === 'zh' ? '其他' : 'Other')
      const group = grouped.get(provider) ?? []
      group.push(model)
      grouped.set(provider, group)
    }
    return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [props.models, query, locale])

  // Non-selected provider groups stay collapsed by default; a search expands every group
  // once (so matches are visible) while still letting the user re-collapse them.
  const searching = query.trim().length > 0
  const isGroupOpen = (provider: string, models: ModelSettingsModelOption[]) =>
    groupOpen[provider] ?? (searching || models.some(model => model.id === props.modelId))

  return (
    <Popover open onOpenChange={next => { if (!next) closeRef.current(false) }}>
      {/* 触发按钮长在输入区里（跨组件），所以用虚拟锚点定位，不再手算 fixed 坐标。 */}
      <PopoverAnchor virtualRef={props.anchorRef} />
      <PopoverContent
        id={props.id}
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        role="dialog"
        aria-label={text('模型设置', 'Model settings')}
        className="model-settings-popover z-[140] max-h-(--radix-popover-content-available-height) w-[360px] max-w-[calc(100vw-2rem)] gap-0"
        onEscapeKeyDown={() => closeRef.current(true)}
        onOpenAutoFocus={event => {
          // 浮层自己不当焦点落点：打开时落在「覆盖模型」行，进选模型页后落在搜索框。
          event.preventDefault()
          requestAnimationFrame(() => {
            if (choosingModel) searchRef.current?.focus({ preventScroll: true })
            else modelRowRef.current?.focus({ preventScroll: true })
          })
        }}
      >
        {choosingModel ? <>
          {props.onResetRoute && <Button type="button" variant="ghost" size="sm" className="model-settings-option" aria-pressed={!props.modelOverride} onClick={() => { props.onResetRoute?.(); props.onClose(true) }}>
            {text('跟随 Agent / 默认', 'Follow Agent / defaults')}{!props.modelOverride && <Check aria-hidden="true" />}
          </Button>}
          <div className="relative m-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input ref={searchRef} value={query} onChange={event => setQuery(event.target.value)}
              aria-label={text('搜索模型或供应商', 'Search models or providers')}
              placeholder={text('搜索模型或供应商', 'Search models or providers')} className="h-9 pl-8 text-ui-sm" />
          </div>
          {groups.length === 0 && <p className="model-settings-note" role="status">{text('没有匹配的模型', 'No matching models')}</p>}
          {groups.map(([provider, models]) => {
            const open = isGroupOpen(provider, models)
            const selected = models.some(model => model.id === props.modelId)
            return <section key={provider} aria-label={provider}>
              <Button type="button" variant="ghost" size="sm" className="model-settings-provider" aria-expanded={open}
                aria-controls={`${props.id}-group-${provider}`} data-open={open || undefined} data-selected={selected || undefined}
                onClick={() => setGroupOpen(current => ({ ...current, [provider]: !open }))}>
                <ChevronRight aria-hidden="true" />
                <span>{provider}</span>
                <span className="model-settings-count">{models.length}</span>
              </Button>
              {open && <div id={`${props.id}-group-${provider}`}>
                {models.map(model => {
                  // The group header already shows the provider, and the catalog label is
                  // "provider / model", so strip the prefix and show the model name once.
                  const prefix = `${provider} / `
                  const name = model.label?.startsWith(prefix) ? model.label.slice(prefix.length) : (model.model || model.label)
                  return <Button key={model.id} type="button" variant="ghost" size="sm" className="model-settings-option"
                    aria-pressed={model.id === props.modelId} title={model.label}
                    onClick={() => { props.onModelSelect(model.id); props.onClose(true) }}>
                    <span><span className="model-settings-name">{name}</span></span>
                    {model.id === props.modelId && <Check aria-hidden="true" />}
                  </Button>
                })}
              </div>}
            </section>
          })}
        </> : <>
          <Button type="button" variant="ghost" size="sm" className="model-settings-option" aria-pressed={!props.modelOverride} onClick={() => props.onResetRoute?.()}>
            <span>{text('跟随 Agent / 默认', 'Follow Agent / defaults')}</span>
            {!props.modelOverride && <Check aria-hidden="true" />}
          </Button>
          <Button ref={modelRowRef} type="button" variant="ghost" size="sm" className="model-settings-row" onClick={() => setChoosingModel(true)}>
            <Sparkles aria-hidden="true" /><span>{text('手动覆盖模型', 'Override model')}</span>
            <span className="model-settings-value" title={fullLabel}>{fullLabel || text('选择模型', 'Choose model')}</span>
            <ChevronRight aria-hidden="true" />
          </Button>
          <p className="model-settings-note" role="status">
            {props.modelOverride
              ? props.imageMode
                ? text('手动覆盖生图模型，保留角色提示；不影响聊天路由。', 'Image model overridden; Agent identity is retained. Chat routing is unchanged.')
                : text('手动覆盖使用单模型（含图片），保留角色提示；不影响生图路由。', 'Manual override uses one model, including for images, and retains Agent identity. Image generation routing is unchanged.')
              : text('模型来自「模型源」的默认配置；Agent 角色在输入框底栏切换。', 'Models come from the model source defaults; switch the Agent from the composer bar.')}
          </p>
          <p className="model-settings-note">{fullLabel}</p>
        </>}
      </PopoverContent>
    </Popover>
  )
}
