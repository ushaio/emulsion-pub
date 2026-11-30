import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, FileText, Image, LoaderCircle, MessageSquare, PenLine, RotateCcw, Tags } from 'lucide-react'
import { motion } from 'motion/react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Textarea } from '@/components/ui/textarea'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Skeleton } from '@/components/admin/Skeleton'
import { AI_SCENES, aiScene, aiScenePrompt, sceneDefaultLabel, sceneModelProblem, sceneProviderModels, splitSceneModel, type AiSceneId } from '@/lib/ai/scenes'
import { useRiseIn } from '@/lib/ui/motion-presets'
import { cn } from '@/lib/utils'
import { useAiScenes } from './ai/useAiScenes'

const SCENE_ICONS = { asset_tags: Tags, asset_description: Image, editor_polish: PenLine, essay_one_click: FileText, essay_interview: MessageSquare }
const DEFAULT_PROVIDER = '__scene_default__'

export function AiScenesTab({ onManageModels }: { onManageModels: () => void }) {
  const ai = useAiScenes()
  const [selected, setSelected] = useState<AiSceneId>('asset_tags')
  const [touched, setTouched] = useState<Partial<Record<AiSceneId, boolean>>>({})
  const [pendingAction, setPendingAction] = useState<'reload' | 'models' | null>(null)
  const promptRef = useRef<HTMLTextAreaElement>(null)
  const providerRef = useRef<HTMLButtonElement>(null)
  const modelRef = useRef<HTMLButtonElement>(null)
  const detailScrollRef = useRef<HTMLDivElement>(null)
  const riseIn = useRiseIn()

  // 切换场景后右栏回到顶部：滚动位置若沿用上一个场景，新内容会先停在半截、
  // 再被新的高度夹回去，看起来就是「切一下就抖一下」。
  useEffect(() => {
    detailScrollRef.current?.scrollTo({ top: 0 })
  }, [selected])

  if (ai.loading) return <div className="space-y-6 p-7" aria-label="正在读取场景配置"><Skeleton className="h-7 w-36" /><Skeleton className="h-12 w-full" /><Skeleton className="h-64 w-full" /></div>
  if (ai.failed || !ai.baseline || !ai.drafts || !ai.saved) return (
    <div className="p-7"><Alert variant="destructive"><AlertTitle>场景配置未能载入</AlertTitle><AlertDescription>请重新读取已保存的设置。</AlertDescription><Button variant="outline" onClick={ai.reload} className="mt-3">重新载入</Button></Alert></div>
  )

  const config = ai.baseline
  const scene = aiScene(selected)
  const definition = aiScenePrompt(selected)
  const draft = ai.drafts[selected]
  const [providerId, modelName] = splitSceneModel(draft.model)
  const provider = config.providers[providerId]
  const providers = Object.entries(config.providers)
  const models = provider ? sceneProviderModels(provider, scene) : []
  const modelProblem = sceneModelProblem(config, selected, draft.model)
  const showModelProblem = Boolean(modelProblem && (touched[selected] || draft.model === ai.saved[selected].model))
  const promptProblem = touched[selected] && !draft.prompt.trim()
  const isCustomPrompt = draft.prompt.trim() !== definition.defaultText.trim()
  const Icon = SCENE_ICONS[selected]

  const save = () => {
    setTouched(previous => ({ ...previous, ...Object.fromEntries(ai.dirtyIds.map(id => [id, true])) }))
    const invalid = ai.dirtyIds.find(id => !ai.drafts![id].prompt.trim() || sceneModelProblem(config, id, ai.drafts![id].model))
    if (invalid) {
      setSelected(invalid)
      requestAnimationFrame(() => {
        const invalidModel = sceneModelProblem(config, invalid, ai.drafts![invalid].model)
        if (!invalidModel) promptRef.current?.focus()
        else if (modelRef.current && !modelRef.current.disabled) modelRef.current.focus()
        else providerRef.current?.focus()
      })
      return
    }
    void ai.save()
  }

  return (
    <div className="@container/scenes flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b px-6 py-4">
        <h2 className="text-base font-semibold">场景配置</h2>
        <Button variant="ghost" size="sm" onClick={() => ai.dirtyIds.length ? setPendingAction('models') : onManageModels()} disabled={ai.saving}>管理 AI 提供商<ArrowUpRight /></Button>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-52 shrink-0 flex-col border-r bg-muted/20 @3xl/scenes:flex">
          <ScrollArea className="min-h-0 flex-1" contentClassName="space-y-5 px-3 py-5">
            <p className="px-3 text-xs leading-relaxed text-muted-foreground">切换场景会保留未保存的修改。</p>
            {['资源库', '写作'].map(group => (
              <div key={group}>
                <p className="mb-2 px-3 text-xs font-medium text-muted-foreground">{group}</p>
                <nav aria-label={`${group} AI 场景`} className="space-y-1">
                  {AI_SCENES.filter(item => item.group === group).map(item => {
                    const ItemIcon = SCENE_ICONS[item.id]
                    const itemDraft = ai.drafts![item.id]
                    const configured = itemDraft.model ? splitSceneModel(itemDraft.model)[0] : sceneDefaultLabel(item)
                    return (
                      <Button key={item.id} variant="ghost" aria-current={selected === item.id ? 'page' : undefined} onClick={() => setSelected(item.id)}
                        className={cn('h-auto w-full justify-start gap-2.5 px-3 py-3 text-left', selected === item.id && 'bg-accent text-accent-foreground')}>
                        <ItemIcon className="shrink-0" />
                        <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{item.label}</span><span className="mt-1 block truncate text-xs font-normal text-foreground/65" title={configured}>{configured}</span></span>
                        {ai.dirtyIds.includes(item.id) && <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-label="未保存" />}
                      </Button>
                    )
                  })}
                </nav>
              </div>
            ))}
          </ScrollArea>
        </aside>
        <div className="@container/scene flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="shrink-0 px-6 pt-4 @3xl/scenes:hidden">
            <Select value={selected} onValueChange={value => setSelected(value as AiSceneId)}><SelectTrigger className="w-full" aria-label="选择 AI 场景"><SelectValue /></SelectTrigger><SelectContent>{AI_SCENES.map(item => <SelectItem key={item.id} value={item.id}>{item.group} · {item.label}{ai.dirtyIds.includes(item.id) ? ' · 未保存' : ''}</SelectItem>)}</SelectContent></Select>
          </div>
          <ScrollArea viewportRef={detailScrollRef} className="min-h-0 flex-1" contentClassName="px-6 py-6 @lg/scene:px-8">
            <motion.div key={selected} {...riseIn} className="mx-auto max-w-3xl space-y-7">
              <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted"><Icon className="size-5 text-foreground" /></span>
                <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="text-lg font-semibold">{scene.label}</h3><Badge variant="secondary">{scene.role === 'vision' ? '视觉理解' : '文本生成'}</Badge></div><p className="mt-1 text-sm text-muted-foreground">{scene.summary}</p></div>
              </div>
              <section aria-label="场景模型" className="space-y-3">
                <div className="grid gap-4 @lg/scene:grid-cols-2">
                  <Field data-invalid={showModelProblem || undefined}>
                    <FieldLabel htmlFor="scene-provider">AI 提供商</FieldLabel>
                    <Select value={providerId || DEFAULT_PROVIDER} disabled={ai.saving} onValueChange={value => {
                      ai.update(selected, { model: value === DEFAULT_PROVIDER ? '' : `${value}:` })
                      setTouched(previous => ({ ...previous, [selected]: false }))
                    }}>
                      <SelectTrigger ref={providerRef} id="scene-provider" className="h-10 w-full" aria-invalid={showModelProblem} aria-describedby={showModelProblem ? 'scene-model-error' : undefined}><SelectValue /></SelectTrigger>
                      <SelectContent position="popper"><SelectItem value={DEFAULT_PROVIDER}>{sceneDefaultLabel(scene)}</SelectItem>
                        {providerId && !provider && <SelectItem value={providerId} disabled>{providerId} · 已移除</SelectItem>}
                        {providers.map(([id, item]) => <SelectItem key={id} value={id} disabled={item.disabled || sceneProviderModels(item, scene).length === 0}>{id}{item.disabled ? ' · 已停用' : sceneProviderModels(item, scene).length === 0 ? ' · 无适用模型' : ''}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field data-invalid={showModelProblem || undefined}>
                    <FieldLabel htmlFor="scene-model">模型</FieldLabel>
                    <Select value={modelName || undefined} disabled={ai.saving || !providerId || !provider || provider.disabled || models.length === 0} onValueChange={value => { ai.update(selected, { model: `${providerId}:${value}` }); setTouched(previous => ({ ...previous, [selected]: true })) }}>
                      <SelectTrigger ref={modelRef} id="scene-model" className="h-10 w-full" aria-invalid={showModelProblem} aria-describedby={showModelProblem ? 'scene-model-error' : undefined}><SelectValue placeholder={providerId ? '选择模型' : sceneDefaultLabel(scene)} /></SelectTrigger>
                      <SelectContent position="popper">
                        {modelName && !models.includes(modelName) && <SelectItem value={modelName} disabled>{modelName} · 不可用</SelectItem>}
                        {models.map(model => <SelectItem key={model} value={model}>{model}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </Field>
                </div>
                {showModelProblem && <FieldError id="scene-model-error">{modelProblem}</FieldError>}
                <p className="text-xs leading-relaxed text-muted-foreground">{scene.handoff ? '指定模型需支持视觉理解和工具调用，供内置 Agent 使用。外部 CLI 的模型由其 Agent 配置管理，请选择“跟随 AI 对话”。' : scene.role === 'vision' ? '仅显示标记了“视觉理解”的模型。保存后，下次生成使用这里的选择。' : '使用文本模型润色。保存后，下次润色使用这里的选择。'}</p>
                {providers.every(([, item]) => item.disabled || sceneProviderModels(item, scene).length === 0) && <p className="text-sm text-muted-foreground">尚无适用模型，请先在“模型配置”中添加提供商并标记模型能力。</p>}
              </section>
              <Field data-invalid={promptProblem || undefined}>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="scene-prompt">提示词<Badge variant="outline" className="ml-2 font-normal">{isCustomPrompt ? '自定义' : '内置'}</Badge></FieldLabel>
                  <Button size="sm" variant="ghost" disabled={ai.saving || !isCustomPrompt} onClick={() => ai.update(selected, { prompt: definition.defaultText })}><RotateCcw />恢复内置</Button>
                </div>
                <FieldDescription>{scene.handoff ? '作为新对话的第一条消息发送。' : '作为生成时的系统指令发送。'}{scene.result}</FieldDescription>
                <Textarea ref={promptRef} id="scene-prompt" value={draft.prompt} required disabled={ai.saving} aria-invalid={Boolean(promptProblem)} aria-describedby={promptProblem ? 'scene-prompt-error' : 'scene-prompt-hint'}
                  onChange={event => ai.update(selected, { prompt: event.target.value })} onBlur={() => setTouched(previous => ({ ...previous, [selected]: true }))}
                  className="min-h-64 resize-y px-4 py-3 text-sm leading-7 [field-sizing:fixed]" />
                {promptProblem && <FieldError id="scene-prompt-error">提示词不能为空，可以恢复内置提示词。</FieldError>}
                <div id="scene-prompt-hint" className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>{definition.placeholders?.length ? '点击参数可插入到光标处' : '可调整语言、语气与内容重点。'}</span><span>{Array.from(draft.prompt).length} 字符</span>
                </div>
                {definition.placeholders && <div className="flex flex-wrap gap-2">{definition.placeholders.map(placeholder => <Button key={placeholder.token} variant="outline" size="sm" title={placeholder.description} disabled={ai.saving} onClick={() => {
                  const input = promptRef.current
                  if (!input) return
                  const start = input.selectionStart
                  const end = input.selectionEnd
                  ai.update(selected, { prompt: draft.prompt.slice(0, start) + placeholder.token + draft.prompt.slice(end) })
                  requestAnimationFrame(() => { input.focus(); input.setSelectionRange(start + placeholder.token.length, start + placeholder.token.length) })
                }}><code>{placeholder.token}</code>{placeholder.label}</Button>)}</div>}
              </Field>
            </motion.div>
          </ScrollArea>
          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t px-6 py-4">
            <span className="flex items-center gap-2 text-xs text-muted-foreground" role="status">{ai.dirtyIds.length ? `${ai.dirtyIds.length} 个场景有未保存修改` : <><Check className="size-4" />所有配置已保存</>}</span>
            <div className="flex items-center gap-2"><Button variant="ghost" size="sm" disabled={ai.saving} onClick={() => ai.dirtyIds.length ? setPendingAction('reload') : ai.reload()}>重新载入</Button><Button size="sm" onClick={save} disabled={ai.saving || ai.dirtyIds.length === 0}>{ai.saving && <LoaderCircle className="animate-spin" />}{ai.saving ? '正在保存' : '保存全部更改'}</Button></div>
          </footer>
        </div>
      </div>
      <AlertDialog open={pendingAction !== null} onOpenChange={open => { if (!open) setPendingAction(null) }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle><AlertDialogDescription>{pendingAction === 'models' ? '前往模型配置会丢弃所有场景的未保存修改。' : '重新载入会丢弃所有场景的未保存修改，读取最新配置。'}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>继续编辑</AlertDialogCancel><AlertDialogAction onClick={() => pendingAction === 'models' ? onManageModels() : ai.reload()}>{pendingAction === 'models' ? '放弃并前往' : '放弃并重新载入'}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    </div>
  )
}
