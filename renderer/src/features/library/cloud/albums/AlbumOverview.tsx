import { useState } from 'react'
import type { ReactNode } from 'react'
import { Image as ImageIcon, MapPin } from 'lucide-react'

import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { resolveAssetUrl } from '@/lib/api'
import { t, type Locale } from '@/lib/i18n'
import type { Album } from '@/types/index'

export function Field({ label, required, children }: { label: string; required?: boolean; children: ReactNode }) {
  return (
    <label className="block">
      <span className="block mb-1.5 text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
        {label}
        {required && <span className="ml-0.5" style={{ color: 'var(--destructive)' }}>*</span>}
      </span>
      {children}
    </label>
  )
}

export function AlbumPreviewCard({ album, language }: { album: Album; language: Locale }) {
  return (
    <div className="rounded-lg border overflow-hidden" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}>
      <div className="aspect-video relative" style={{ backgroundColor: 'var(--muted)' }}>
        {album.coverUrl ? (
          <img src={resolveAssetUrl(album.coverUrl)} alt="" className="w-full h-full object-cover" />
        ) : (
          <div className="flex flex-col items-center justify-center h-full gap-1.5" style={{ color: 'var(--muted-foreground)' }}>
            <ImageIcon size={24} className="opacity-40" />
            <span className="text-[10px]">{t('admin.no_cover', language)}</span>
          </div>
        )}
      </div>
      <div className="p-3">
        <div className="flex items-center justify-between gap-2 mb-1">
          <h3 className="text-sm font-medium truncate">{album.name.trim() || t('admin.untitled_album', language)}</h3>
          <span className="text-[10px] px-1.5 py-0.5 rounded shrink-0"
            style={{
              backgroundColor: album.isPublished ? 'var(--accent)' : 'var(--muted)',
              color: album.isPublished ? 'var(--accent-foreground)' : 'var(--muted-foreground)',
            }}>
            {album.isPublished ? t('admin.albums_status_published', language) : t('admin.albums_status_draft', language)}
          </span>
        </div>
        {album.location && (
          <p className="mb-1 flex items-center gap-1 text-xs" style={{ color: 'var(--muted-foreground)' }}>
            <MapPin size={12} className="shrink-0" />
            <span className="truncate">{album.location}</span>
          </p>
        )}
        <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
          {album.photoCount} {t('admin.photos', language)}
        </p>
      </div>
    </div>
  )
}

export function AlbumOverview({ album, onChange, language, autoFocus }: {
  album: Album
  onChange: (album: Album) => void
  language: Locale
  autoFocus?: boolean
}) {
  const [nameTouched, setNameTouched] = useState(false)
  const update = (patch: Partial<Album>) => onChange({ ...album, ...patch })
  const nameEmpty = !album.name.trim()

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
      <div className="space-y-5">
        <section className="rounded-lg border p-5" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}>
          <h3 className="mb-4 text-sm font-medium">{t('admin.album_basic_info', language)}</h3>
          <div className="space-y-4">
            <Field label={t('admin.album_name', language)} required>
              <Input
                autoFocus={autoFocus}
                value={album.name}
                onChange={event => update({ name: event.target.value })}
                onBlur={() => setNameTouched(true)}
                placeholder={t('admin.album_name_placeholder', language)}
                maxLength={60}
                aria-invalid={nameTouched && nameEmpty}
              />
              {nameTouched && nameEmpty && (
                <p className="mt-1.5 text-xs" style={{ color: 'var(--destructive)' }}>
                  {t('admin.album_name_required', language)}
                </p>
              )}
            </Field>
            <Field label={t('admin.album_location', language)}>
              <div className="relative">
                <MapPin size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--muted-foreground)' }} />
                <Input
                  value={album.location ?? ''}
                  onChange={event => update({ location: event.target.value })}
                  placeholder={t('admin.album_location_placeholder', language)}
                  maxLength={80}
                  className="pl-9"
                />
              </div>
            </Field>
            <Field label={t('admin.description', language)}>
              <Textarea
                value={album.description ?? ''}
                onChange={event => update({ description: event.target.value })}
                placeholder={t('admin.description_placeholder', language)}
                rows={4}
                maxLength={300}
                className="resize-none"
              />
              <p className="mt-1 text-right text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                {(album.description ?? '').length}/300
              </p>
            </Field>
          </div>
        </section>

        <section className="rounded-lg border p-5" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}>
          <h3 className="mb-4 text-sm font-medium">{t('admin.album_display_settings', language)}</h3>
          <div className="space-y-4">
            <Field label={t('admin.sort_order', language)}>
              <Input
                type="number"
                value={album.sortOrder}
                onChange={event => update({ sortOrder: Number(event.target.value) || 0 })}
                className="w-40"
              />
              <p className="mt-1.5 text-xs" style={{ color: 'var(--muted-foreground)' }}>{t('admin.sort_order_hint', language)}</p>
            </Field>
            <div className="flex items-start gap-3 p-4 rounded-lg border" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--background)' }}>
              <Checkbox
                id="album-published"
                checked={album.isPublished}
                onCheckedChange={checked => update({ isPublished: checked === true })}
                className="mt-0.5"
              />
              <label htmlFor="album-published" className="cursor-pointer">
                <span className="block text-sm font-medium">{t('admin.publish', language)}</span>
                <span className="block mt-0.5 text-xs" style={{ color: 'var(--muted-foreground)' }}>{t('admin.publish_hint', language)}</span>
              </label>
            </div>
          </div>
        </section>
      </div>

      <div className="lg:sticky lg:top-0">
        <p className="mb-2 text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
          {t('admin.album_preview', language)}
        </p>
        <AlbumPreviewCard album={album} language={language} />
      </div>
    </div>
  )
}
