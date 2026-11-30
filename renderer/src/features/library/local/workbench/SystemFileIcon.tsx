import { useEffect, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { useLocalLibraryStore } from '@/features/library/local/store'
import type { LocalAsset } from '@/features/library/local/types'

export function SystemFileIcon({ asset, errorLabel }: {
  asset: LocalAsset
  errorLabel: string
}) {
  const sessionId = useLocalLibraryStore((state) => state.snapshot?.sessionId)
  const version = JSON.stringify([asset.relativePath, asset.modifiedAtNs, asset.byteSize, asset.availability])
  const key = JSON.stringify([sessionId, asset.id, version])
  const [result, setResult] = useState<{ key: string; url?: string; error?: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    const read = async () => {
      try {
        const bridge = window.__EMULSION__
        if (!bridge || !sessionId) throw new Error('FILE_ICON_DESKTOP_REQUIRED')
        const url = await bridge.getLibraryFileIcon({ sessionId, assetId: asset.id, version })
        if (!cancelled) setResult({ key, url })
      } catch (error) {
        if (!cancelled) setResult({ key, error: error instanceof Error ? error.message : String(error) })
      }
    }
    void read()
    return () => { cancelled = true }
  }, [sessionId, asset.id, version, key])

  const current = result?.key === key ? result : null
  return (
    <span className="flex size-8 shrink-0 items-center justify-center" title={current?.error ? errorLabel : undefined}>
      {current?.url && <img src={current.url} width={32} height={32} alt="" draggable={false} className="size-8 object-contain"
        onError={() => setResult({ key, error: 'FILE_ICON_IMAGE_UNAVAILABLE' })} />}
      {current?.error && <TriangleAlert className="size-5 text-muted-foreground" aria-label={errorLabel} />}
    </span>
  )
}
