import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { Check, ChevronRight, Search } from 'lucide-react'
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
  /** 这场对话手动指定过模型 —— 只有这时才给一条「回到模型源默认」的退路。 */
  modelOverride: boolean
  onResetRoute?: () => void
  onModelSelect: (id: string) => void
  onClose: (restoreFocus?: boolean) => void
}

/**
 * 模型浮层：**只有一层** —— 打开就是模型清单，点哪枚就用哪枚。
 *
 * 这里原先分两级：先看「跟随 Agent / 默认」还是「手动覆盖模型」，点进后者才看到清单。
 * 但 Agent 早就不持有模型了（模型只认「设置 · 模型源」的默认项，见 chat/routing.ts），
 * 所以「跟随 Agent」这一层是空概念：用户在输入框下方选模型，选的就是这一轮用谁。
 * 保留「手动覆盖」这一档状态只是为了路由（带图要能自动换视觉模型），不必让用户看见。
 *
 * 唯一还需要露出来的是撤掉手动指定：固定下来的模型不会自己回到自动路由，
 * 所以在清单末尾给一条低调的「回到模型源默认」，且只在这个状态下出现。
 */
export function ModelSettingsPopover(props: ModelSettingsPopoverProps) {
  const { locale } = useLanguage()
  const text = (zh: string, en: string) => locale === 'zh' ? zh : en
  const [groupOpen, setGroupOpen] = useState<Record<string, boolean>>({})
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const selectedRef = useRef<HTMLButtonElement>(null)
  const positionedRef = useRef(false)
  const closeRef = useRef(props.onClose)
  closeRef.current = props.onClose
  // 浮层里不裁剪：模型按钮上只留模型名（宽度只有 11rem），这里空间够，完整名称给「退路」那条挂 title。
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

  const positionSelected = useCallback(() => {
    const content = contentRef.current
    const selected = selectedRef.current
    if (positionedRef.current || !content || !selected) return
    const contentRect = content.getBoundingClientRect()
    const selectedRect = selected.getBoundingClientRect()
    content.scrollTop += selectedRect.top - contentRect.top - (content.clientHeight - selectedRect.height) / 2
    positionedRef.current = true
  }, [])

  useLayoutEffect(() => {
    if (query) return
    const frame = requestAnimationFrame(positionSelected)
    return () => cancelAnimationFrame(frame)
  }, [groups, query, positionSelected])

  return (
    <Popover open onOpenChange={next => { if (!next) closeRef.current(false) }}>
      {/* 触发按钮长在输入区里（跨组件），所以用虚拟锚点定位，不再手算 fixed 坐标。 */}
      <PopoverAnchor virtualRef={props.anchorRef} />
      <PopoverContent
        ref={contentRef}
        id={props.id}
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        role="dialog"
        aria-label={text('选择模型', 'Choose model')}
        className="model-settings-popover z-[140] max-h-(--radix-popover-content-available-height) w-[360px] max-w-[calc(100vw-2rem)] gap-0"
        onEscapeKeyDown={() => closeRef.current(true)}
        onOpenAutoFocus={event => {
          event.preventDefault()
          requestAnimationFrame(() => {
            if (selectedRef.current) selectedRef.current.focus({ preventScroll: true })
            else searchRef.current?.focus({ preventScroll: true })
            positionSelected()
          })
        }}
      >
        <div className="relative m-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input ref={searchRef} value={query} onChange={event => setQuery(event.target.value)}
            aria-label={text('搜索模型或供应商', 'Search models or providers')}
            placeholder={text('搜索模型或供应商', 'Search models or providers')} className="h-9 pl-8 text-ui-sm" />
        </div>
        {groups.length === 0 && <p className="model-settings-note" role="status">{text('没有匹配的模型', 'No matching model')}</p>}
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
                return <Button key={model.id} ref={model.id === props.modelId ? selectedRef : undefined} type="button" variant="ghost" size="sm" className="model-settings-option"
                  aria-pressed={model.id === props.modelId} title={model.label}
                  onClick={() => { props.onModelSelect(model.id); props.onClose(true) }}>
                  <span><span className="model-settings-name">{name}</span></span>
                  {model.id === props.modelId && <Check aria-hidden="true" />}
                </Button>
              })}
            </div>}
          </section>
        })}
        {/* 手动指定过的才有这条退路：它撤回的是「固定这一枚」，回到模型源按请求自动路由
            （对话默认模型 / 带图视觉模型 / 生图默认图片模型）。 */}
        {props.onResetRoute && props.modelOverride && (
          <Button type="button" variant="ghost" size="sm" className="model-settings-footer" title={fullLabel}
            onClick={() => { props.onResetRoute?.(); props.onClose(true) }}>
            <span>{text('回到模型源默认', 'Back to the model source default')}</span>
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}
