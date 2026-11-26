import { useMemo, useRef, useState } from 'react'
import {
  CircleCheck,
  LayoutGrid,
  List,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardFooter,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { SegmentedTabs, type SegmentedTabOption } from '@/components/ui/SegmentedTabs'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { getErrorMessage } from '@/pages/settings/shared'
import { agentExtensions, type AgentExtensionSnapshot, type BuiltinSkillDescriptor } from '@/lib/agent/extensions'
import { AGENT_TEMPLATES, type AgentTemplate, type PlazaCategory } from './expert-templates'
import { ExpertDetails } from './ExpertDetails'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import {
  buildAiConfigPayload,
  createEmptyExpert,
  normalizeAiConfig,
  type AiConfig,
  type AiExpertProfile,
} from '@/pages/settings/ai/config'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import { broadcastDataRevision } from '@/lib/cache/data-revision'
import { usePreferences } from '@/store/preferences'
import { useAiConfigStore } from '@/store/ai-config'
import { GetAiConfig, UpdateAiConfig } from '@/../bindings/mo-gallery-desktop/app'
import * as wailsConfig from '@/../bindings/mo-gallery-desktop/config/models'

const KIND_LABEL: Record<PlazaCategory, { zh: string; en: string }> = {
  photo: { zh: '摄影', en: 'Photography' },
  writing: { zh: '写作', en: 'Writing' },
  code: { zh: '代码', en: 'Code' },
  research: { zh: '研究', en: 'Research' },
}
function buildExpertFromTemplate(template: AgentTemplate, id: string, isZh: boolean): AiExpertProfile {
  return {
    ...createEmptyExpert(id),
    name: isZh ? template.nameZh : template.nameEn,
    enabled: true,
    system_prompt: template.systemPrompt,
    skill_ids: [...template.skillIds],
    tagline: isZh ? template.taglineZh : template.taglineEn,
  }
}

// ── 面板 ─────────────────────────────────────────────────────────────────────

const STEPS = [
  {
    titleZh: '挑一个角色',
    titleEn: 'Pick a role',
    bodyZh: '查看专家能交付什么、需要哪些素材，以及判断和操作的边界。',
    bodyEn: 'Review deliverables, required inputs, and the scope of each expert.',
  },
  {
    titleZh: '添加到我的专家',
    titleEn: 'Add to my experts',
    bodyZh: '安装配套 Skill，并将专业方法与专家关联；已有专家可以手动更新。',
    bodyEn: 'Install and link its skills. Existing experts can be updated explicitly.',
  },
  {
    titleZh: '在 AI 对话里选用',
    titleEn: 'Use it in chat',
    bodyZh: '选用专家后自动加载配套指令，执行前检查必需技能与工具。',
    bodyEn: 'Selecting an expert loads its instructions and checks required skills and tools before execution.',
  },
]

const CATEGORY_TABS: SegmentedTabOption<'all' | PlazaCategory>[] = [
  { value: 'all', label: '全部' },
  { value: 'photo', label: '摄影' },
  { value: 'writing', label: '写作' },
  { value: 'code', label: '代码' },
  { value: 'research', label: '研究' },
]

export function AgentPlazaPanel() {
  const language = usePreferences(state => state.language)
  const revision = useDataRevision('settings', 'ai-config')
  // 在设置页里卸掉/装上 Skill 后，这里的「已装」标记要跟着变，否则加 Agent 时会误判成
  // 已装而跳过安装（或者反过来重装一遍）。
  const skillRevision = useDataRevision('agent-extensions')
  const isZh = language === 'zh'

  const [installed, setInstalled] = useState<Record<string, string>>({})
  /** 内置 Skill 清单（含是否已装），用来在卡片上标「配套 Skill」以及决定要不要装。 */
  const [builtinSkills, setBuiltinSkills] = useState<BuiltinSkillDescriptor[]>([])
  const [snapshot, setSnapshot] = useState<AgentExtensionSnapshot | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [updateTemplate, setUpdateTemplate] = useState<AgentTemplate | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [category, setCategory] = useState<'all' | PlazaCategory>('all')
  const [query, setQuery] = useState('')
  const [viewMode, setViewMode] = useState<'grid' | 'compact'>('grid')
  /**
   * 骨架屏只服务于「第一次进来还没有内容」。装完一个专家会让 revision 连跳两次
   * （`ai-config` 与 `agent-extensions`），如果每次都把 loading 打回 true，整页卡片
   * 就会闪成六块骨架再闪回来 —— 这正是「点添加，页面闪一下」的来历。
   */
  const loadedOnceRef = useRef(false)

  useCachedPageEffect(() => {
    if (!loadedOnceRef.current) setLoading(true)
    void Promise.all([GetAiConfig(), agentExtensions.builtinCatalog(), agentExtensions.snapshot()])
      .then(([rawConfig, catalog, extensions]) => {
        const config = normalizeAiConfig(rawConfig)
        setBuiltinSkills(catalog)
        setSnapshot(extensions)
        setInstalled(Object.fromEntries(AGENT_TEMPLATES
          .filter(template => config.experts.some(expert => expert.id === `expert-${template.id}`))
          .map(template => [template.id, `expert-${template.id}`])))
        setLoadFailed(false)
      })
      .catch(error => {
        setLoadFailed(true)
        toast.error(getErrorMessage(error))
      })
      .finally(() => {
        loadedOnceRef.current = true
        setLoading(false)
      })
  }, [revision, skillRevision])

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return AGENT_TEMPLATES.filter((template) => {
      if (category !== 'all' && template.category !== category) return false
      if (!keyword) return true
      const haystack = [
        template.nameZh,
        template.nameEn,
        template.taglineZh,
        template.taglineEn,
        template.descriptionZh,
        template.descriptionEn,
        ...template.strengthsZh,
        ...template.strengthsEn,
        ...template.deliverablesZh,
        ...template.deliverablesEn,
      ]
      return haystack.some((text) => text.toLowerCase().includes(keyword))
    })
  }, [category, query])

  const skillNameOf = (id: string) => builtinSkills.find((item) => item.id === id)?.name ?? id

  const addTemplate = async (template: AgentTemplate, update = false) => {
    if (busyId) return
    setBusyId(template.id)
    try {
      const catalog = await agentExtensions.builtinCatalog()
      for (const id of template.skillIds) {
        if (update || !catalog.some(skill => skill.id === id && skill.installed)) {
          await agentExtensions.installBuiltinSkill(id)
        }
      }
      const config = normalizeAiConfig(await GetAiConfig())
      const expertId = `expert-${template.id}`
      const existing = config.experts.find(expert => expert.id === expertId)
      const expert = {
        ...buildExpertFromTemplate(template, expertId, isZh),
        ...(existing ? {
          enabled: existing.enabled,
          suggested_model: existing.suggested_model,
          suggested_reasoning_effort: existing.suggested_reasoning_effort,
        } : {}),
      }
      const next: AiConfig = {
        ...config,
        experts: existing ? config.experts.map(item => item.id === expertId ? expert : item) : [...config.experts, expert],
      }
      await UpdateAiConfig(wailsConfig.AIConfig.createFrom(buildAiConfigPayload(next)))
      setInstalled(current => ({ ...current, [template.id]: expertId }))
      broadcastDataRevision('ai-config')
      await useAiConfigStore.getState().refresh({ force: true })
      toast.success(isZh
        ? `${update ? '已更新' : '已添加'}专家「${template.nameZh}」及配套 Skill`
        : `${update ? 'Updated' : 'Added'} “${template.nameEn}” and its linked skills`)
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      broadcastDataRevision('agent-extensions')
      setBusyId(null)
    }
  }

  const removeTemplate = async (template: AgentTemplate) => {
    if (busyId) return
    const expertId = installed[template.id]
    if (!expertId) return
    setBusyId(template.id)
    try {
      const config = normalizeAiConfig(await GetAiConfig())
      const next: AiConfig = {
        ...config,
        experts: config.experts.filter((expert) => expert.id !== expertId),
      }
      await UpdateAiConfig(wailsConfig.AIConfig.createFrom(buildAiConfigPayload(next)))
      setInstalled(current => {
        const next = { ...current }
        delete next[template.id]
        return next
      })
      broadcastDataRevision('ai-config')
      void useAiConfigStore.getState().refresh({ force: true })
      toast.success(isZh ? `已移除「${template.nameZh}」` : `Removed “${template.nameEn}”`)
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      setBusyId(null)
    }
  }

  const installedCount = Object.keys(installed).length

  const renderActions = (template: AgentTemplate) => {
    const added = Boolean(installed[template.id])
    const busy = busyId === template.id
    if (added) {
      return (
        <div className="flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-label-sm text-muted-foreground">
            <CircleCheck className="size-3.5" />
            {isZh ? '已添加' : 'Added'}
          </span>
          <Button type="button" variant="outline" size="xs" disabled={Boolean(busyId)} onClick={() => setUpdateTemplate(template)}>
            <RefreshCw />
            {isZh ? '更新' : 'Update'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-muted-foreground"
            disabled={Boolean(busyId)}
            onClick={() => void removeTemplate(template)}
          >
            {busy ? <Spinner /> : null}
            {isZh ? '移除' : 'Remove'}
          </Button>
        </div>
      )
    }
    return (
      <Button type="button" size="sm" disabled={Boolean(busyId)} onClick={() => void addTemplate(template)}>
        {busy ? <Spinner /> : <Plus />}
        <span>{isZh ? '添加到我的专家' : 'Add to my experts'}</span>
      </Button>
    )
  }

  return (
    <div className="space-y-6">
      <AlertDialog open={updateTemplate !== null} onOpenChange={open => { if (!open) setUpdateTemplate(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader icon={RefreshCw}>
            <AlertDialogTitle>{isZh ? '更新专家与配套技能' : 'Update expert and skills'}</AlertDialogTitle>
            <AlertDialogDescription>
              {isZh
                ? '将使用当前内置版本替换这位专家的名称、简介、专业指令和配套 Skill 文件，包括手动修改的内容。模型偏好与专家启用状态保留；使用同一 Skill 的其他专家也会采用更新后的内容。'
                : 'Replace this expert’s name, description, instructions and bundled Skill files, including manual edits. Model preferences and expert enabled state are preserved. Other experts sharing these skills will use the updated content.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{isZh ? '取消' : 'Cancel'}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (updateTemplate) void addTemplate(updateTemplate, true) }}>
              {isZh ? '更新专家与技能' : 'Update expert and skills'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* 三步说明：这个面板的机制必须写清楚，否则「添加」按钮像是黑箱 */}
      <Card size="sm" className="gap-0">
        <CardContent className="grid gap-4 sm:grid-cols-3">
          {STEPS.map((step, index) => (
            <div key={step.titleZh} className="flex items-start gap-2.5">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-caption font-medium text-muted-foreground tabular-nums">
                {index + 1}
              </span>
              <div className="min-w-0 space-y-0.5">
                <p className="text-xs font-medium">{isZh ? step.titleZh : step.titleEn}</p>
                <p className="text-label-sm leading-relaxed text-muted-foreground">
                  {isZh ? step.bodyZh : step.bodyEn}
                </p>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* 分类 + 搜索 + 视图 */}
      <div className="flex flex-col gap-2 border-b border-border pb-2 sm:flex-row sm:items-end sm:justify-between">
        <SegmentedTabs
          value={category}
          options={CATEGORY_TABS.map((tab) => (
            tab.value === 'all'
              ? tab
              : { ...tab, label: isZh ? tab.label : KIND_LABEL[tab.value as PlazaCategory].en }
          ))}
          onChange={setCategory}
          size="sm"
          fill={false}
          ariaLabel={isZh ? '专家分类' : 'Expert categories'}
        />

        <div className="flex items-center gap-2">
          {/* 计数读的是面板自己核对过的那本账，页头拿不到，就贴着搜索框放 */}
          <span className="text-label-sm text-muted-foreground tabular-nums">
            {isZh ? `已添加 ${installedCount} / ${AGENT_TEMPLATES.length}` : `${installedCount} of ${AGENT_TEMPLATES.length} added`}
          </span>
          <InputGroup className="w-44 sm:w-56">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={isZh ? '搜索角色、能力…' : 'Search roles…'}
            />
            {query ? (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  size="icon-xs"
                  onClick={() => setQuery('')}
                  aria-label={isZh ? '清除搜索' : 'Clear search'}
                >
                  <X />
                </InputGroupButton>
              </InputGroupAddon>
            ) : null}
          </InputGroup>

          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={viewMode}
            onValueChange={(value) => {
              if (value === 'grid' || value === 'compact') setViewMode(value)
            }}
            aria-label={isZh ? '视图切换' : 'View mode'}
          >
            <ToggleGroupItem value="grid" aria-label={isZh ? '网格视图' : 'Grid view'}>
              <LayoutGrid />
            </ToggleGroupItem>
            <ToggleGroupItem value="compact" aria-label={isZh ? '清单视图' : 'List view'}>
              <List />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {loading ? (
        <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <Skeleton key={index} className="h-52 rounded-xl" />
          ))}
        </div>
      ) : loadFailed ? (
        <Empty className="border border-dashed border-border py-14">
          <EmptyHeader>
            <EmptyTitle>{isZh ? '专家目录加载失败' : 'Could not load experts'}</EmptyTitle>
            <EmptyDescription>{isZh ? '重新读取专家配置与技能目录后再操作。' : 'Reload expert settings and the skill catalog to continue.'}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" variant="outline" onClick={() => broadcastDataRevision('agent-extensions')}>
              {isZh ? '重新加载' : 'Reload'}
            </Button>
          </EmptyContent>
        </Empty>
      ) : filtered.length === 0 ? (
        <Empty className="border border-dashed border-border py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Search />
            </EmptyMedia>
            <EmptyTitle>{isZh ? '没有匹配的角色' : 'No matching roles'}</EmptyTitle>
            <EmptyDescription>
              {isZh ? '换个关键词，或者切回「全部」看看。' : 'Try another keyword, or switch back to All.'}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setQuery('')
                setCategory('all')
              }}
            >
              {isZh ? '重置筛选' : 'Reset filters'}
            </Button>
          </EmptyContent>
        </Empty>
      ) : viewMode === 'grid' ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((template) => {
            const Icon = template.icon
            const note = isZh ? template.noteZh : template.noteEn
            const strengths = isZh ? template.strengthsZh : template.strengthsEn
            return (
              <Card
                key={template.id}
                className="gap-3 transition-shadow hover:ring-foreground/20"
              >
                <CardHeader>
                  <div className="flex items-start gap-2.5">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground/70">
                      <Icon className="size-4" />
                    </span>
                    <div className="min-w-0 space-y-0.5">
                      <CardTitle className="text-body-sm">
                        {isZh ? template.nameZh : template.nameEn}
                      </CardTitle>
                      <CardDescription className="text-label-sm leading-snug">
                        {isZh ? template.taglineZh : template.taglineEn}
                      </CardDescription>
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="space-y-2.5">
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {isZh ? template.descriptionZh : template.descriptionEn}
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {strengths.map((strength) => (
                      <Badge key={strength} variant="ghost" className="font-normal text-muted-foreground">
                        {strength}
                      </Badge>
                    ))}
                  </div>
                  {note ? (
                    <p className="rounded-md bg-muted/60 px-2 py-1.5 text-label-sm leading-relaxed text-muted-foreground">
                      {note}
                    </p>
                  ) : null}
                  {/* 配套 Skill 必须露出来：用户要知道「添加」不只是塞一段提示词，
                      还会在 Agent 扩展里多出这些 Skill，才能判断要不要点。 */}
                  {template.skillIds.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="inline-flex items-center gap-1 text-label-sm text-muted-foreground">
                        <Sparkles className="size-3" />
                        {isZh ? '配套 Skill' : 'Skills'}
                      </span>
                      {template.skillIds.map((id) => (
                        <Badge key={id} variant="secondary" className="font-normal">
                          {skillNameOf(id)}
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                  <ExpertDetails template={template} isZh={isZh} catalog={builtinSkills} snapshot={snapshot} />
                </CardContent>

                <CardFooter className="mt-auto justify-between gap-2">
                  <span className="text-label-sm text-muted-foreground">
                    {isZh ? KIND_LABEL[template.category].zh : KIND_LABEL[template.category].en}
                  </span>
                  {renderActions(template)}
                </CardFooter>
              </Card>
            )
          })}
        </div>
      ) : (
        <Card className="gap-0 divide-y divide-border py-0">
          {filtered.map((template) => {
            const Icon = template.icon
            const strengths = isZh ? template.strengthsZh : template.strengthsEn
            return (
              <div
                key={template.id}
                className="flex flex-col gap-2 px-4 py-3 transition-colors hover:bg-muted/40 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground/70">
                    <Icon className="size-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-medium">
                        {isZh ? template.nameZh : template.nameEn}
                      </span>
                      <span className="text-label-sm text-muted-foreground">
                        {isZh ? KIND_LABEL[template.category].zh : KIND_LABEL[template.category].en}
                      </span>
                    </div>
                    <p className="truncate text-label-sm text-muted-foreground">
                      {isZh ? template.taglineZh : template.taglineEn}
                    </p>
                    <p className="truncate text-label-sm text-muted-foreground/80">
                      {strengths.join(' · ')}
                    </p>
                    {template.skillIds.length > 0 ? (
                      <p className="truncate text-label-sm text-muted-foreground/80">
                        {isZh ? '配套 Skill：' : 'Skills: '}
                        {template.skillIds.map(skillNameOf).join('、')}
                      </p>
                    ) : null}
                    <ExpertDetails template={template} isZh={isZh} catalog={builtinSkills} snapshot={snapshot} />
                  </div>
                </div>
                <div className="shrink-0 sm:pl-0">{renderActions(template)}</div>
              </div>
            )
          })}
        </Card>
      )}

      <p className="pb-2 text-label-sm leading-relaxed text-muted-foreground">
        {isZh
          ? '在对话中选用专家时，会加载其关联 Skill。配套技能保存在「设置 · Agent 扩展」；必需技能或工具不可用时，任务会明确停止。更新按钮会替换这位专家及配套技能的内置内容。'
          : 'Selecting an expert loads its linked skills from Settings · Agent Extensions. Missing required skills or tools stop the task explicitly. Update replaces the expert and its bundled skill content.'}
      </p>
    </div>
  )
}
