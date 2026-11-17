import { useEffect, useState } from 'react'
import { getCanvasAssetBlob } from '@/lib/design-canvas/project'
import type { CanvasProject } from '@/lib/design-canvas/types'

export function CanvasProjectPreview({ project }: { project: CanvasProject }) {
  const [assetUrls, setAssetUrls] = useState<Record<string, string>>({})

  useEffect(() => {
    let active = true
    const urlsToRevoke: string[] = []

    // 收集项目中所有图片元素所关联的 asset
    const imageAssetIds = new Set<string>()
    for (const el of project.elements) {
      if (el.type === 'image' && el.assetId) {
        imageAssetIds.add(el.assetId)
      }
    }

    if (imageAssetIds.size === 0) {
      setAssetUrls({})
      return
    }

    const loadImages = async () => {
      const mapping: Record<string, string> = {}
      await Promise.all(
        Array.from(imageAssetIds).map(async (assetId) => {
          const asset = project.assets.find((a) => a.id === assetId)
          if (!asset) return
          try {
            const blob = await getCanvasAssetBlob(asset.blobId)
            if (blob && active) {
              const url = URL.createObjectURL(blob)
              urlsToRevoke.push(url)
              mapping[assetId] = url
            }
          } catch {
            // 忽略单张图片加载失败
          }
        }),
      )
      if (active) {
        setAssetUrls(mapping)
      }
    }

    void loadImages()

    return () => {
      active = false
      urlsToRevoke.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [project.assets, project.elements])

  const isWide = project.width >= project.height
  // 保持合理的预览比例
  const widthRatio = isWide ? '88%' : '58%'

  return (
    <div
      className="flex h-full w-full items-center justify-center p-3 select-none"
      style={{ backgroundColor: 'color-mix(in srgb, var(--muted) 45%, var(--card))' }}
    >
      <div
        className="relative max-h-full max-w-full overflow-hidden rounded-[3px] border shadow-sm transition-transform duration-300"
        style={{
          aspectRatio: `${project.width} / ${project.height}`,
          width: widthRatio,
          backgroundColor: project.background || '#ffffff',
          borderColor: 'var(--border)',
        }}
      >
        {project.elements.map((element) => {
          const left = `${(element.x / project.width) * 100}%`
          const top = `${(element.y / project.height) * 100}%`
          const width = `${(element.width / project.width) * 100}%`
          const height = `${(element.height / project.height) * 100}%`
          const transform = `rotate(${element.rotation}deg)`
          const opacity = element.opacity ?? 1

          if (element.type === 'shape') {
            return (
              <div
                key={element.id}
                className="absolute pointer-events-none"
                style={{
                  left,
                  top,
                  width,
                  height,
                  transform,
                  opacity,
                  backgroundColor: element.fill,
                  borderRadius:
                    element.shape === 'ellipse'
                      ? '50%'
                      : `${(element.radius / (project.width || 1)) * 100}%`,
                }}
              />
            )
          }

          if (element.type === 'text') {
            // 文字缩放比例估算，避免文字溢出
            const fontScale = (element.fontSize / (project.height || 1000)) * 100
            return (
              <div
                key={element.id}
                className="absolute flex pointer-events-none overflow-hidden select-none"
                style={{
                  left,
                  top,
                  width,
                  height,
                  transform,
                  opacity,
                  color: element.color,
                  fontFamily: element.fontFamily,
                  fontWeight: element.fontWeight,
                  justifyContent:
                    element.align === 'center'
                      ? 'center'
                      : element.align === 'right'
                        ? 'flex-end'
                        : 'flex-start',
                  fontSize: `${Math.max(6, fontScale * 2)}px`,
                  lineHeight: 1.2,
                }}
              >
                <span className="truncate">{element.text}</span>
              </div>
            )
          }

          if (element.type === 'image') {
            const url = element.assetId ? assetUrls[element.assetId] : null
            return (
              <div
                key={element.id}
                className="absolute overflow-hidden pointer-events-none"
                style={{
                  left,
                  top,
                  width,
                  height,
                  transform,
                  opacity,
                  backgroundColor: url ? 'transparent' : 'rgba(0,0,0,0.06)',
                  borderRadius: element.radius ? `${(element.radius / project.width) * 100}%` : '0px',
                }}
              >
                {url ? (
                  <img
                    src={url}
                    alt=""
                    className="h-full w-full"
                    style={{ objectFit: element.fit || 'cover' }}
                    draggable={false}
                  />
                ) : (
                  <div className="h-full w-full bg-zinc-200/50 dark:bg-zinc-800/50 border border-black/5" />
                )}
              </div>
            )
          }

          return null
        })}
      </div>
    </div>
  )
}
