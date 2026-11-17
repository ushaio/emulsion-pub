import { useMemo, useState, startTransition } from 'react'
import { Loader2 } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'

import { ZineCreateDialog, type ZineCreateOptions } from '@/components/zine/ZineCreateDialog'
import { ZineTemplatePreview } from '@/components/zine/ZineTemplatePreview'
import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { getBuiltinPlazaTemplates } from '@/lib/zine/project/builtin-plaza-templates'
import { getPageSizeLabel, getSpreadSize } from '@/lib/zine/layout/page-sizes'
import { buildSpreadFromPlazaTemplate } from '@/lib/zine/project/plaza'
import { zinePlazaCopy } from '@/lib/zine/project/plaza-copy'
import { usePreferences } from '@/store/preferences'
import { useZineStore } from '@/store/zine'

import { ZINE_STARTER_TEMPLATES, type ZineStarterTemplate } from './templates'
import { ZineStarterPreview } from './ZineStarterPreview'
import type { BuiltinPlazaTemplate } from '@/lib/zine/project/builtin-plaza-templates'

interface ZineTemplateBrowserProps {
  query: string
  showEmptyState?: boolean
  /** 即将导航离开（模板已建成并跳编辑器）时回调：宿主页面（如设计台）借此关掉包着本组件的弹窗——
   *  那类页面被 <Activity> 常驻缓存、从不卸载，state 不清的话回来弹窗还开着。 */
  onLeave?: () => void
}

