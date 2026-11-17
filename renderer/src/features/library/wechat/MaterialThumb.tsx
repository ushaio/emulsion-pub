import { useEffect, useRef, useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import { libraryTileStyle } from '@/components/ui/library/index'
import {
  getWeChatMaterialThumb,
  type WeChatMaterialKind,
} from '@/lib/api/wechat-materials'

/**
 * 模块级缩略图缓存。
 *
 * base64 data URL 体积不小（Go 侧单张上限 3MB），且「切类型 / 切来源」都会让卡片
 * 重新挂载，所以缓存放在模块里而不是组件 state 里：重进页面命中缓存就直接出图，
 * 不再打扰后端。`''` 是**有效**的缓存值 —— 它表示「后端明确说这张没有可用的缩略图」，
 * 记下来可以避免每次进入视口都重试一次注定失败的请求。
 */
const thumbCache = new Map<string, string>()
const thumbInflight = new Map<string, Promise<string>>()

function thumbKey(kind: string, mediaId: string, materialType: string) {
  return `${kind}:${materialType}:${mediaId}`
}

function readThumb(kind: WeChatMaterialKind, mediaId: string, materialType: string): Promise<string> {
  const key = thumbKey(kind, mediaId, materialType)
  const cached = thumbCache.get(key)
  if (cached !== undefined) return Promise.resolve(cached)

  const inflight = thumbInflight.get(key)
  if (inflight) return inflight

  const request = getWeChatMaterialThumb(mediaId, kind, materialType)
    .then((dataUrl) => {
      thumbCache.set(key, dataUrl)
      return dataUrl
    })
    .catch(() => {
      // 失败不写缓存：网络抖动之后再次进入视口还能重试一次。
      return ''
    })
    .finally(() => {
      thumbInflight.delete(key)
    })

  thumbInflight.set(key, request)
  return request
}

interface MaterialThumbProps {
  mediaId: string
  kind: WeChatMaterialKind
  /** 素材类型既决定要不要请求（只有图片有内容），也参与缓存键。 */
  materialType: string
  /** 引擎是 `<img>` 的 alt，也是降级图标的可访问名称。 */
  label: string
  icon: LucideIcon
  className?: string
  /**
   * 信息栏预览态：不画瓦片的灰底（直接落在信息栏背景上）、图片按完整比例显示，
   * 与云端 / 本地信息栏的 `LibraryDetailsPreview` 表现一致。
   */
  preview?: boolean
}

/**
 * 按需加载的素材缩略图。
 *
 * 只有在进入视口（前后各留 200px 余量）时才请求后端，请求结果进模块级缓存；
 * 拿不到（非图片 / 超 3MB / 失败）就降级成类型图标 —— design.md §6①⑦ 的要求是
 * 「不留加载失败」，所以这里没有错误态，只有「图」和「图标」两种结果。
 */
export function MaterialThumb({
  mediaId,
  kind,
  materialType,
  label,
  icon: Icon,
  className,
  preview = false,
}: MaterialThumbProps) {
  const [src, setSrc] = useState(
    () => thumbCache.get(thumbKey(kind, mediaId, materialType)) ?? '',
  )
  const hostRef = useRef<HTMLDivElement | null>(null)
  // 非图片素材后端必定返回空串，干脆不发请求。
  const canLoad = materialType === 'image'

  useEffect(() => {
    const host = hostRef.current
    if (!host || !canLoad) return

    const key = thumbKey(kind, mediaId, materialType)
    const cached = thumbCache.get(key)
    if (cached !== undefined) {
      setSrc(cached)
      return
    }

    let cancelled = false
    const load = () => {
      void readThumb(kind, mediaId, materialType).then((dataUrl) => {
        if (!cancelled) setSrc(dataUrl)
      })
    }

    if (typeof IntersectionObserver === 'undefined') {
      load()
      return () => {
        cancelled = true
      }
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        observer.disconnect()
        load()
      },
      { rootMargin: '200px' },
    )
    observer.observe(host)
    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [canLoad, kind, mediaId, materialType])

  return (
    <div
      ref={hostRef}
      className={`flex items-center justify-center overflow-hidden ${className ?? 'h-full w-full'}`}
      style={preview ? undefined : libraryTileStyle()}
    >
      {src ? (
        <img
          src={src}
          alt={label}
          className={`h-full w-full ${preview ? 'object-contain' : 'object-cover'}`}
          draggable={false}
        />
      ) : (
        <Icon size={22} style={{ color: 'var(--muted-foreground)', opacity: 0.7 }} />
      )}
    </div>
  )
}
