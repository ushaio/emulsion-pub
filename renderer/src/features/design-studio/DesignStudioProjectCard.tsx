import { useState } from 'react'
import { BookOpen, Grid2X2, ArrowUpRight, Trash2, Clock } from 'lucide-react'
import { useNavigate } from 'react-router-dom'

import { CanvasProjectPreview } from '@/components/design-canvas/CanvasProjectPreview'
import { Button } from '@/components/ui/button'
import { PageThumb } from '@/components/zine/PageThumb'
import { getProjectSpreadSize } from '@/lib/zine/layout/page-sizes'
import type { CanvasProject } from '@/lib/design-canvas/types'
import type { ZineProject } from '@/lib/zine/types'

export type StudioProjectItem =
  | ({ kind: 'zine' } & ZineProject)
  | ({ kind: 'collage' } & CanvasProject)

interface DesignStudioProjectCardProps {
  project: StudioProjectItem
  language: string
  onDelete?: (project: StudioProjectItem) => void
}

export function DesignStudioProjectCard({
  project,
  language,
  onDelete,
}: DesignStudioProjectCardProps) {
  const navigate = useNavigate()
  const en = language === 'en'
  const [hovered, setHovered] = useState(false)

  const isZine = project.kind === 'zine'
  const editUrl = isZine
    ? `/design/zine/editor/${project.id}`
    : `/design/canvas/editor/${project.id}`

  const title = project.title?.trim() || (en ? 'Untitled Design' : '未命名设计')
  const dateStr = new Intl.DateTimeFormat(en ? 'en-US' : 'zh-CN', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(project.updatedAt))

  return (
    <div
      className="studio-card group relative flex flex-col overflow-hidden rounded-xl border"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        borderColor: 'var(--border)',
        backgroundColor: 'var(--card)',
      }}
    >
      {/* 顶部设计稿缩略预览舞台：内部叠着绝对定位的类型徽标与缩略稿，必须铺满 h-48。
          用 h-48 / p-0 / gap-0 / rounded-none / border-0 覆盖掉 Nova Button 的固定高度、
          内边距与描边；下边线仍由 .studio-card-stage 提供。 */}
      <Button
        type="button"
        variant="ghost"
        onClick={() => navigate(editUrl)}
        className="studio-card-stage relative flex h-48 w-full items-center justify-center gap-0 overflow-hidden rounded-none border-0 p-0 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
        style={{
          background: 'color-mix(in srgb, var(--muted) 40%, var(--card))',
        }}
      >
        {isZine ? (
          <div className="flex h-full w-full items-center justify-center p-3">
            {project.spreads[0] ? (
              (() => {
                const { spreadW, spreadH } = getProjectSpreadSize(project)
                const thumbWidth = Math.min(220, Math.round(135 * (spreadW / spreadH)))
                return (
                  <div className="relative shadow-md rounded-[2px] overflow-hidden ring-1 ring-black/10">
                    <PageThumb
                      project={project}
                      spread={project.spreads[0]}
                      width={thumbWidth}
                    />
                  </div>
                )
              })()
            ) : (
              <div className="flex flex-col items-center justify-center text-muted-foreground gap-2">
                <BookOpen size={28} strokeWidth={1.3} />
                <span className="text-[11px]">{en ? 'Empty Spread' : '空白画页'}</span>
              </div>
            )}
          </div>
        ) : (
          <div className="h-full w-full">
            <CanvasProjectPreview project={project} />
          </div>
        )}

        {/* 悬停时的快捷遮罩徽标 */}
        <div
          className="absolute right-2.5 top-2.5 flex size-7 items-center justify-center rounded-full bg-background/80 text-foreground backdrop-blur-md opacity-0 shadow-sm group-hover:opacity-100"
          title={en ? 'Open Editor' : '进入设计编辑'}
        >
          <ArrowUpRight size={14} />
        </div>

        {/* 类型微徽标 */}
        <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[10px] font-medium tracking-wide bg-background/85 text-foreground backdrop-blur-md border border-border/50 shadow-xs">
          {isZine ? (
            <>
              <BookOpen size={11} className="text-primary" />
              <span>Zine</span>
            </>
          ) : (
            <>
              <Grid2X2 size={11} className="text-primary" />
              <span>{en ? 'Collage' : '拼图'}</span>
            </>
          )}
        </div>
      </Button>

      {/* 底部信息栏 */}
      <div className="flex items-center justify-between gap-3 p-3.5 border-t" style={{ borderColor: 'var(--border)' }}>
        <Button
          variant="ghost"
          onClick={() => navigate(editUrl)}
          className="h-auto min-w-0 flex-1 flex-col items-start justify-start gap-0 p-0 text-left hover:bg-transparent"
        >
          <span className="block truncate text-sm font-semibold tracking-tight text-foreground group-hover:text-primary transition-colors">
            {title}
          </span>
          <span className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground tabular-nums">
            <Clock size={11} className="shrink-0" />
            <span>{dateStr}</span>
          </span>
        </Button>

        {onDelete && (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={(e) => {
              e.stopPropagation()
              onDelete(project)
            }}
            aria-label={en ? 'Delete design' : '删除作品'}
            title={en ? 'Delete design' : '删除作品'}
            className="shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-destructive/10 hover:text-destructive"
          >
            <Trash2 size={13} />
          </Button>
        )}
      </div>
    </div>
  )
}