export function ZineTemplateBrowser({ query, showEmptyState = true, onLeave }: ZineTemplateBrowserProps) {
  const navigate = useNavigate()
  const { language } = usePreferences()
  const copy = zinePlazaCopy(language)
  const [creatingTemplateId, setCreatingTemplateId] = useState<string | null>(null)
  const [customOpen, setCustomOpen] = useState(false)
  const locale = language === 'en' ? 'en-US' : 'zh-CN'
  const templates = useMemo(() => ZINE_STARTER_TEMPLATES.filter((template) => {
    if (!query) return true
    return [t('admin.zine', language), t(template.titleKey, language), t(template.descriptionKey, language), template.sizeLabel]
      .some((value) => value.toLocaleLowerCase(locale).includes(query))
  }), [language, locale, query])
  const creativeTemplates = useMemo(() => getBuiltinPlazaTemplates(language)
    .filter((template) => !query || [t('admin.zine', language), template.title, template.description, getPageSizeLabel(template)]
      .some((value) => value.toLocaleLowerCase(locale).includes(query)))
    .map((template) => {
      const size = getSpreadSize(template.pageSize, template.pageOrientation)
      return { template, size, spread: buildSpreadFromPlazaTemplate(template, size.pageW, size.pageH) }
    }), [language, locale, query])

  async function createZine(options: ZineCreateOptions, templateId = 'custom', creativeTemplate?: BuiltinPlazaTemplate) {
    if (creatingTemplateId) return
    setCreatingTemplateId(templateId)
    // 点击即关掉宿主弹窗（先关、再跳）：建成项目要等一次 save()，编辑器路由也可能还没就绪，
    // 这两段都在 await 之后 —— 若把 onLeave 也放到导航那批更新里，弹窗会一直挂在屏幕上，
    // 直到编辑器出现才消失，体感是「点了没反应、进到编辑器才关」。
    onLeave?.()
    try {
      const { pageW, pageH } = getSpreadSize(options.pageSize, options.pageOrientation, options.customSizeMm)
      const contentSpreads = creativeTemplate ? [buildSpreadFromPlazaTemplate(creativeTemplate, pageW, pageH)] : undefined
      // 空白新建（含尺寸预设）默认进快捷模式；带版式的创意模板本身已是专业排版，建好后直接进专业模式。
      const mode = creativeTemplate ? 'pro' : 'quick'
      const project = useZineStore.getState().createProject(creativeTemplate?.title ?? t('admin.zine_untitled', language), { ...options, contentSpreads, mode })
      if (!await useZineStore.getState().save()) return
      setCustomOpen(false)
      const selectedSpread = creativeTemplate ? project.spreads.find((spread) => spread.role === 'content') : undefined
      // 导航仍留在 transition 里：编辑器渲染可被打断，长帧也不阻塞输入。
      startTransition(() => {
        navigate(`/design/zine/editor/${project.id}${selectedSpread ? `?spread=${encodeURIComponent(selectedSpread.id)}` : ''}`)
      })
    } catch {
      toast.error(copy.createFailed)
    } finally {
      setCreatingTemplateId(null)
    }
  }

  function selectTemplate(template: ZineStarterTemplate) {
    if (!template.options) {
      setCustomOpen(true)
      return
    }
    void createZine(template.options, template.id)
  }

  return (
    <>
      {creativeTemplates.length > 0 && (
        <section aria-label={copy.creativeTemplates} className="mb-8">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold">{copy.creativeTemplates}</h2>
            <span className="text-[11px] text-muted-foreground">{copy.editable}</span>
          </div>
          <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(240px,1fr))]">
            {creativeTemplates.map(({ template, size, spread }) => (
              // 模板瓦片要铺满网格单元（内部分段排版 + 绝对定位遮罩），用 block + h-auto/p-0
              // 把 Button 还原成块级流式卡片，避免 Nova 的固定高度与内边距压坏版式。
              <Button
                key={template.id}
                type="button"
                variant="ghost"
                disabled={creatingTemplateId !== null}
                onClick={() => void createZine({ pageSize: template.pageSize, pageOrientation: template.pageOrientation }, template.id, template)}
                className="group block h-auto w-full overflow-hidden whitespace-normal rounded-lg border p-0 text-left font-normal transition-colors hover:border-foreground/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60"
                style={{ backgroundColor: 'var(--card)' }}
              >
                <div className="relative flex h-48 items-center justify-center overflow-hidden border-b bg-muted/40 p-4">
                  <ZineTemplatePreview slots={spread.slots} pageW={size.pageW} pageH={size.pageH} className="max-h-full w-full shadow-sm ring-1 ring-black/10" />
                  {creatingTemplateId === template.id && (
                    <span className="absolute inset-0 flex items-center justify-center bg-background/70">
                      <Loader2 size={18} className="animate-spin" />
                    </span>
                  )}
                </div>
                <span className="block p-3.5">
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{template.title}</span>
                    <span className="shrink-0 text-[10px] text-muted-foreground">{getPageSizeLabel(template)}</span>
                  </span>
                  <span className="mt-1 block text-[11px] leading-4 text-muted-foreground">{template.description}</span>
                </span>
              </Button>
            ))}
          </div>
        </section>
      )}

      {templates.length > 0 ? (
        <div>
          <h2 className="mb-4 text-sm font-semibold">{copy.blankTemplates}</h2>
          <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(190px,1fr))]">
            {templates.map((template) => (
              // 同上：空白模板瓦片同样是网格单元，用 block + h-auto/p-0 保持原来的块级排版。
              <Button
                key={template.id}
                type="button"
                variant="ghost"
                disabled={creatingTemplateId !== null}
                onClick={() => selectTemplate(template)}
                className="group block h-auto w-full overflow-hidden whitespace-normal rounded-lg border p-0 text-left font-normal transition-colors hover:border-foreground/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
              >
                <div className="relative h-44 overflow-hidden border-b" style={{ borderColor: 'var(--border)' }}>
                  <ZineStarterPreview variant={template.preview} />
                  {creatingTemplateId === template.id && (
                    <span className="absolute inset-0 flex items-center justify-center bg-background/70">
                      <Loader2 size={18} className="animate-spin" />
                    </span>
                  )}
                </div>
                <span className="block p-3.5">
                  <span className="block text-sm font-medium">{t(template.titleKey, language)}</span>
                  <span className="mt-1 block text-[11px] leading-4" style={{ color: 'var(--muted-foreground)' }}>
                    {t(template.descriptionKey, language)}
                  </span>
                  {template.sizeLabel && (
                    <span className="mt-2 block text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                      {template.sizeLabel}
                    </span>
                  )}
                </span>
              </Button>
            ))}
          </div>
        </div>
      ) : showEmptyState && creativeTemplates.length === 0 ? (
        <div className="flex min-h-72 items-center justify-center text-sm" style={{ color: 'var(--muted-foreground)' }}>
          {t('admin.design_no_templates', language)}
        </div>
      ) : null}

      <ZineCreateDialog
        open={customOpen}
        creating={creatingTemplateId !== null}
        onCancel={() => setCustomOpen(false)}
        onCreate={(options) => void createZine(options)}
      />
    </>
  )
}
