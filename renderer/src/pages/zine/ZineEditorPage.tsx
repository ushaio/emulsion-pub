import { useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { ZineEditor } from '@/components/zine/ZineEditor'
import { t } from '@/lib/i18n'
import { usePreferences } from '@/store/preferences'
import { useZineStore } from '@/store/zine'

export function ZineEditorPage() {
  const { projectId } = useParams()
  const [searchParams] = useSearchParams()
  const requestedSpreadId = searchParams.get('spread')
  const navigate = useNavigate()
  const { language } = usePreferences()
  const project = useZineStore((state) => state.project)
  const loadProject = useZineStore((state) => state.loadProject)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false

    async function load() {
      if (!projectId) {
        setError(t('common.error', language))
        setLoading(false)
        return
      }

      // 菜单页被 CachedMenuOutlet 常驻缓存：切走再回来 effect 会重建，但项目状态还在
      // store 里。这时不能再读一遍盘——loadProject 会把撤销栈、当前页与选中项一起重置，
      // 表现出来就是「切回菜单，页面被初始化了」。只有 store 里不是这个项目时才真正加载。
      if (useZineStore.getState().project?.id === projectId) {
        // 指定了要打开的那一页（从模板/列表带着 ?spread= 进来）仍然要跳过去。
        if (requestedSpreadId) useZineStore.getState().setActiveSpread(requestedSpreadId)
        setLoading(false)
        setError(null)
        return
      }

      setLoading(true)
      setError(null)

      try {
        await loadProject(projectId)
        const loadedProject = useZineStore.getState().project
        if (!cancelled && (!loadedProject || loadedProject.id !== projectId)) {
          setError(t('admin.zine_no_projects', language))
        } else if (!cancelled && requestedSpreadId) {
          useZineStore.getState().setActiveSpread(requestedSpreadId)
        }
      } catch {
        if (!cancelled) setError(t('common.error', language))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void load()

    return () => {
      cancelled = true
    }
  }, [language, loadProject, projectId, requestedSpreadId])

  if (loading) {
    return (
      <div className="zine-desk flex h-full items-center justify-center" style={{ color: 'var(--muted-foreground)' }}>
        <Loader2 size={22} className="animate-spin" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="zine-desk flex h-full flex-col items-center justify-center gap-4">
        <p className="text-sm" style={{ color: 'var(--destructive)' }}>{error}</p>
        <Button
          type="button"
          variant="outline"
          onClick={() => navigate('/design/zine')}
          className="gap-1.5 px-3 py-2 text-sm"
        >
          <ArrowLeft size={15} />
          {t('admin.zine_back', language)}
        </Button>
      </div>
    )
  }

  return project ? <ZineEditor /> : null
}
