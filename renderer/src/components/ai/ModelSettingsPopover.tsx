import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { Boxes, CircleCheck, RefreshCw, Search, Star } from 'lucide-react'
import type { EditorAiReasoningEffort } from '@mo-gallery/ai-agent'
import { useLanguage } from '@/contexts/LanguageContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ProviderTypeIcon } from '@/pages/settings/ai/ProviderTypeIcon'
import { aiProviderIconKey } from '@/pages/settings/ai/config'
import { usePreferences } from '@/store/preferences'
import './ModelSettingsPopover.css'

/**
 * 浮层用到的模型字段：`provider` 是供应商/模型来源（左栏与分组标题），`label` 是显示名，
 * `model` 是模型名，`providerType`（desktop 侧补充）只用来选左栏的供应商品牌图标。
 * 放宽成结构类型之后，桌面模型源目录与 CLI 自己的模型清单可以走同一个浮层。
 */
export type ModelSettingsModelOption = {
  id: string
  label?: string
  model?: string
  provider?: string
  providerType?: string
}

type Reasoning = EditorAiReasoningEffort | 'default'
// 与共享协议保持一致：default 表示不额外指定（请求里省略该字段），其余三档原样下发。
const REASONING_OPTIONS: readonly Reasoning[] = ['default', 'low', 'medium', 'high']
/** 左栏「收藏」项的哨兵值：供应商名称来自配置，不会撞上这个带 NUL 的字符串。 */
const FAVORITES_SOURCE = '\u0000favorites'

type ProviderGroup = { provider: string; models: ModelSettingsModelOption[] }

type ModelSettingsPopoverProps = {
  id: string
  anchorRef: RefObject<HTMLButtonElement | null>
  models: ModelSettingsModelOption[]
  modelId: string
  onModelSelect: (id: string) => void
  onClose: (restoreFocus?: boolean) => void
  /** 当前思考强度；与 onReasoningChange 成对传入才显示右侧「推理」栏。 */
  reasoning?: Reasoning
  onReasoningChange?: (value: Reasoning) => void
  /** 重新拉取模型清单（搜索栏右侧的刷新按钮）；不传则隐藏刷新按钮。 */
  onRefresh?: () => void | Promise<void>
}

function providerOf(model: ModelSettingsModelOption, fallback: string): string {
  return model.provider?.trim() || fallback
}

function groupByProvider(models: ModelSettingsModelOption[], fallback: string): ProviderGroup[] {
  const groups = new Map<string, ModelSettingsModelOption[]>()
  for (const model of models) {
    const provider = providerOf(model, fallback)
    const group = groups.get(provider) ?? []
    group.push(model)
    groups.set(provider, group)
  }
  return [...groups.entries()].map(([provider, groupModels]) => ({ provider, models: groupModels }))
}

function modelDisplayName(model: ModelSettingsModelOption, provider: string): string {
  // 目录里的 label 是「供应商 / 模型名」，而分组标题已经写着供应商，正文只留模型名。
  const prefix = `${provider} / `
  if (model.label?.startsWith(prefix)) return model.label.slice(prefix.length)
  return model.model || model.label || model.id
}

function ProviderGlyph({ models }: { models: ModelSettingsModelOption[] }) {
  const providerType = models.find(model => model.providerType)?.providerType
  if (providerType) return <ProviderTypeIcon icon={aiProviderIconKey(providerType)} size={16} />
  return <Boxes aria-hidden="true" />
}

