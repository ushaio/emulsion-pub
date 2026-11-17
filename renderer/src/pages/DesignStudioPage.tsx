import { startTransition, useEffect, useState } from 'react'
import { ArrowRight, BookOpen, Grid2X2, Plus, Sparkles, X, Clock3, ExternalLink, Search, RefreshCw, Loader2 } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { Browser } from '@wailsio/runtime'
import { toast } from 'sonner'

import { PageHeader } from '@/components/layout/PageHeader'
import { Button } from '@/components/ui/button'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { ToolPreview } from '@/features/design-studio/DesignPreview'
import { AiImageJobCard } from '@/features/design-studio/AiImageJobCard'
import { CanvasTemplateBrowser } from '@/features/design-studio/canvas/CanvasTemplateBrowser'
import { ZineTemplateBrowser } from '@/features/design-studio/zine/ZineTemplateBrowser'
import { deleteCanvasProject, listCanvasProjects } from '@/lib/design-canvas/project'
import type { CanvasProject } from '@/lib/design-canvas/types'
import { deleteZineProject, listZineProjects } from '@/lib/zine/project/store'
import type { ZineProject } from '@/lib/zine/types'
import type { AiImageRecord } from '@/lib/ai-image/records'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import { fetchOfficialAiCatalog, generationModeTab, type OfficialAiGenerationMode, type OfficialAiSkill } from '@/lib/official/ai'
import { t } from '@/lib/i18n'
import { usePreferences } from '@/store/preferences'
import { useAiImageJobs } from '@/store/ai-image-jobs'
import { MarkdownView } from '@/components/ui/MarkdownView'
import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import {
  DesignStudioProjectCard,
  type StudioProjectItem,
} from '@/features/design-studio/DesignStudioProjectCard'
import '@/features/design-studio/studio.css'

/** 「我的作品」的排序规则。updated = 最近编辑，created = 最近创建，name = 名称。 */
type ProjectSort = 'updated-desc' | 'created-desc' | 'name-asc' | 'name-desc'

