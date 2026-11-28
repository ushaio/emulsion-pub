// 系统设置 · 模型配置（AI 模型源）：左栏模型源列表 + 右栏连接 / 模型清单 / 服务发现

import { ScrollArea } from '@/components/ui/scroll-area'
import { useState } from 'react'
import { Plus, Sparkles } from 'lucide-react'
import { usePreferences } from '@/store/preferences'
import { t } from '@/lib/i18n'
import { Skeleton } from '@/components/admin/Skeleton'
import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { Button } from '@/components/ui/button'
import { ConnectionSection } from './ConnectionSection'
import { DiscoverySection } from './DiscoverySection'
import { ModelTable } from './ModelTable'
import { ProviderDetailHeader } from './ProviderDetailHeader'
import { ProviderList } from './ProviderList'
import { useAiConfig } from './useAiConfig'
import { AgentProfiles } from './AgentProfiles'
import { PromptProfiles } from './PromptProfiles'
import { WebSearchSettings } from './WebSearchSettings'
import type { AiSettingsView } from './config'

export function AiTab() {
  const { language } = usePreferences()
  const ai = useAiConfig()
  const [deleteProviderId, setDeleteProviderId] = useState<string | null>(null)
  const [view, setView] = useState<AiSettingsView>('providers')
  // 新建的模型源标识：详情头部据此自动进入重命名态
  const [createdProviderId, setCreatedProviderId] = useState<string | null>(null)

  const { aiConfig, providerIds, selectedId } = ai
  const provider = selectedId ? aiConfig.providers[selectedId] : null

  const handleAddProvider = () => setCreatedProviderId(ai.addProvider())

  // 手动切换模型源后不再自动进入重命名态
  const handleSelectProvider = (providerId: string) => {
    setCreatedProviderId(null)
    ai.selectProvider(providerId)
  }

  if (ai.loading) return <AiTabSkeleton />

  return (
    <div className="flex h-full min-h-0 flex-col">
      {view === 'agents' ? (
        <div className="min-h-0 flex-1">
          <AgentProfiles
            aiConfig={aiConfig}
            selectedAgentId={ai.selectedAgentId}
            onSelect={ai.selectAgent}
            onAdd={ai.addAgent}
            onRemove={ai.removeAgent}
            onUpdate={ai.updateAgent}
            dirty={ai.dirty}
            saving={ai.saving}
            onSave={() => void ai.save()}
            view={view}
            onViewChange={setView}
          />
        </div>
      ) : view === 'prompts' ? (
        <div className="min-h-0 flex-1">
          <PromptProfiles
            aiConfig={aiConfig}
            onUpdatePrompt={ai.updatePrompt}
            onRestorePrompts={ai.restorePrompts}
            dirty={ai.dirty}
            saving={ai.saving}
            onSave={() => void ai.save()}
            view={view}
            onViewChange={setView}
          />
        </div>
      ) : view === 'search' ? (
        <div className="min-h-0 flex-1">
          <WebSearchSettings
            aiConfig={aiConfig}
            onUpdateSearch={ai.setSearch}
            onSetEnabled={provider => void ai.setSearchEnabled(provider)}
            enabling={ai.enablingSearch}
            dirty={ai.dirty}
            saving={ai.saving}
            onSave={() => void ai.save()}
            testing={ai.testingSearch}
            onTest={() => void ai.testSearch()}
            view={view}
            onViewChange={setView}
          />
        </div>
      ) : (
      <div className="flex min-h-0 flex-1">
      <ProviderList
        aiConfig={aiConfig}
        providerIds={providerIds}
        selectedId={selectedId}
        onSelect={handleSelectProvider}
        onAdd={handleAddProvider}
        onDefaultImageModelChange={ai.setDefaultImageModel}
        view={view}
        onViewChange={setView}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {!provider || !selectedId ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6" style={{ color: 'var(--muted-foreground)' }}>
            <span className="flex size-14 items-center justify-center rounded-lg" style={{ backgroundColor: 'var(--muted)' }}>
              <Sparkles size={24} />
            </span>
            <p className="text-sm">暂无模型源，请先添加</p>
            <Button variant="outline" size="sm" onClick={handleAddProvider} className="gap-1.5 px-3 text-xs">
              <Plus size={14} /> 添加模型源
            </Button>
          </div>
        ) : (
          <>
            <ProviderDetailHeader
              key={selectedId}
              providerId={selectedId}
              provider={provider}
              isDefault={
                aiConfig.default_model.startsWith(`${selectedId}:`) ||
                aiConfig.default_image_model.startsWith(`${selectedId}:`)
              }
              dirty={ai.dirty}
              saving={ai.saving}
              autoEdit={createdProviderId === selectedId}
              onRename={nextId => ai.renameProvider(selectedId, nextId)}
              onRequestDelete={() => setDeleteProviderId(selectedId)}
              onSave={() => void ai.save()}
              onToggleEnabled={enabled => ai.updateProvider(selectedId, { disabled: !enabled })}
            />

            <ScrollArea className="min-h-0 flex-1" orientation="both">
              {/* 内容铺满右栏、只留 padding：早先 `mx-auto max-w-3xl` 把整块居中，
                  于是头部标题贴着左边缘（px-6）、表单却从中间开始，同一页里出现两条互不相关的竖向基线；
                  铺满后标题、字段、表格左边缘落在同一条线上，模型名那一列也有了伸开的余量。 */}
              <div className="space-y-8 px-6 py-6">
                <ConnectionSection
                  key={selectedId}
                  provider={provider}
                  catalogProviders={ai.catalogProviders}
                  catalogStatus={ai.catalogStatus}
                  onChange={patch => ai.updateProvider(selectedId, patch)}
                  onCatalogProviderChange={value => ai.setCatalogProvider(selectedId, value)}
                  onRefreshCatalog={() => void ai.refreshCatalog()}
                />

                <div className="space-y-4">
                  <ModelTable
                    providerId={selectedId}
                    provider={provider}
                    aiConfig={aiConfig}
                    specs={ai.specs}
                    autoFilling={ai.autoFilling}
                    fetching={ai.fetchingProvider === selectedId}
                    catalogAvailable={ai.catalogStatus?.available === true}
                    handlers={{
                      onModelChange: (index, value) => ai.updateModel(selectedId, index, value),
                      onModelCommit: model => ai.commitModelName(selectedId, model),
                      onContextWindowChange: (model, rawValue) => ai.updateContextWindow(selectedId, model, rawValue),
                      onMaxOutputTokensChange: (model, rawValue) => ai.updateMaxOutputTokens(selectedId, model, rawValue),
                      onToggleCapability: (model, capability, enabled) => ai.toggleCapability(selectedId, model, capability, enabled),
                      onRemoveModel: index => ai.removeModel(selectedId, index),
                      onRestoreAuto: model => void ai.restoreModelAuto(selectedId, model),
                      onAddModel: () => ai.addModel(selectedId),
                      onRefill: () => void ai.refillFromCatalog(selectedId),
                      onFetchModels: () => void ai.fetchModels(selectedId),
                    }}
                  />
                  <DiscoverySection
                    key={selectedId}
                    provider={provider}
                    candidates={ai.candidates}
                    onAddModels={names => ai.addModels(selectedId, names)}
                  />
                </div>
              </div>
            </ScrollArea>
          </>
        )}
      </div>

      <SimpleDeleteDialog
        isOpen={!!deleteProviderId}
        title="删除模型源"
        message={deleteProviderId ? `确定要删除模型源「${deleteProviderId}」吗？其模型配置与默认模型选择将一并移除。` : ''}
        onConfirm={() => {
          if (deleteProviderId) ai.removeProvider(deleteProviderId)
          setDeleteProviderId(null)
        }}
        onCancel={() => setDeleteProviderId(null)}
        t={(key) => t(key, language)}
      />
      </div>
      )}
    </div>
  )
}

function AiTabSkeleton() {
  return (
    <div className="flex h-full min-h-0">
      <aside className="w-64 shrink-0 space-y-2 border-r p-3" style={{ borderColor: 'var(--border)' }}>
        <div className="h-5 w-16 animate-pulse rounded" style={{ backgroundColor: 'var(--muted)' }} />
        {[0, 1, 2].map(index => (
          <div key={index} className="h-12 animate-pulse rounded-md" style={{ backgroundColor: 'var(--muted)' }} />
        ))}
      </aside>
      <div className="min-w-0 flex-1 space-y-5 p-6">
        <Skeleton className="h-7 w-44" />
        <Skeleton className="h-4 w-72" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    </div>
  )
}