export function ModelSettingsPopover(props: ModelSettingsPopoverProps) {
  const { locale, t } = useLanguage()
  const text = (zh: string, en: string) => locale === 'zh' ? zh : en
  const favoriteModelIds = usePreferences(state => state.favoriteModelIds)
  const toggleFavoriteModel = usePreferences(state => state.toggleFavoriteModel)
  const favoriteIds = useMemo(() => new Set(Array.isArray(favoriteModelIds) ? favoriteModelIds : []), [favoriteModelIds])
  const [query, setQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const selectedRef = useRef<HTMLButtonElement>(null)
  const positionedRef = useRef(false)
  const closeRef = useRef(props.onClose)
  closeRef.current = props.onClose

  const otherLabel = text('其他', 'Other')
  const providerGroups = useMemo(() => groupByProvider(props.models, otherLabel), [props.models, otherLabel])
  const providerNames = useMemo(() => providerGroups.map(group => group.provider), [providerGroups])
  const [activeSource, setActiveSource] = useState(() => {
    const current = props.models.find(model => model.id === props.modelId)
    if (current) return providerOf(current, otherLabel)
    return providerNames[0] ?? FAVORITES_SOURCE
  })
  // 刷新后供应商可能被删掉：失效的选择回落到第一位，没有任何供应商时停在「收藏」。
  const source = activeSource === FAVORITES_SOURCE || providerNames.includes(activeSource)
    ? activeSource
    : (providerNames[0] ?? FAVORITES_SOURCE)
  const normalizedQuery = query.trim().toLowerCase()

  const visibleGroups = useMemo(() => {
    // 搜索横跨全部供应商与收藏，分组仍按供应商排。
    if (normalizedQuery) {
      const matched = props.models.filter(model =>
        [model.label, model.model, model.provider, model.id]
          .some(value => value?.toLowerCase().includes(normalizedQuery)))
      return groupByProvider(matched, otherLabel)
    }
    if (source === FAVORITES_SOURCE) {
      return groupByProvider(props.models.filter(model => favoriteIds.has(model.id)), otherLabel)
    }
    return providerGroups.filter(group => group.provider === source)
  }, [favoriteIds, normalizedQuery, otherLabel, props.models, providerGroups, source])

  const positionSelected = useCallback(() => {
    const viewport = viewportRef.current
    const selected = selectedRef.current
    if (positionedRef.current || !viewport || !selected) return
    const viewportRect = viewport.getBoundingClientRect()
    const selectedRect = selected.getBoundingClientRect()
    viewport.scrollTop += selectedRect.top - viewportRect.top - (viewport.clientHeight - selectedRect.height) / 2
    positionedRef.current = true
  }, [])

  useLayoutEffect(() => {
    if (normalizedQuery) return
    const frame = requestAnimationFrame(positionSelected)
    return () => cancelAnimationFrame(frame)
  }, [normalizedQuery, positionSelected, source])

  const selectSource = (next: string) => {
    setActiveSource(next)
    setQuery('')
    requestAnimationFrame(() => {
      if (viewportRef.current) viewportRef.current.scrollTop = 0
    })
  }

  const handleRefresh = async () => {
    if (!props.onRefresh || refreshing) return
    setRefreshing(true)
    try {
      await props.onRefresh()
    } finally {
      setRefreshing(false)
    }
  }

  const showReasoning = Boolean(props.reasoning && props.onReasoningChange && REASONING_OPTIONS.includes(props.reasoning))
  const reasoningValue: Reasoning = props.reasoning ?? 'default'
  const reasoningLabel = (value: Reasoning) => value === 'low' ? t('admin.ai_reasoning_low')
    : value === 'medium' ? t('admin.ai_reasoning_medium')
      : value === 'high' ? t('admin.ai_reasoning_high')
        : t('admin.ai_reasoning_default')

  return (
    <Popover open onOpenChange={next => { if (!next) closeRef.current(false) }}>
      {/* 触发按钮长在输入区里（跨组件），所以用虚拟锚点定位，不再手算 fixed 坐标。 */}
      <PopoverAnchor virtualRef={props.anchorRef} />
      <PopoverContent
        id={props.id}
        side="top"
        align="end"
        sideOffset={8}
        collisionPadding={8}
        role="dialog"
        aria-label={text('选择模型与思考强度', 'Choose model and reasoning effort')}
        className="model-settings-popover model-picker-popover z-[140]"
        data-reasoning={showReasoning || undefined}
        onEscapeKeyDown={() => closeRef.current(true)}
        onOpenAutoFocus={event => {
          event.preventDefault()
          requestAnimationFrame(() => {
            searchRef.current?.focus({ preventScroll: true })
            positionSelected()
          })
        }}
      >
        <div className="model-picker">
          <nav className="model-picker-rail" aria-label={text('模型供应商', 'Model providers')}>
            <Button
              type="button" variant="ghost" size="icon-sm" className="model-picker-rail-item"
              aria-pressed={source === FAVORITES_SOURCE}
              title={text('收藏', 'Favorites')} aria-label={text('收藏', 'Favorites')}
              onClick={() => selectSource(FAVORITES_SOURCE)}
            >
              <Star aria-hidden="true" className="model-picker-rail-star" />
            </Button>
            {providerGroups.map(group => (
              <Button
                key={group.provider} type="button" variant="ghost" size="icon-sm" className="model-picker-rail-item"
                aria-pressed={source === group.provider}
                title={group.provider} aria-label={group.provider}
                onClick={() => selectSource(group.provider)}
              >
                <span className="model-picker-rail-glyph" aria-hidden="true"><ProviderGlyph models={group.models} /></span>
              </Button>
            ))}
          </nav>

          <div className="model-picker-main">
            <div className="model-picker-search">
              <Search className="model-picker-search-icon" aria-hidden="true" />
              <Input
                ref={searchRef} value={query} onChange={event => setQuery(event.target.value)}
                aria-label={text('搜索模型或供应商', 'Search models or providers')}
                placeholder={text('搜索模型或供应商', 'Search models or providers')}
                className="model-picker-search-input"
              />
              {props.onRefresh && (
                <Button
                  type="button" variant="ghost" size="icon-xs" className="model-picker-refresh" disabled={refreshing}
                  aria-label={text('刷新模型列表', 'Refresh models')} title={text('刷新模型列表', 'Refresh models')}
                  onClick={() => void handleRefresh()}
                >
                  <RefreshCw aria-hidden="true" className={refreshing ? 'animate-spin' : undefined} />
                </Button>
              )}
            </div>

            <ScrollArea
              className="model-picker-list" viewportRef={viewportRef} contentClassName="model-picker-list-content"
              aria-label={text('模型列表', 'Model list')}
            >
              {visibleGroups.length === 0 ? (
                <p className="model-picker-empty" role="status">
                  {normalizedQuery
                    ? text('没有匹配的模型', 'No matching models')
                    : source === FAVORITES_SOURCE
                      ? <>{text('还没有收藏的模型', 'No favorite models yet')}<span>{text('点模型右侧的星标即可收藏', 'Star a model to keep it here')}</span></>
                      : text('这个供应商下没有可用模型', 'No models available for this provider')}
                </p>
              ) : visibleGroups.map(group => (
                <section key={group.provider} aria-label={group.provider} className="model-picker-group">
                  <p className="model-picker-group-title">{group.provider}</p>
                  {group.models.map(model => {
                    const selected = model.id === props.modelId
                    const favorite = favoriteIds.has(model.id)
                    const name = modelDisplayName(model, group.provider)
                    const secondary = model.id !== name ? model.id : (model.model && model.model !== name ? model.model : '')
                    return (
                      <div key={model.id} className="model-picker-row" data-selected={selected || undefined}>
                        <Button
                          ref={selected ? selectedRef : undefined}
                          type="button" variant="ghost" size="sm" className="model-picker-option"
                          aria-pressed={selected} title={model.label || model.id}
                          onClick={() => props.onModelSelect(model.id)}
                        >
                          <span className="model-picker-option-name">{name}</span>
                          {secondary && <span className="model-picker-option-id">{secondary}</span>}
                        </Button>
                        <Button
                          type="button" variant="ghost" size="icon-xs" className="model-picker-fav"
                          aria-pressed={favorite}
                          aria-label={`${favorite ? text('取消收藏', 'Remove from favorites') : text('收藏', 'Favorite')}: ${name}`}
                          title={favorite ? text('取消收藏', 'Remove from favorites') : text('收藏', 'Favorite')}
                          onClick={() => toggleFavoriteModel(model.id)}
                        >
                          <Star aria-hidden="true" />
                        </Button>
                      </div>
                    )
                  })}
                </section>
              ))}
            </ScrollArea>
          </div>

          {showReasoning && (
            <div className="model-picker-reasoning" role="group" aria-label={text('推理', 'Reasoning')}>
              <p className="model-picker-reasoning-title">{text('推理', 'Reasoning')}</p>
              {REASONING_OPTIONS.map(value => {
                const active = reasoningValue === value
                return (
                  <Button
                    key={value} type="button" variant="ghost" size="sm" className="model-picker-reasoning-option"
                    aria-pressed={active} onClick={() => props.onReasoningChange?.(value)}
                  >
                    <span>{reasoningLabel(value)}</span>
                    {active && <CircleCheck aria-hidden="true" className="model-picker-check" />}
                  </Button>
                )
              })}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
