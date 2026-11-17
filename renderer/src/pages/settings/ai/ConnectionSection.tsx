// 系统设置 · 模型配置：连接（地址、Key、供应商类型）+ 官方参数来源

import { useState } from 'react'
import { Eye, EyeOff, RefreshCw } from 'lucide-react'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Input } from '@/components/ui/input'
import { Field, inputClass, inputStyle } from '@/pages/settings/shared'
import { AiSection } from './AiSection'
import { ProviderTypeIcon } from './ProviderTypeIcon'
import { formatCatalogTimestamp, type CatalogProviderOption, type CatalogStatus } from './catalog'
import { AI_PROVIDER_TYPES, normalizeAiProviderType, type AiProviderConfig } from './config'

export function ConnectionSection({ provider, catalogProviders, catalogStatus, onChange, onCatalogProviderChange, onRefreshCatalog }: {
  provider: AiProviderConfig
  catalogProviders: CatalogProviderOption[]
  catalogStatus: CatalogStatus | null
  onChange: (patch: Partial<AiProviderConfig>) => void
  onCatalogProviderChange: (catalogProviderId: string) => void
  onRefreshCatalog: () => void
}) {
  const [showKey, setShowKey] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  const catalogOptions = catalogProviders.map(item => ({
    value: item.id,
    label: `${item.name}（${item.modelCount}）`,
  }))

  // 供应商类型：换成带默认接入点的类型（如阿里百炼）时顺手把「API 地址」也填上，省掉用户去文档里找；
  // 这只是个初值 —— 输入框照旧可编辑，用户改成自己的域名 / 地域即可。
  const currentType = AI_PROVIDER_TYPES.find(item => item.value === provider.type) ?? AI_PROVIDER_TYPES[0]
  const handleProviderTypeChange = (value: string | string[]) => {
    const next = normalizeAiProviderType(String(value))
    const preset = AI_PROVIDER_TYPES.find(item => item.value === next)?.baseUrl
    onChange(preset ? { type: next, base_url: preset } : { type: next })
  }

  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await Promise.resolve(onRefreshCatalog())
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <AiSection label="连接">
      {/* 四个字段排成 2×2 栅格：地址 / Key 一行，供应商类型 / 官方参数来源一行。
          早先后两个字段各自占满整行、供应商类型还额外限宽（max-w-xs），一页里出现三种字段宽度、
          右边缘各落一处；对齐到同一套栅格后，字段宽度与右边界都统一了。 */}
      <div className="grid gap-x-4 gap-y-4 lg:grid-cols-2">
        <Field label="API 地址">
          <Input type="text" value={provider.base_url} spellCheck={false}
            onChange={e => onChange({ base_url: e.target.value })}
            className={`${inputClass} font-mono`} style={inputStyle} />
        </Field>
        <Field label="API Key">
          <InputGroup className={inputClass} style={inputStyle}>
            <InputGroupInput type={showKey ? 'text' : 'password'} value={provider.api_key}
              onChange={e => onChange({ api_key: e.target.value })}
              className="h-8.5 pr-9 text-xs md:text-xs" />
            <InputGroupAddon align="inline-end">
              <InputGroupButton type="button" variant="ghost" size="icon-xs" onClick={() => setShowKey(prev => !prev)}
                className="rounded p-0.5"
                style={{ color: 'var(--muted-foreground)' }} aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}>
                {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </Field>

        <Field label="供应商类型">
          <SelectDropdown
            value={provider.type}
            options={AI_PROVIDER_TYPES.map(item => ({
              value: item.value,
              label: item.label,
              icon: <ProviderTypeIcon icon={item.icon} />,
            }))}
            onChange={handleProviderTypeChange}
            placeholder="兼容 OpenAI API"
            ariaLabel="供应商类型"
          />
          <p className="mt-1 text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>{currentType.hint}</p>
        </Field>

        <Field label="官方参数来源">
          <div className="flex items-center gap-2">
            <SelectDropdown
              value={provider.catalog_provider}
              options={catalogOptions}
              onChange={value => onCatalogProviderChange(String(value))}
              placeholder="自动判断"
              clearLabel="自动判断"
              emptyText="模型目录不可用"
              ariaLabel="models.dev 官方参数来源"
              className="min-w-0 flex-1"
            />
            <Button type="button" variant="outline" size="sm" onClick={() => void handleRefresh()} disabled={refreshing}
              className="h-8 shrink-0 gap-1.5 px-2.5 text-xs"
              style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}
              title="重新拉取 models.dev 模型目录">
              <RefreshCw size={13} className={refreshing ? 'animate-spin' : undefined} />
              刷新目录
            </Button>
          </div>
          <CatalogStatusLine status={catalogStatus} />
        </Field>
      </div>
    </AiSection>
  )
}

function CatalogStatusLine({ status }: { status: CatalogStatus | null }) {
  if (!status) return null

  if (!status.available) {
    return (
      <p className="mt-1 text-[11px]" style={{ color: '#b45309' }}>
        模型目录不可用{status.error ? `：${status.error}` : ''}，参数需手动填写
      </p>
    )
  }

  const fetchedAt = formatCatalogTimestamp(status.fetchedAt)
  return (
    <p className="mt-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
      目录含 {status.modelCount} 个模型 / {status.providerCount} 个来源
      {fetchedAt ? ` · 更新于 ${fetchedAt}` : ''}
      {status.stale ? ' · 缓存已过期，刷新可获取最新' : ''}
      {status.warning ? ` · ${status.warning}` : ''}
    </p>
  )
}
