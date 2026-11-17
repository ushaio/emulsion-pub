/**
 * 详情面板里的「人物」区块：这张照片里出现的每个人一行小卡，点一下按该人物筛选画廊。
 *
 * 没有人物数据时整块不渲染——大多数人不需要看到空区块，而人脸分析是可选功能。
 */
import { useEffect, useState } from 'react'
import { Users } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useLanguage } from '@/contexts/LanguageContext'
import { LibraryDetailsSection } from '@/components/ui/library/LibraryDetailsPanel'
import { useLocalLibraryStore } from '@/features/library/local/store'
import { listAssetPeople, type AssetPersonDTO } from './api'
import { peopleCopy } from './copy'

interface Props {
  assetId: string
  /** 变化即重新拉取人物；信息栏重新分析人脸后递增它，让区块跟着更新。 */
  reloadToken?: number
}

export function AssetPeopleSection({ assetId, reloadToken = 0 }: Props) {
  const { lang } = useLanguage()
  const copy = peopleCopy[lang]
  const filters = useLocalLibraryStore((state) => state.filters)
  const setFilters = useLocalLibraryStore((state) => state.setFilters)
  const [people, setPeople] = useState<AssetPersonDTO[] | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    setPeople(null)
    void (async () => {
      try {
        const next = await listAssetPeople(assetId)
        if (!cancelled) setPeople(next)
      } catch {
        // 人脸功能没启用 / 分析没跑过：安静地不显示区块。
        if (!cancelled) setPeople([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [assetId, reloadToken])

  if (!people || people.length === 0) return null

  return (
    <LibraryDetailsSection
      label={copy.navLabel}
      icon={Users}
      open={open}
      onToggle={() => setOpen((value) => !value)}
      count={people.length}
    >
      <div className="flex flex-wrap gap-2">
        {people.map((person) => {
          const name = person.name?.trim() || copy.unnamed
          return (
            <Button
              key={person.faceId}
              variant="outline"
              size="sm"
              onClick={() => setFilters({ ...filters, personId: person.personId })}
              title={name}
              className="h-auto gap-2 px-2 py-1 text-[11px] font-normal"
            >
              {person.url ? (
                <img
                  src={person.url}
                  alt=""
                  draggable={false}
                  loading="lazy"
                  className="size-6 shrink-0 rounded object-cover"
                />
              ) : (
                <span className="flex size-6 shrink-0 items-center justify-center rounded bg-muted">
                  <Users className="size-3 text-muted-foreground" />
                </span>
              )}
              <span className="max-w-[140px] truncate">{name}</span>
              {person.membership === 'manual' && (
                <Badge variant="secondary" className="h-4 rounded px-1 text-[9px] font-normal">
                  {copy.manualTag}
                </Badge>
              )}
            </Button>
          )
        })}
      </div>
    </LibraryDetailsSection>
  )
}
