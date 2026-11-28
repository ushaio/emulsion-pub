// 系统设置 · 模型配置左栏：模型源列表 + 默认模型选择

import { ScrollArea } from '@/components/ui/scroll-area'
import { Bot, FileText, Plus, Server, Sparkles } from 'lucide-react'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { AiViewTabs } from './AiViewTabs'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { ProviderTypeIcon } from './ProviderTypeIcon'
import { aiProviderIconKey, isProviderConfigured, toModelId, type AiConfig, type AiProviderConfig, type AiSettingsView } from './config'

function buildModelOptions(aiConfig: AiConfig, providerIds: string[], key: 'models' | 'image_models') {
  return providerIds.flatMap(providerId => {
    const provider = aiConfig.providers[providerId]
    // 停用的模型源不进默认模型候选：选它等于选一个必然报错的模型。
    if (!provider || provider.disabled) return []
    return provider[key]
      .filter(model => model.trim())
      .map(model => ({ value: toModelId(providerId, model.trim()), label: `${providerId} / ${model.trim()}` }))
  })
}

export function ProviderList({ aiConfig, providerIds, selectedId, onSelect, onAdd, onDefaultImageModelChange, view, onViewChange }: {
  aiConfig: AiConfig
  providerIds: string[]
  selectedId: string | null
  onSelect: (providerId: string) => void
  onAdd: () => void
  onDefaultImageModelChange: (value: string) => void
  /** 左栏面板头：模型源 / Agent / 提示词 视图切换（与 Agent 扩展页同款，只占左侧区域） */
  view: AiSettingsView
  onViewChange: (view: AiSettingsView) => void
}) {
  return (
    <aside className="flex w-64 shrink-0 flex-col overflow-hidden border-r bg-card" style={{ borderColor: 'var(--border)' }}>
      <div className="shrink-0 border-b p-3" style={{ borderColor: 'var(--border)' }}>
        <AiViewTabs view={view} onViewChange={onViewChange} />
      </div>

      <ScrollArea className="min-h-0 flex-1" contentClassName="p-2">
        {providerIds.length === 0 ? (
          <div className="flex flex-col items-center gap-3 p-6 text-center">
            <span className="flex size-10 items-center justify-center rounded-lg" style={{ backgroundColor: 'var(--muted)' }}>
              <Server size={18} style={{ color: 'var(--muted-foreground)' }} />
            </span>
            <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>暂无模型源，点击下方添加</p>
          </div>
        ) : (
          <div className="space-y-0.5">
            {providerIds.map(providerId => (
              <ProviderListItem
                key={providerId}
                id={providerId}
                provider={aiConfig.providers[providerId]}
                selected={selectedId === providerId}
                isDefault={aiConfig.default_image_model.startsWith(`${providerId}:`)}
                onClick={() => onSelect(providerId)}
              />
            ))}
          </div>
        )}
      </ScrollArea>

      <div className="shrink-0 space-y-3 border-t p-3" style={{ borderColor: 'var(--border)' }}>
        <div className="space-y-2">
          <div>
            <Label className="mb-1 block text-[10px] font-medium" style={{ color: 'var(--muted-foreground)' }}>默认图片模型</Label>
            <SelectDropdown
              value={aiConfig.default_image_model}
              options={buildModelOptions(aiConfig, providerIds, 'image_models')}
              onChange={value => onDefaultImageModelChange(String(value))}
              placeholder="请选择图片模型"
              clearLabel="未设置默认图片模型"
              emptyText="请先标记图片生成模型"
              ariaLabel="默认图片生成模型"
              placement="top"
            />
          </div>
          <p className="text-[10px] leading-4" style={{ color: 'var(--muted-foreground)' }}>
            生图用这里的默认图片模型；带图片的对话会先挑模型里标记了「视觉理解」的那个。对话模型没有默认值——新开一轮沿用你上一次在输入区选的那个。
          </p>
        </div>
        <Button onClick={onAdd} variant="outline" size="sm" className="w-full justify-center px-3 text-xs">
          <Plus size={14} /> 添加模型源
        </Button>
      </div>
    </aside>
  )
}

function ProviderListItem({ id, provider, selected, isDefault, onClick }: {
  id: string
  provider: AiProviderConfig
  selected: boolean
  isDefault: boolean
  onClick: () => void
}) {
  const configured = isProviderConfigured(provider)
  const modelCount = provider.models.filter(model => model.trim()).length
  return (
    <Button onClick={onClick} variant="ghost" size="default"
      className={`h-auto w-full justify-start gap-2.5 rounded-lg px-2 py-2 text-left ${selected ? '' : 'hover:bg-secondary'}`}
      style={{ backgroundColor: selected ? 'var(--accent)' : 'transparent' }}>
      {/* 图标用该模型源的供应商类型标志：四五个模型源排在一起时，通用服务器图标
          和「默认对话模型」下拉里的类型图标对不上号，只能靠名字认出来。 */}
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md"
        style={{
          backgroundColor: selected ? 'color-mix(in srgb, var(--accent-foreground) 14%, transparent)' : 'var(--muted)',
          color: selected ? 'var(--accent-foreground)' : 'var(--muted-foreground)',
        }}>
        <ProviderTypeIcon icon={aiProviderIconKey(provider.type)} size={14} />
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="truncate text-xs font-medium" style={{ color: selected ? 'var(--accent-foreground)' : 'var(--foreground)' }}>{id}</span>
        {isDefault && (
          <span className="shrink-0 rounded px-1 py-px text-[9px] font-medium"
            style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 14%, transparent)', color: 'var(--primary)' }}>默认</span>
        )}
        {/* 状态挂在名字右侧靠右：副标题行留给模型数量，停用/未配置这类状态一眼就能扫到。 */}
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[10px]"
          style={{ color: selected ? 'color-mix(in srgb, var(--accent-foreground) 72%, transparent)' : 'var(--muted-foreground)' }}>
          <span className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: provider.disabled ? 'var(--muted-foreground)' : configured ? '#4f9d69' : 'var(--muted-foreground)' }} />
          {provider.disabled ? '已停用' : configured ? `${modelCount} 个模型` : '未配置'}
        </span>
      </span>
    </Button>
  )
}
