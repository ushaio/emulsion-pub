import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { localLibraryApi, parseLocalLibraryError } from '@/features/library/local/api'
import { useLocalLibraryStore } from '@/features/library/local/store'

export function useRecognitionSource(active: boolean, sessionId: string, unavailableMessage: string) {
  const [sourceId, setSourceId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const requestedId = useRef<string | null>(null)
  const selectAsset = useLocalLibraryStore((state) => state.selectAsset)

  const selectSource = useCallback((assetId: string | null) => {
    if (requestedId.current === assetId) return
    requestedId.current = assetId
    setSourceId(assetId)
    setLoading(Boolean(assetId))
    selectAsset(null)
  }, [selectAsset])

  useEffect(() => {
    if (!active) selectSource(null)
  }, [active, selectSource])

  useLayoutEffect(() => { selectSource(null) }, [sessionId, selectSource])

  useEffect(() => {
    if (!active || !sourceId || requestedId.current !== sourceId) return
    let cancelled = false
    setLoading(true)
    void localLibraryApi.listAssets({ ids: [sourceId], limit: 1 }).then((result) => {
      if (cancelled || requestedId.current !== sourceId) return
      const source = result.items.find((asset) => asset.id === sourceId)
      if (!source) throw new Error(unavailableMessage)
      selectAsset(source)
    }).catch((error) => {
      if (!cancelled && requestedId.current === sourceId) toast.error(parseLocalLibraryError(error).message)
    }).finally(() => {
      if (!cancelled && requestedId.current === sourceId) setLoading(false)
    })
    return () => { cancelled = true }
  }, [active, sessionId, sourceId, unavailableMessage, selectAsset])

  return { sourceId, loading, selectSource }
}
