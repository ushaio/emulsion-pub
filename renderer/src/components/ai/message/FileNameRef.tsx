import { useCallback, useEffect, useState } from 'react'
import { ImageOff, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { ImageViewer } from '@/components/ai/image/ImageViewer'
import { useLanguage } from '@/contexts/LanguageContext'
import { localLibraryApi } from '@/features/library/local/api'
import './FileNameRef.css'

type ResolvedImageFile = {
  fileName: string
  thumbUrl: string
  imageUrl: string
}

const resolvedCache = new Map<string, ResolvedImageFile>()
const missedCache = new Set<string>()
const inflight = new Map<string, Promise<ResolvedImageFile | null>>()

async function resolveImageFile(name: string): Promise<ResolvedImageFile | null> {
  const key = name.toLowerCase()
  const cached = resolvedCache.get(key)
  if (cached) return cached
  if (missedCache.has(key)) return null
  const pending = inflight.get(key)
  if (pending) return pending

  const task = (async () => {
    const stem = name.replace(/\.[^.]+$/, '') || name
    const result = await localLibraryApi.searchAcrossLibraries({
      query: { search: stem, photosOnly: true, limit: 30 },
      limit: 30,
    })
    const assets = result.items.map(item => item.asset)
    const exact = assets.find(asset => asset.fileName.toLowerCase() === key)
      ?? assets.find(asset => asset.fileName.toLowerCase().replace(/\.[^.]+$/, '') === stem.toLowerCase())
    const imageUrl = exact ? exact.previewUrl || exact.originalUrl || exact.thumbnailUrl : ''
    if (!exact || !imageUrl) {
      missedCache.add(key)
      return null
    }
    const resolved = {
      fileName: exact.fileName,
      thumbUrl: exact.thumbnailUrl || imageUrl,
      imageUrl,
    }
    resolvedCache.set(key, resolved)
    return resolved
  })().catch(() => null).finally(() => {
    inflight.delete(key)
  })
  inflight.set(key, task)
  return task
}

/**
 * AI 回复里的图片文件名：悬浮看缩略图，点击打开对话里同一个大图查看器。
 * 只在文件名能落到本地资源库里的图片时才有预览；找不到就只显示文件名。
 */
export function FileNameRef({ name, code = false, t }: {
  name: string
  code?: boolean
  t: (key: string) => string
}) {
  const [open, setOpen] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [viewerUrl, setViewerUrl] = useState<string | null>(null)
  const { locale } = useLanguage()
  const zh = locale === 'zh'
  const key = name.toLowerCase()
  // 结果落在模块级缓存里，渲染时现读：组件被重挂载也不会把「已解析」退回加载中。
  const cached = resolvedCache.get(key)
  const resolved = cached ?? (missedCache.has(key) || attempted ? null : undefined)

  const ensureResolved = useCallback(async () => {
    if (cached) return cached
    if (missedCache.has(key) || attempted) return null
    const value = await resolveImageFile(name)
    setAttempted(true)
    return value
  }, [attempted, cached, key, name])

  useEffect(() => {
    if (open) void ensureResolved()
  }, [open, ensureResolved])

  const openViewer = async () => {
    const value = resolved === undefined ? await ensureResolved() : resolved
    if (!value) {
      toast.error(t('admin.ai_file_preview_not_found'))
      return
    }
    setViewerUrl(value.imageUrl)
  }

  return (
    <>
      <HoverCard open={open} onOpenChange={setOpen}>
        <HoverCardTrigger asChild>
          <button
            type="button"
            className={`ai-file-name${code ? ' ai-file-name--code' : ''}`}
            title={name}
            aria-label={zh ? `预览图片 ${name}` : `Preview image ${name}`}
            onClick={() => void openViewer()}
          >
            {name}
          </button>
        </HoverCardTrigger>
        <HoverCardContent side="top" align="center" className="ai-file-name__content">
          {resolved === undefined ? (
            <div className="ai-file-name__state">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              <span>{t('common.loading')}</span>
            </div>
          ) : resolved ? (
            <>
              <img className="ai-file-name__thumb" src={resolved.thumbUrl} alt={resolved.fileName} loading="lazy" />
              <span className="ai-file-name__caption">{resolved.fileName}</span>
              <span className="ai-file-name__hint">{zh ? '点击查看大图' : 'Click to enlarge'}</span>
            </>
          ) : (
            <div className="ai-file-name__state">
              <ImageOff className="size-4" aria-hidden="true" />
              <span>{t('admin.ai_file_preview_not_found')}</span>
            </div>
          )}
        </HoverCardContent>
      </HoverCard>
      {viewerUrl && (
        <ImageViewer
          images={[viewerUrl]}
          index={0}
          onIndexChange={() => {}}
          onClose={() => setViewerUrl(null)}
          t={t}
        />
      )}
    </>
  )
}
