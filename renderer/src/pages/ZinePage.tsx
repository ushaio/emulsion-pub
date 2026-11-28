import { ScrollArea } from '@/components/ui/scroll-area'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { BookImage, Plus, Trash2 } from 'lucide-react'

import { PageHeader } from '@/components/layout/PageHeader'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { PageThumb } from '@/components/zine/PageThumb'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import { t } from '@/lib/i18n'
import { getPageSizeLabel, getProjectSpreadSize } from '@/lib/zine/layout/page-sizes'
import { deleteZineProject, listZineProjects } from '@/lib/zine/project/store'
import type { ZineProject } from '@/lib/zine/types'
import { usePreferences } from '@/store/preferences'

function formatProjectDate(timestamp: number, language: string) {
  return new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp))
}

function ProjectCover({ project }: { project: ZineProject }) {
  const spread = project.spreads[0]
  const { spreadW, spreadH } = getProjectSpreadSize(project)
  const thumbWidth = Math.min(204, Math.round(122 * (spreadW / spreadH)))

  return (
    <div className="zine-desk flex h-40 items-center justify-center overflow-hidden">
      {spread ? (
        <div className="transition-transform duration-300 group-hover:scale-[1.04]">
          <PageThumb project={project} spread={spread} width={thumbWidth} />
        </div>
      ) : (
        <BookImage className="size-[22px] text-muted-foreground" />
      )}
    </div>
  )
}

export function ZinePage() {
  const navigate = useNavigate()
  const { language } = usePreferences()
  const projectsRevision = useDataRevision('zine-projects')
  const [projects, setProjects] = useState<ZineProject[]>([])
  const [loading, setLoading] = useState(true)
  const [busyProjectId, setBusyProjectId] = useState<string | null>(null)

  async function refreshProjects() {
    setLoading(true)
    try {
      setProjects(await listZineProjects())
    } finally {
      setLoading(false)
    }
  }

  // 菜单页常驻缓存：切回本页不重新加载；从编辑器保存/删除项目后才重新读取列表
  useCachedPageEffect(() => {
    void refreshProjects()
  }, [projectsRevision])

  async function handleDeleteProject(id: string) {
    if (!window.confirm(t('admin.zine_delete_confirm', language))) return

    setBusyProjectId(id)
    try {
      await deleteZineProject(id)
      await refreshProjects()
    } finally {
      setBusyProjectId(null)
    }
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={t('admin.zine', language)}
        actions={(
          <Button
            type="button"
            onClick={() => navigate('/design/new?type=zine')}
            className="gap-2"
          >
            <Plus className="size-3.5" />
            {t('admin.zine_new', language)}
          </Button>
        )}
      />

      <ScrollArea className="flex-1" contentClassName="p-6" orientation="both" as="main">
        {loading ? (
          <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(240px,1fr))]">
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                <div className="h-40 animate-pulse" style={{ backgroundColor: 'var(--muted)' }} />
                <div className="space-y-2 p-4">
                  <div className="h-4 w-2/3 animate-pulse rounded" style={{ backgroundColor: 'var(--muted)' }} />
                  <div className="h-3 w-1/2 animate-pulse rounded" style={{ backgroundColor: 'var(--muted)' }} />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <>
            <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(240px,1fr))]">
              <Button
                type="button"
                variant="outline"
                onClick={() => navigate('/design/new?type=zine')}
                className="min-h-[248px] flex-col gap-3 rounded-lg border-2 border-dashed bg-transparent text-muted-foreground whitespace-normal transition hover:border-primary hover:bg-transparent hover:text-primary"
              >
                <span className="flex h-11 w-11 items-center justify-center rounded-full border border-dashed border-current">
                  <Plus className="size-[18px]" />
                </span>
                <span className="text-sm font-medium">{t('admin.zine_new', language)}</span>
              </Button>

              {projects.map((project) => {
                const sizeLabel = getPageSizeLabel(project)
                const orientationLabel = t(
                  project.pageOrientation === 'portrait' ? 'admin.zine_orientation_portrait' : 'admin.zine_orientation_landscape',
                  language,
                )

                return (
                  <div key={project.id} className="group relative">
                    {/* 整张卡片就是一个 Button（variant=ghost 铺满），删除按钮浮在右上角成为兄弟节点，
                        避免按钮嵌套按钮（HTML 不允许）。 */}
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => navigate(`/design/zine/editor/${project.id}`)}
                      className="flex h-auto w-full flex-col items-stretch gap-0 overflow-hidden rounded-lg border border-border bg-card p-0 text-left font-normal whitespace-normal shadow-none transition hover:border-foreground/40 hover:bg-card"
                      aria-label={`${t('admin.zine_open', language)} ${project.title}`}
                    >
                      <ProjectCover project={project} />

                      <span className="block w-full border-t border-border p-4">
                        <span className="flex items-start justify-between gap-2">
                          <span className="block min-w-0 truncate pr-7 font-serif text-[15px] font-medium tracking-tight text-foreground">{project.title}</span>
                        </span>

                        <span className="mt-1 block text-[11px] text-muted-foreground">
                          {t('admin.zine_spreads_count', language, { count: project.spreads.length })} · {sizeLabel} {orientationLabel}
                        </span>
                        <span className="mt-0.5 block text-[11px] text-muted-foreground">
                          {t('admin.zine_updated_at', language, { time: formatProjectDate(project.updatedAt, language) })}
                        </span>
                      </span>
                    </Button>

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => void handleDeleteProject(project.id)}
                      disabled={busyProjectId === project.id}
                      className="absolute top-3 right-3 rounded-md bg-background/80 text-destructive opacity-0 transition hover:bg-destructive/10 focus-visible:opacity-100 group-hover:opacity-100 disabled:cursor-wait disabled:opacity-60"
                      aria-label={t('admin.zine_delete_confirm', language)}
                      title={t('common.delete', language)}
                    >
                      {busyProjectId === project.id ? <Spinner className="size-[13px]" /> : <Trash2 className="size-[13px]" />}
                    </Button>
                  </div>
                )
              })}
            </div>

            {projects.length === 0 && (
              <p className="mt-6 text-center text-sm" style={{ color: 'var(--muted-foreground)' }}>
                {t('admin.zine_no_projects', language)}
              </p>
            )}
          </>
        )}
      </ScrollArea>
    </div>
  )
}
