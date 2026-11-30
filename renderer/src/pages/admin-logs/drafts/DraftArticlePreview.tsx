import type { CSSProperties } from 'react'
import { Calendar, Image as ImageIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

export interface DraftArticlePreviewProps {
  title: string
  coverUrl?: string
  coverStyle?: CSSProperties
  savedAt: number
  photoCount: number
  status?: string
  onOpen?: () => void
  t: (key: string) => string
}

export function DraftArticlePreview({ title, coverUrl, coverStyle, savedAt, photoCount, status, onOpen, t }: DraftArticlePreviewProps) {
  const saved = new Date(savedAt)
  return <div className="draft-article-preview">
    {coverUrl && <div className="draft-article-preview-cover">
      <img key={coverUrl} src={coverUrl} alt="" draggable={false} decoding="async" width={320} height={156} style={coverStyle} />
    </div>}
    <div className="space-y-3 p-3.5">
      <h3 className="text-balance break-words text-sm font-semibold leading-relaxed text-popover-foreground">
        {onOpen ? <Button
          type="button"
          variant="unstyled"
          size="none"
          data-preview-open=""
          className="block w-full rounded-sm text-left text-balance whitespace-normal font-semibold leading-relaxed transition-colors hover:text-primary hover:underline underline-offset-4"
          onClick={onOpen}
        >{title}</Button> : title}
      </h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs leading-5">
        <dt className="flex items-center gap-1.5 text-muted-foreground"><Calendar size={13} aria-hidden="true" />{t('admin.local_preview_saved')}</dt>
        <dd className="min-w-0"><time dateTime={saved.toISOString()} className="flex flex-wrap gap-x-2 tabular-nums"><span>{saved.toLocaleDateString()}</span><span>{saved.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></time></dd>
        {photoCount > 0 && <>
          <dt className="flex items-center gap-1.5 text-muted-foreground"><ImageIcon size={13} aria-hidden="true" />{t('admin.local_preview_photos')}</dt>
          <dd>{t('admin.local_preview_photo_count').replace('{count}', String(photoCount))}</dd>
        </>}
      </dl>
      {status && <div className="flex flex-wrap gap-1.5 border-t border-border/60 pt-3">
        {status.split(' · ').map(label => <span key={label} className="rounded bg-muted px-2 py-0.5 text-xs leading-5 text-popover-foreground">{label}</span>)}
      </div>}
    </div>
  </div>
}
