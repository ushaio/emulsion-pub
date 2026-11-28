import { ScrollArea } from '@/components/ui/scroll-area'
import { useState } from 'react'
import { Grid2X2, Plus, Trash2 } from 'lucide-react'
import { useNavigate } from 'react-router-dom'

import { CanvasProjectPreview } from '@/components/design-canvas/CanvasProjectPreview'
import { PageHeader } from '@/components/layout/PageHeader'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import { deleteCanvasProject, listCanvasProjects } from '@/lib/design-canvas/project'
import type { CanvasProject } from '@/lib/design-canvas/types'
import { t } from '@/lib/i18n'
import { usePreferences } from '@/store/preferences'

export function CanvasProjectsPage() {
  const navigate = useNavigate()
  const { language } = usePreferences()
  const revision = useDataRevision('canvas-projects')
  const [projects, setProjects] = useState<CanvasProject[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)

  async function refresh() {
    setLoading(true)
    try { setProjects((await listCanvasProjects()).filter((project) => project.kind === 'collage')) }
    finally { setLoading(false) }
  }

  useCachedPageEffect(() => { void refresh() }, [revision])

  async function remove(id: string) {
    if (!window.confirm(t('admin.canvas_delete_confirm', language))) return
    setBusyId(id)
    try { await deleteCanvasProject(id); await refresh() }
    finally { setBusyId(null) }
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={t('admin.design_tool_collage', language)} actions={(
        <Button type="button" onClick={() => navigate('/design/new?type=collage')} className="gap-2">
          <Plus className="size-3.5" />{t('admin.design_new', language)}
        </Button>
      )} />
      <ScrollArea className="min-h-0 flex-1" contentClassName="px-6 py-6" orientation="both" as="main">
        {loading ? (
          <div className="flex h-64 items-center justify-center"><Spinner className="size-5 text-muted-foreground" /></div>
        ) : projects.length === 0 ? (
          <div className="flex min-h-[420px] flex-col items-center justify-center border border-dashed border-border">
            <Grid2X2 className="size-7 text-muted-foreground" strokeWidth={1.4} />
            <p className="mt-4 text-sm font-medium">{t('admin.canvas_empty_title', language)}</p>
            <Button type="button" onClick={() => navigate('/design/new?type=collage')} className="mt-4 gap-2"><Plus className="size-3.5" />{t('admin.canvas_choose_template', language)}</Button>
          </div>
        ) : (
          <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(220px,1fr))]">
            {projects.map((project) => (
              <div key={project.id} className="group overflow-hidden rounded-lg border border-border bg-card">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => navigate(`/design/canvas/editor/${project.id}`)}
                  aria-label={`${t('admin.design_tool_collage', language)} ${project.title}`}
                  className="block h-48 w-full rounded-none border-b border-border p-0 text-left font-normal hover:bg-transparent"
                >
                  <CanvasProjectPreview project={project} />
                </Button>
                <div className="flex items-center gap-3 p-3.5">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => navigate(`/design/canvas/editor/${project.id}`)}
                    className="h-auto min-w-0 flex-1 flex-col items-start gap-0 rounded-none p-0 text-left font-normal hover:bg-transparent"
                  >
                    <span className="block w-full truncate text-sm font-medium">{project.title}</span>
                    <span className="mt-1 block text-[10px] tabular-nums text-muted-foreground">{new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(project.updatedAt)}</span>
                  </Button>
                  <Button type="button" variant="ghost" size="icon" disabled={busyId === project.id} onClick={() => void remove(project.id)} aria-label={t('admin.canvas_delete', language)} title={t('admin.canvas_delete', language)} className="shrink-0 rounded-md opacity-0 transition-colors hover:bg-secondary focus:opacity-100 group-hover:opacity-100 disabled:opacity-40">
                    {busyId === project.id ? <Spinner className="size-3.5" /> : <Trash2 className="size-3.5" />}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  )
}