// 名称比较用自然排序：中文按拼音、数字按数值序，避免「第 10 版」排到「第 2 版」前面。
const projectNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function DesignStudioPage() {
  const navigate = useNavigate()
  const { language } = usePreferences()
  const [skills, setSkills] = useState<OfficialAiSkill[]>([])
  const [selectedSkill, setSelectedSkill] = useState<OfficialAiSkill | null>(null)
  const [skillImageExpanded, setSkillImageExpanded] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [createKind, setCreateKind] = useState<'all' | 'zine' | 'collage'>('all')

  const [zineProjects, setZineProjects] = useState<ZineProject[]>([])
  const [canvasProjects, setCanvasProjects] = useState<CanvasProject[]>([])
  const [projectFilter, setProjectFilter] = useState<'all' | 'zine' | 'collage' | 'ai-image'>('all')
  const [projectSort, setProjectSort] = useState<ProjectSort>('updated-desc')
  const [query, setQuery] = useState('')
  const [projectsLoading, setProjectsLoading] = useState(true)
  const [projectsError, setProjectsError] = useState(false)
  const [skillsLoading, setSkillsLoading] = useState(true)
  const [skillsError, setSkillsError] = useState(false)
  const [reload, setReload] = useState(0)
  // 待删除的目标：点卡片上的删除只挂起目标，真正的删除交给项目的删除弹窗组件二次确认。
  const [deleteTarget, setDeleteTarget] = useState<StudioProjectItem | null>(null)
  const [deleteJobTarget, setDeleteJobTarget] = useState<AiImageRecord | null>(null)

  // AI 生图 / 改图的后台任务台账：「任务」住在 store 里（见 store/ai-image-jobs.ts），本页只是它的
  // 视图 —— 所以生成中离开页面再回来，卡片上的进度与状态仍是最新的，不依赖页面是否还挂着。
  const aiImageJobs = useAiImageJobs(state => state.jobs)
  const hydrateAiImageJobs = useAiImageJobs(state => state.hydrate)
  const removeAiImageJob = useAiImageJobs(state => state.remove)
  const retryAiImageJob = useAiImageJobs(state => state.retry)

  useEffect(() => { void hydrateAiImageJobs() }, [hydrateAiImageJobs])

  const en = language === 'en'
  const copy = (zh: string, english: string) => (en ? english : zh)

  // 「AI 创作灵感」卡片右上角的生成方式标签：话术与生图页那两个 tab 保持一致（文生图 /
  // 图生图），让用户在点进去之前就知道这个模板要不要先挑一张参考图。认不出来就不渲染，
  // 所以老自部署官网（没有这一列）只会少一枚标签，不会多一枚空壳。
  const generationModeTag = (mode: OfficialAiGenerationMode | undefined) => {
    if (!mode) return null
    const label = {
      PROMPT: copy('文生图', 'Text to image'),
      IMAGE_TO_IMAGE: copy('图生图', 'Image to image'),
      BOTH: copy('文生图 / 图生图', 'Text / image to image'),
    }[mode]
    return <span className="studio-skill-badge studio-skill-badge-mode">{label}</span>
  }

  const openCreate = (kind: 'all' | 'zine' | 'collage' = 'all') => {
    setCreateKind(kind)
    setShowCreate(true)
  }

  /** AI 图片只是生成记录，删掉的也只是记录 —— 图片本体在本地库/云图库里照旧。 */
  const confirmDeleteAiImageJob = () => {
    if (!deleteJobTarget) return
    removeAiImageJob(deleteJobTarget.id)
    setDeleteJobTarget(null)
  }

  /**
   * 重试一条生成记录：拿记录里的参数快照重跑一次，生成一条**新记录**（历史保留便于对照）。
   *
   * 快照记的是提交时的生成通道，而 `GenerateAiImage` 按**当前**云服务分派（见
   * lib/api/desktop-library.ts）—— 通道变了就拒绝并提示，不让它静默降级成文生图。
   */
  const handleRetryAiImageJob = (job: AiImageRecord) => {
    const result = retryAiImageJob(job.id)
    if (result.ok) return
    toast.error(result.reason === 'channel-mismatch'
      ? copy('这条记录生成于另一条 AI 通道，请先切换云服务后重试', 'This record was generated on the other AI channel. Switch the cloud service first.')
      : copy('这条记录无法重试', 'This record cannot be retried'))
  }

  /**
   * 修改一条生成记录：把它的参数快照带回生图页回显，用户调完再决定要不要生成 —— 与「重试」
   * 不同，这里不立刻重跑。
   *
   * 只传记录 id：快照里那两张输入图是本地 data URL（几百 KB 级 base64），塞进路由 state 会跟着
   * 会话历史常驻；台账本来就落在 IndexedDB + store 里（生图页自己就是它的视图），按 id 取更省，
   * 也扛得住刷新。通道与当前不一致时由生图页处理（只回显通道无关的参数并提示），所以这里不拦。
   */
  const handleEditAiImageJob = (job: AiImageRecord) => {
    navigate(`/design/ai-image?job=${encodeURIComponent(job.id)}`)
  }

  const revision = useDataRevision('zine-projects') + useDataRevision('canvas-projects')

  // 本页被 CachedMenuOutlet 用 <Activity> 常驻缓存：隐藏会销毁 effect、重新显示时重建，
  // 普通 useEffect 会让「进页面加载」每次切回菜单都重跑（表现为切回来就发一轮请求）。
  // 用 useCachedPageEffect 跳过依赖未变的重跑；项目被写入/删除时 revision 变化、
  // 加载失败点「重试」时 reload 变化，仍会照常重新加载。
  useCachedPageEffect(() => {
    setSkillsLoading(true)
    setSkillsError(false)
    void fetchOfficialAiCatalog()
      .then((result) => {
        setSkills(result.skills)
      })
      .catch(() => {
        setSkillsError(true)
      })
      .finally(() => {
        setSkillsLoading(false)
      })
  }, [reload])

  useCachedPageEffect(() => {
    setProjectsLoading(true)
    setProjectsError(false)
    void Promise.all([listZineProjects(), listCanvasProjects()])
      .then(([zines, canvases]) => {
        setZineProjects(zines)
        setCanvasProjects(canvases.filter((project) => project.kind === 'collage'))
      })
      .catch(() => {
        setProjectsError(true)
      })
      .finally(() => {
        setProjectsLoading(false)
      })
  }, [revision, reload])

  // 「我的作品」的排序规则（用户点右上角排序下拉切换）。AI 图片记录与设计稿共用同一套比较：
  // 名称优先取 title，生成记录没有 title 时退回 prompt。
  const compareProjects = <T extends { title?: string; prompt?: string; createdAt: number; updatedAt: number }>(
    a: T,
    b: T,
  ) => {
    const titleOf = (item: T) =>
      (item.title || item.prompt || copy('未命名设计', 'Untitled design')).trim()
    switch (projectSort) {
      case 'created-desc':
        return b.createdAt - a.createdAt
      case 'name-asc':
        return projectNameCollator.compare(titleOf(a), titleOf(b))
      case 'name-desc':
        return projectNameCollator.compare(titleOf(b), titleOf(a))
      case 'updated-desc':
      default:
        return b.updatedAt - a.updatedAt
    }
  }

  const projects: StudioProjectItem[] = [
    ...zineProjects.map((project) => ({ ...project, kind: 'zine' as const })),
    ...canvasProjects.map((project) => ({ ...project, kind: 'collage' as const })),
  ].sort(compareProjects)

  const visibleProjects = projects.filter(
    (project) =>
      (projectFilter === 'all' || project.kind === projectFilter) &&
      (project.title || copy('未命名设计', 'Untitled design'))
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  )

  // AI 图片是另一类东西（生成记录而不是可编辑的设计稿），只在「全部」和「AI图片」两个分类下出现。
  const visibleAiImageJobs = [...aiImageJobs]
    .filter(
      (job) =>
        (projectFilter === 'all' || projectFilter === 'ai-image') &&
        (job.title || job.prompt).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
    )
    .sort(compareProjects)

  // 「全部」分类下 AI 图片和设计稿混在同一张网格里，排序必须**跨两类一起做**：
  // 旧实现是先 map 一遍 AI 图片、再 map 一遍设计稿，等于把「AI 图片在前」写死成了
  // 第一条规则，下面选什么排序都改不了这个先后（用户反馈：全部条件下似乎第一排序
  // 规则是 AI 图片在前）。这里合并成一个列表再统一比较，两类按同一条规则交错排列。
  const visibleEntries = [
    ...visibleAiImageJobs.map((job) => ({ type: 'ai-image' as const, job })),
    ...visibleProjects.map((project) => ({ type: 'project' as const, project })),
  ].sort((a, b) =>
    compareProjects(
      a.type === 'ai-image' ? a.job : a.project,
      b.type === 'ai-image' ? b.job : b.project,
    ),
  )

  // 「我的作品」每个分类的第一格是新增入口：点它按当前分类直接开新建流程（全部 / Zine / 拼图
  // 开新建弹窗，AI图片 去生图页）—— 与空状态里那枚按钮同一套分派，省得回页头找「新建」。
  const addEntry = {
    all: {
      label: copy('新建设计', 'New design'),
      hint: copy('从模板开始一份新的编排', 'Start from a template'),
      run: () => openCreate('all'),
    },
    zine: {
      label: copy('新建 Zine', 'New zine'),
      hint: copy('把照片编成一本影集', 'Sequence photos into a zine'),
      run: () => openCreate('zine'),
    },
    collage: {
      label: copy('新建拼图', 'New collage'),
      hint: copy('多张照片拼成一版', 'Arrange photos into a collage'),
      run: () => openCreate('collage'),
    },
    'ai-image': {
      label: copy('AI 生图', 'Generate image'),
      hint: copy('用提示词生成新图片', 'Create an image from a prompt'),
      run: () => navigate('/design/ai-image'),
    },
  }[projectFilter]

  const confirmDeleteProject = async () => {
    if (!deleteTarget) return
    try {
      if (deleteTarget.kind === 'zine') {
        await deleteZineProject(deleteTarget.id)
      } else {
        await deleteCanvasProject(deleteTarget.id)
      }
      setReload((prev) => prev + 1)
    } catch {
      // 捕获可能出现的删除异常
    } finally {
      setDeleteTarget(null)
    }
  }

  return (
    <div className="design-studio flex h-full flex-col">
      <PageHeader
        title={t('admin.design_studio', language)}
        actions={(
          <Button
            type="button"
            onClick={() => openCreate()}
            className="h-8 gap-2 rounded-md px-3 text-xs font-medium hover:opacity-85"
            style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}
          >
            <Plus size={14} className="size-3.5" />
            {t('admin.design_new', language)}
          </Button>
        )}
      />

      <main className="min-h-0 flex-1 overflow-auto">
        <div className="studio-content">
          {/* 创作起点 Header & Launchers */}
          <section aria-labelledby="studio-start-title">
            <div className="studio-intro">
              <div>
                <p className="studio-eyebrow">CREATIVE WORKBENCH</p>
                <h2 id="studio-start-title" className="mt-2 text-2xl font-semibold tracking-tight">
                  {copy('让照片，有新的表达。', 'Give your photos a new perspective.')}
                </h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  {copy(
                    '从一本画册、一张拼图开始，将视觉灵感凝结成作品。',
                    'Turn your inspiration into a photo zine or collage layout.',
                  )}
                </p>
              </div>
              <span className="studio-intro-mark" aria-hidden="true">
                <Grid2X2 size={24} strokeWidth={1.25} />
              </span>
            </div>

            <div className="studio-launchers">
              {([
                {
                  kind: 'zine',
                  title: copy('Zine 影集', 'Photo Zine'),
                  description: copy('编排照片，讲述你的影像故事与排版美感', 'Sequence your photos into a curated editorial story'),
                  icon: BookOpen,
                  preview: 'editorial',
                  badge: 'Editorial',
                },
                {
                  kind: 'collage',
                  title: copy('照片拼图', 'Photo Collage'),
                  description: copy('自由拼接定格，让多张灵感瞬间同框发声', 'Freely arrange compositions to capture key moments'),
                  icon: Grid2X2,
                  preview: 'collage',
                  badge: 'Canvas',
                },
              ] as const).map((tool) => (
                <Button
                  key={tool.kind}
                  type="button"
                  variant="ghost"
                  onClick={() => openCreate(tool.kind)}
                  className="studio-launcher group h-auto w-full items-stretch justify-start whitespace-normal p-0"
                >
                  <span className="studio-launcher-copy">
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex size-9 items-center justify-center rounded-lg bg-muted text-foreground">
                        <tool.icon className="size-4.5" strokeWidth={1.6} />
                      </div>
                      <span className="rounded-full bg-secondary px-2.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                        {tool.badge}
                      </span>
                    </div>
                    <span className="block text-base font-semibold text-foreground tracking-tight">
                      {tool.title}
                    </span>
                    <span className="mt-1.5 block text-xs leading-5 text-muted-foreground">
                      {tool.description}
                    </span>
                    <span className="mt-5 flex items-center gap-2 text-xs font-medium text-primary">
                      {copy('开始创作', 'Start creating')}
                      <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-1" />
                    </span>
                  </span>
                  <span className="studio-launcher-art" aria-hidden="true">
                    <ToolPreview variant={tool.preview} />
                  </span>
                </Button>
              ))}
            </div>
          </section>

          {/* 我的作品区域 */}
          <section aria-labelledby="studio-projects-title">
            <div className="studio-section-heading">
              <div className="flex items-center gap-2.5">
                <h2 id="studio-projects-title" className="text-base font-semibold">
                  {copy('我的作品', 'My designs')}
                </h2>
                <span className="studio-count">{projects.length + aiImageJobs.length}</span>
              </div>
              <SelectDropdown
                value={projectSort}
                options={[
                  { value: 'updated-desc', label: copy('最近编辑优先', 'Recently edited') },
                  { value: 'created-desc', label: copy('最近创建优先', 'Recently created') },
                  { value: 'name-asc', label: copy('名称 A→Z', 'Name A→Z') },
                  { value: 'name-desc', label: copy('名称 Z→A', 'Name Z→A') },
                ]}
                onChange={(value) => setProjectSort(value as ProjectSort)}
                ariaLabel={copy('排序规则', 'Sort order')}
                icon={Clock3}
                className="w-36 shrink-0"
                triggerClassName="h-7"
              />
            </div>

            <div className="studio-toolbar">
              <div className="studio-filters" role="group" aria-label={copy('作品类型', 'Design type')}>
                {(
                  [
                    ['all', copy('全部', 'All')],
                    ['zine', 'Zine'],
                    ['collage', copy('拼图', 'Collage')],
                    ['ai-image', copy('AI图片', 'AI images')],
                  ] as const
                ).map(([id, label]) => (
                  <Button
                    key={id}
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-pressed={projectFilter === id}
                    onClick={() => setProjectFilter(id)}
                    className="h-auto whitespace-nowrap"
                  >
                    {label}
                  </Button>
                ))}
              </div>

              <label className="studio-search">
                <Search size={14} className="shrink-0 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={copy('搜索作品…', 'Search designs…')}
                  aria-label={copy('搜索作品', 'Search designs')}
                  className="h-auto min-w-0 flex-1 border-0 bg-transparent px-0 py-0 md:text-sm focus-visible:border-0 focus-visible:ring-0 dark:bg-transparent"
                />
                {query && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => setQuery('')}
                    aria-label={copy('清空搜索', 'Clear search')}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </Button>
                )}
              </label>
            </div>

            {projectsLoading ? (
              <div className="studio-empty" role="status">
                <Loader2 size={22} className="animate-spin text-muted-foreground" />
                <p>{copy('正在加载作品…', 'Loading your designs…')}</p>
              </div>
            ) : projectsError ? (
              <div className="studio-empty" role="status">
                <p>{copy('作品暂时无法加载', 'Could not load your designs')}</p>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="studio-text-action h-auto"
                  onClick={() => setReload((value) => value + 1)}
                >
                  <RefreshCw className="size-3.5" />
                  {copy('重新加载', 'Try again')}
                </Button>
              </div>
            ) : visibleProjects.length > 0 || visibleAiImageJobs.length > 0 ? (
              <div className="studio-project-grid">
                {/* 新增入口占第一格：切到哪个分类，点它就开哪个分类的新建流程。
                    搜索时不出现 —— 那时候第一格该是搜到的作品。 */}
                {!query && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={addEntry.run}
                    className="studio-card-add h-auto w-full whitespace-normal p-0"
                  >
                    <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                      <Plus className="size-[18px]" strokeWidth={1.8} />
                    </span>
                    <span className="text-sm font-medium text-foreground">{addEntry.label}</span>
                    <span className="text-[11px] leading-5">{addEntry.hint}</span>
                  </Button>
                )}
                {/* AI 图片记录与设计稿按当前排序规则交错排列（不再固定 AI 在前）。 */}
                {visibleEntries.map((entry) =>
                  entry.type === 'ai-image' ? (
                    <AiImageJobCard
                      key={entry.job.id}
                      job={entry.job}
                      language={language}
                      onDelete={(job) => setDeleteJobTarget(job)}
                      onRetry={handleRetryAiImageJob}
                      onEdit={handleEditAiImageJob}
                    />
                  ) : (
                    <DesignStudioProjectCard
                      key={`${entry.project.kind}-${entry.project.id}`}
                      project={entry.project}
                      language={language}
                      onDelete={(project) => setDeleteTarget(project)}
                    />
                  ),
                )}
              </div>
            ) : (
              <div className="studio-empty">
                <span className="studio-empty-icon">
                  {query
                    ? <Search size={24} strokeWidth={1.4} />
                    : projectFilter === 'ai-image'
                      ? <Sparkles size={26} strokeWidth={1.4} />
                      : <BookOpen size={26} strokeWidth={1.4} />}
                </span>
                <div>
                  <h3 className="text-sm font-medium">
                    {query
                      ? copy('没有找到相关作品', 'No matching designs')
                      : projectFilter === 'ai-image'
                        ? copy('还没有 AI 图片', 'No AI images yet')
                        : projects.length
                          ? copy('还没有这类作品', 'No designs of this type yet')
                          : copy('第一份作品，从这里开始', 'Your first design starts here')}
                  </h3>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {query
                      ? copy('换个关键词，或试试其他分类。', 'Try another keyword or design type.')
                      : projectFilter === 'ai-image'
                        ? copy(
                          '在 AI 生图页提交任务后，生成记录会出现在这里，切走页面也不影响它继续生成。',
                          'Submit a task on the AI image page and its record shows up here — leaving the page does not stop it.',
                        )
                        : copy('选择喜欢的模板，开始编排你的照片。', 'Choose a template and make it your own.')}
                  </p>
                </div>
                {query ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="studio-text-action h-auto"
                    onClick={() => {
                      setQuery('')
                      setProjectFilter('all')
                    }}
                  >
                    {copy('查看全部作品', 'View all designs')}
                    <ArrowRight className="size-3.5" />
                  </Button>
                ) : projectFilter === 'ai-image' ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="studio-text-action h-auto"
                    onClick={() => navigate('/design/ai-image')}
                  >
                    <Sparkles className="size-3.5" />
                    {copy('去 AI 生图', 'Generate an image')}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="studio-text-action h-auto"
                    onClick={() => openCreate(projectFilter)}
                  >
                    <Plus className="size-3.5" />
                    {copy('新建设计', 'New design')}
                  </Button>
                )}
              </div>
            )}
          </section>

          {/* AI 灵感推荐 */}
          <section className="studio-ai-section" aria-labelledby="studio-ai-title">
            <div className="studio-section-heading">
              <div>
                <div className="flex items-center gap-2">
                  <div className="flex size-6 items-center justify-center rounded-md bg-primary/10 text-primary">
                    <Sparkles size={14} strokeWidth={1.8} />
                  </div>
                  <h2 id="studio-ai-title" className="text-base font-semibold">
                    {copy('AI 创作灵感', 'Create with AI')}
                  </h2>
                  <span className="studio-count">{copy('精选风格', 'Curated')}</span>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {copy('探索多样影像风格与预置工作流，激发下一次创作构思。', 'Discover visual styles and prompts for your next project.')}
                </p>
              </div>
            </div>

            {skillsLoading ? (
              <div className="studio-ai-placeholder" role="status">
                <Loader2 size={16} className="animate-spin" />
                {copy('正在加载创作灵感…', 'Loading inspiration…')}
              </div>
            ) : skillsError || skills.length === 0 ? (
              <div className="studio-ai-placeholder" role="status">
                <span className="studio-ai-placeholder-icon">
                  <Sparkles size={22} strokeWidth={1.4} />
                </span>
                <div className="flex-1">
                  <p className="text-sm font-medium text-foreground">
                    {skillsError
                      ? copy('灵感暂时未能抵达', 'Inspiration is temporarily unavailable')
                      : copy('新的灵感，即将到来', 'Fresh inspiration is on its way')}
                  </p>
                  <p className="mt-1 text-xs">
                    {skillsError
                      ? copy('官方创作目录连接失败，你仍可继续创作影集与拼图。', 'The catalog could not be reached. You can still create zines and collages.')
                      : copy('精选创作模板将在这里展示。', 'Curated creative templates will appear here.')}
                  </p>
                </div>
                {skillsError && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="studio-text-action h-auto shrink-0"
                    onClick={() => setReload((value) => value + 1)}
                  >
                    <RefreshCw className="size-3.5" />
                    {copy('重试', 'Retry')}
                  </Button>
                )}
              </div>
            ) : (
              <div className="studio-skill-grid">
                {skills.map((skill) => (
                  <Button
                    key={skill.id}
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setSelectedSkill(skill)
                      setSkillImageExpanded(false)
                    }}
                    className="studio-skill h-auto w-full flex-col items-stretch justify-start whitespace-normal p-0"
                  >
                    <span className="studio-skill-cover">
                      {skill.coverImage ? (
                        <img
                          src={skill.coverImage}
                          alt=""
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <Sparkles className="size-7 text-muted-foreground" strokeWidth={1.2} />
                      )}
                      <span className="studio-skill-badge">
                        <Sparkles className="size-3 text-primary" />
                        AI Style
                      </span>
                      {generationModeTag(skill.generationMode)}
                    </span>
                    <span className="block p-4">
                      <span className="flex items-center justify-between gap-3 text-sm font-medium">
                        <span className="truncate">{skill.name}</span>
                        <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" />
                      </span>
                      {skill.description && (
                        <span className="mt-2 line-clamp-2 text-xs leading-5 text-muted-foreground">{skill.description}</span>
                      )}
                    </span>
                  </Button>
                ))}
              </div>
            )}
          </section>
        </div>
      </main>

      {/* 新建设计弹窗：外壳交给 Nova Dialog（遮罩点击关闭、焦点陷阱、Escape 与滚动锁定均不再手写）。
          原来遮罩与面板是同节点手写层（z-40）；Nova 的遮罩固定在 z-50，内容必须压在它之上才可见，
          因此这里沿用组件默认层级，并关掉内置关闭键（头部已有自己的关闭按钮）。 */}
      {/* 关掉后立刻卸载，而不是让 Radix 走退出动画：设计台被 <Activity> 常驻缓存，
          「点模板创建」是关弹窗与跳编辑器同帧提交，这一页当场切成 hidden，Presence 等不到
          animationend，而 portal 挂在 body 上、不受 hidden 影响，于是那层「新建设计」会一直
          留在编辑器上面。与 components/zine/ZineCreateDialog.tsx 的 `if (!open) return null`
          同一处理。 */}
      {showCreate && (
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next) setShowCreate(false)
        }}
      >
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          className="desktop-dialog-surface flex max-h-[86vh] w-full sm:max-w-5xl flex-col gap-0 overflow-hidden rounded-xl border border-border bg-background p-0 shadow-2xl"
        >
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                  NEW DESIGN
                </p>
                <DialogTitle className="mt-1 text-xl font-semibold">
                  {copy('新建设计', 'New Design')}
                </DialogTitle>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => setShowCreate(false)}
                aria-label={copy('关闭', 'Close')}
                className="text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <X className="size-[18px]" />
              </Button>
            </div>
            <div className="flex items-center gap-1 border-b border-border px-6 py-3">
              {[
                ['all', copy('全部模板', 'All Templates')],
                ['zine', 'Zine'],
                ['collage', copy('拼图', 'Collage')],
              ].map(([id, label]) => (
                <Button
                  key={id}
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setCreateKind(id as 'all' | 'zine' | 'collage')}
                  className="h-auto whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium"
                  style={{
                    backgroundColor: createKind === id ? 'var(--primary)' : 'transparent',
                    color: createKind === id ? 'var(--primary-foreground)' : 'var(--muted-foreground)',
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
            <div className="min-h-0 overflow-auto px-6 py-5">
              {(createKind === 'all' || createKind === 'zine') && (
                <ZineTemplateBrowser query="" showEmptyState={false} onLeave={() => setShowCreate(false)} />
              )}
              {(createKind === 'all' || createKind === 'collage') && (
                <div className={createKind === 'all' ? 'mt-8' : ''}>
                  <CanvasTemplateBrowser query="" showEmptyState={false} onLeave={() => setShowCreate(false)} />
                </div>
              )}
            </div>
        </DialogContent>
      </Dialog>
      )}

      {/* AI Skill 详情弹窗 */}
      {selectedSkill && (() => {
        const effectPhoto =
          selectedSkill.coverImage ||
          selectedSkill.referencePhotos[0]?.thumbnailUrl ||
          selectedSkill.referencePhotos[0]?.imageUrl ||
          ''
        const closeSkill = () => {
          setSelectedSkill(null)
          setSkillImageExpanded(false)
        }
        return (
          // 遮罩、Escape、焦点陷阱与滚动锁定交给 Nova Dialog；层级沿用组件默认的 z-50（与原手写层一致）。
          <Dialog
            open
            onOpenChange={(next) => {
              if (!next) closeSkill()
            }}
          >
            <DialogContent
              showCloseButton={false}
              aria-describedby={undefined}
              className={cn(
                'desktop-dialog-surface flex gap-0 overflow-hidden rounded-lg border border-border bg-card p-0 shadow-2xl',
                skillImageExpanded
                  ? 'h-[92vh] sm:max-w-6xl'
                  : 'h-[min(86vh,900px)] sm:max-w-3xl',
              )}
            >
              {/* 预览图区域本身是「点哪都能放大/还原」的命中区，里面还嵌了一个关闭键；
                  按钮不能嵌套按钮，所以这里保持裸 div，只补 role/tabIndex/键盘等价行为。 */}
              <div
                className={cn(
                  'relative cursor-pointer bg-muted',
                  skillImageExpanded ? 'block w-full cursor-zoom-out' : 'hidden w-[44%] shrink-0 cursor-zoom-in sm:block',
                )}
                role="button"
                tabIndex={0}
                aria-label={skillImageExpanded ? copy('还原预览', 'Collapse preview') : copy('放大预览', 'Expand preview')}
                onClick={() => setSkillImageExpanded(!skillImageExpanded)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    setSkillImageExpanded(!skillImageExpanded)
                  }
                }}
              >
                {effectPhoto ? (
                  <img
                    src={effectPhoto}
                    alt={selectedSkill.name}
                    className="absolute inset-0 h-full w-full object-contain"
                  />
                ) : (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <Sparkles size={32} className="opacity-45" />
                  </div>
                )}
                {skillImageExpanded && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={copy('关闭', 'Close')}
                    className="absolute right-3 top-3 bg-black/45 text-white hover:bg-black/65 hover:text-white"
                    onClick={(event) => {
                      event.stopPropagation()
                      closeSkill()
                    }}
                  >
                    <X className="size-4" />
                  </Button>
                )}
              </div>
              <div className={skillImageExpanded ? 'hidden' : 'flex min-w-0 flex-1 flex-col p-6'}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                      OFFICIAL SKILL
                    </p>
                    <DialogTitle className="mt-1 text-xl font-semibold">{selectedSkill.name}</DialogTitle>
                    {(selectedSkill.platform?.name ||
                      selectedSkill.authorName ||
                      selectedSkill.author?.username ||
                      selectedSkill.linkUrl) && (
                      <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                        <span>
                          来源：{selectedSkill.platform?.name || '官方'}
                          {selectedSkill.authorName || selectedSkill.author?.username
                            ? ` · ${selectedSkill.authorName || selectedSkill.author?.username}`
                            : ''}
                        </span>
                        {selectedSkill.linkUrl && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={copy('打开来源链接', 'Open source link')}
                            className="size-5 text-muted-foreground hover:opacity-80"
                            onClick={() => {
                              if (selectedSkill.linkUrl) Browser.OpenURL(selectedSkill.linkUrl)
                            }}
                          >
                            <ExternalLink className="size-3" />
                          </Button>
                        )}
                      </p>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={closeSkill}
                    aria-label={copy('关闭', 'Close')}
                    className="text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    <X className="size-[17px]" />
                  </Button>
                </div>
                <div className="mt-4 min-h-0 flex-1 overflow-auto">
                  <MarkdownView
                  className="text-sm leading-6 text-muted-foreground"
                >
                  {selectedSkill.description || selectedSkill.instructions}
                </MarkdownView>
                  {selectedSkill.referencePhotos.length > 0 && (
                    <div className="mt-5">
                      <p className="mb-2 text-xs font-medium">参考照片</p>
                      <div className="flex gap-2 overflow-x-auto pb-1">
                        {selectedSkill.referencePhotos.map((photo) => (
                          <img
                            key={photo.id}
                            src={photo.thumbnailUrl || photo.imageUrl}
                            alt={photo.title}
                            className="size-16 shrink-0 rounded object-cover"
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <Button
                  type="button"
                  onClick={() => {
                    // 关弹窗与跳转要在同一帧提交：路由导航在 react-router 里走 startTransition，
                    // 这两次 setState 若按普通优先级落地，就会先闪出「弹窗已关、网格露出来」的一帧。
                    // 设计台又被 AdminLayout 的 <Activity> 常驻缓存、从不卸载，所以这里得顺手清掉，
                    // 回来才是干净的网格。（闭包里的 selectedSkill 仍是点击时那个对象。）
                    startTransition(() => {
                      setSelectedSkill(null)
                      setSkillImageExpanded(false)
                      // 把模板声明的档位一并带上：生图页据此同步定下「生成方式」的初值，
                      // 不必等目录接口返回才知道该落在图生图还是文生图。
                      navigate(
                        `/design/ai-image?skill=${encodeURIComponent(selectedSkill.id)}&mode=${generationModeTab(selectedSkill.generationMode)}`,
                        // 整个模板对象也随 state 带过去：设计台为渲染卡片已经拉过目录，生图页
                        // 直接用这份对象就够，不必为「按 id 查表」再拉一次整目录，标题与提示词
                        // 第一帧就是对的。深链 / 刷新进来时 state 为空，那边会拉目录兜底。
                        { state: { skill: selectedSkill } },
                      )
                    })
                  }}
                  className="mt-5 h-10 w-full shrink-0 gap-2 rounded-md text-sm font-medium hover:opacity-90"
                >
                  <Sparkles className="size-[15px]" />
                  {copy('生图', 'Generate')}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        )
      })()}

      {/* 删除作品：二次确认统一走项目的删除弹窗组件（SimpleDeleteDialog），不再用原生 window.confirm。 */}
      <SimpleDeleteDialog
        isOpen={deleteTarget !== null}
        title={copy('删除作品', 'Delete design')}
        message={
          deleteTarget?.kind === 'zine'
            ? t('admin.zine_delete_confirm', language)
            : t('admin.canvas_delete_confirm', language)
        }
        onConfirm={confirmDeleteProject}
        onCancel={() => setDeleteTarget(null)}
        t={(key) => t(key, language)}
      />

      {/* 删除 AI 生成记录：同上；删掉的只是记录，图片本体照旧留在图库里。 */}
      <SimpleDeleteDialog
        isOpen={deleteJobTarget !== null}
        title={copy('删除记录', 'Delete record')}
        message={copy(
          '删除这条生成记录？（图片本身不会被删除）',
          'Delete this generation record? (The image itself is kept)',
        )}
        onConfirm={confirmDeleteAiImageJob}
        onCancel={() => setDeleteJobTarget(null)}
        t={(key) => t(key, language)}
      />
    </div>
  )
}
