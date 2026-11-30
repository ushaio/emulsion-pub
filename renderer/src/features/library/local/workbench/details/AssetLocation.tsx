import { useEffect, useState } from 'react'
import { Browser, Events } from '@wailsio/runtime'
import { Info, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { ResolveLibraryLocation } from '@/../bindings/mo-gallery-desktop/app'
import type { GeocodingResult } from '@/../bindings/mo-gallery-desktop/local_library/models'
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { LibraryMetaList } from '@/components/ui/library'
import { formatExifCoordinates } from '@/components/ui/library/format'
import { usePreferences } from '@/store/preferences'
import { formatLibraryError } from '@/features/library/local/api'

export function AssetLocation({ root, latitude, longitude }: { root: string; latitude?: number; longitude?: number }) {
  const language = usePreferences(state => state.language)
  const valid = formatExifCoordinates(latitude, longitude) !== null
  if (!valid) return null
  return <LocationQuery key={`${root}:${latitude}:${longitude}:${language}`} root={root} latitude={latitude!} longitude={longitude!} language={language} />
}

function LocationQuery({ root, latitude, longitude, language }: { root: string; latitude: number; longitude: number; language: 'zh' | 'en' }) {
  const [result, setResult] = useState<GeocodingResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  const zh = language === 'zh'

  useEffect(() => Events.On('library-location:changed', () => {
    setResult(null)
    setRevision(value => value + 1)
  }), [])

  useEffect(() => {
    let active = true
    setLoading(true)
    setFailed(false)
    ResolveLibraryLocation(root, latitude, longitude, language).then(value => {
      if (active) setResult(value)
    }).catch(error => {
      if (!active) return
      setFailed(true)
      toast.error(formatLibraryError(error))
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [root, latitude, longitude, language, revision])

  if (!loading && !failed && !result?.enabled) return null
  const location = result?.location
  const attribution = location?.datasource
  let attributionURL: string | undefined
  if (attribution?.url && URL.canParse(attribution.url)) {
    const url = new URL(attribution.url)
    if (url.protocol === 'https:' || url.protocol === 'http:') attributionURL = url.href
  }

  function openURL(url: string) {
    void Browser.OpenURL(url).catch(error => toast.error(formatLibraryError(error)))
  }

  return (
    <div aria-busy={loading}>
      <LibraryMetaList items={[{
        label: zh ? '附近地址' : 'Nearby address',
        // 数据来源说明收进键右侧的小图标里：它常驻在值下方会把这一行撑成两段，
        // 而真正要看的地址反而被挤小。
        labelAction: !loading && !failed && location ? (
          <HoverCard>
            <HoverCardTrigger asChild>
              <button
                type="button"
                aria-label={zh ? '地图数据来源' : 'Map data source'}
                className="flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground/60 transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <Info className="size-3" />
              </button>
            </HoverCardTrigger>
            <HoverCardContent className="flex flex-col gap-0.5 text-muted-foreground">
              <a href="https://www.geoapify.com/" className="hover:text-foreground hover:underline" onClick={event => { event.preventDefault(); openURL(event.currentTarget.href) }}>Powered by Geoapify</a>
              {attribution?.attribution && (attributionURL ? (
                <a href={attributionURL} className="hover:text-foreground hover:underline" onClick={event => { event.preventDefault(); openURL(event.currentTarget.href) }}>{attribution.attribution}</a>
              ) : (
                <span>{attribution.attribution}</span>
              ))}
            </HoverCardContent>
          </HoverCard>
        ) : undefined,
        value: loading ? (zh ? '查询中…' : 'Looking up…') : failed ? '—' : location ? location.formatted : (zh ? '未找到位置' : 'No location found'),
        action: loading ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" /> : failed ? (
          <Button variant="ghost" size="icon" className="size-5" aria-label={zh ? '重试位置查询' : 'Retry location lookup'}
            onClick={() => setRevision(value => value + 1)}><RefreshCw /></Button>
        ) : undefined,
      }]} />
    </div>
  )
}
