import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Braces,
  Check,
  Eye,
  Image as ImageIcon,
  MessageSquareText,
  Search,
  Wrench,
  X,
} from 'lucide-react'
import type { StoryAiModelOption } from '@/lib/api/types'
import { useLanguage } from '@/contexts/LanguageContext'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

type ModelPickerDialogProps = {
  open: boolean
  mode: 'chat' | 'image'
  models: StoryAiModelOption[]
  selectedModel: string
  onSelect: (modelId: string) => void
  onClose: () => void
}

function formatContextWindow(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return `${new Intl.NumberFormat('en-US').format(value)} tokens`
}

function providerLabel(model: StoryAiModelOption): string {
  return model.provider?.trim() || 'Other'
}

function modelName(model: StoryAiModelOption): string {
  return model.model?.trim() || model.label
}

function Capability({ icon: Icon, children, active = true }: {
  icon: typeof Eye
  children: ReactNode
  active?: boolean
}) {
  return (
    <Badge
      variant={active ? 'secondary' : 'outline'}
      className={active
        ? 'gap-1 rounded px-1.5 py-0.5 text-[10px] font-normal text-foreground'
        : 'gap-1 rounded px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground opacity-65'}
    >
      <Icon className="size-[11px]" />
      {children}
    </Badge>
  )
}

function ModelRow({ model, selected, mode, onSelect }: {
  model: StoryAiModelOption
  selected: boolean
  mode: 'chat' | 'image'
  onSelect: () => void
}) {
  const { locale } = useLanguage()
  const zh = locale === 'zh'
  const supportsImageOutput = model.capabilities?.includes('image') === true
  const inputLabels = model.vision ? (zh ? '文本、图片' : 'Text, images') : (zh ? '文本' : 'Text')
  const outputLabels = mode === 'image' || supportsImageOutput ? (zh ? '图片' : 'Images') : (zh ? '文本' : 'Text')

  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onSelect}
      aria-pressed={selected}
      className={`h-auto w-full justify-start rounded-none border-b px-4 py-3 text-left last:border-b-0 ${selected ? 'bg-primary/5' : ''}`}
    >
      <div className="flex w-full items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="break-all text-xs font-medium text-foreground" title={model.label}>
            {model.label}
          </div>
          {modelName(model) !== model.label && (
            <div className="mt-0.5 break-all font-mono text-[10px] text-muted-foreground">
              {modelName(model)}
            </div>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Capability icon={MessageSquareText}>{zh ? '输入：' : 'Input: '}{inputLabels}</Capability>
            <Capability icon={mode === 'image' ? ImageIcon : MessageSquareText}>{zh ? '输出：' : 'Output: '}{outputLabels}</Capability>
            <Capability icon={Eye} active={model.vision}>{zh ? '视觉' : 'Vision'}</Capability>
            <Capability icon={Wrench} active={model.tools}>{zh ? '工具调用' : 'Tools'}</Capability>
            <Capability icon={Braces} active={model.structuredOutput}>{zh ? '结构化' : 'Structured output'}</Capability>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span>{zh ? '上下文：' : 'Context: '}{formatContextWindow(model.contextWindow)}</span>
            {model.model && <span>{zh ? '模型 ID：' : 'Model ID: '}{model.model}</span>}
          </div>
        </div>
        <span className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border ${selected ? 'border-primary text-primary' : 'border-border text-transparent'}`}>
          <Check className="size-[13px]" />
        </span>
      </div>
    </Button>
  )
}

export function ModelPickerDialog({ open, mode, models, selectedModel, onSelect, onClose }: ModelPickerDialogProps) {
  const { locale } = useLanguage()
  const zh = locale === 'zh'
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)

  // 每次打开都从空搜索词开始（Dialog 关闭会卸载内容，这里保留旧的清空语义）
  useEffect(() => {
    if (open) setQuery('')
  }, [open])

  const groups = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    const filtered = models.filter(model => {
      if (!normalizedQuery) return true
      return [model.label, model.model, model.provider]
        .filter(Boolean)
        .some(value => value!.toLowerCase().includes(normalizedQuery))
    })
    const grouped = new Map<string, StoryAiModelOption[]>()
    for (const model of filtered) {
      const provider = providerLabel(model)
      const current = grouped.get(provider) || []
      current.push(model)
      grouped.set(provider, current)
    }
    return [...grouped.entries()].sort(([left], [right]) => left.localeCompare(right))
  }, [models, query])

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onClose() }}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          // 打开即聚焦搜索框（原先手写的 rAF 聚焦在这里由 Radix 的自动聚焦时机承担）
          event.preventDefault()
          requestAnimationFrame(() => searchRef.current?.focus())
        }}
        className="desktop-dialog-surface z-[140] flex max-h-[min(80dvh,720px)] sm:max-w-4xl flex-col gap-0 overflow-hidden p-0"
      >
        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            {mode === 'image' ? <ImageIcon className="size-4" /> : <MessageSquareText className="size-4" />}
          </div>
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-sm font-semibold">
              {zh ? `选择${mode === 'image' ? '图片' : '对话'}模型` : `Choose ${mode === 'image' ? 'an image' : 'a chat'} model`}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs text-muted-foreground">
              {zh ? '按供应商查看模型能力与配置参数' : 'Browse model capabilities by provider'}
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" onClick={onClose} className="text-muted-foreground" aria-label={zh ? '关闭模型选择' : 'Close model picker'}>
            <X />
          </Button>
        </div>

        <div className="border-b border-border px-4 py-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={query}
              onChange={event => setQuery(event.target.value)}
              aria-label={zh ? '搜索模型或供应商' : 'Search models or providers'}
              placeholder={zh ? '搜索模型或供应商' : 'Search models or providers'}
              className="h-10 pl-9 pr-3 text-sm"
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">
          {groups.length === 0 ? (
            <div role="status" className="flex min-h-32 items-center justify-center px-6 text-sm text-muted-foreground">
              {zh ? '没有匹配的模型，试试其他关键词' : 'No matching models. Try another search.'}
            </div>
          ) : groups.map(([provider, providerModels]) => (
            <section key={provider}>
              <div className="sticky top-0 z-10 border-b border-border bg-muted px-4 py-2 text-xs font-medium text-muted-foreground">{provider}</div>
              {providerModels.map(model => (
                <ModelRow key={model.id} model={model} mode={mode} selected={model.id === selectedModel} onSelect={() => { onSelect(model.id); onClose() }} />
              ))}
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
