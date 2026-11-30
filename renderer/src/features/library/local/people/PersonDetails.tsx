/**
 * 人物信息栏：一级列表里选中一个人物后，右栏显示这个分组的信息。
 *
 * 与 LocalAssetDetails 共用同一个壳（LibraryDetailsPanel / LibraryDetailsHeader /
 * LibraryDetailsSection / LibraryDetailsFooter），所以「点一个东西、右栏出信息」这套
 * 手感在资源与人脸两块里是同一个。
 *
 * 这里只放一级能安全做的动作：改名、确认 / 隐藏、打开分组、在画廊里看这个人的照片、
 * 删除分组。「移出某张脸」「设为封面」需要「某一张脸」的上下文，留在双击进入的
 * 二级详情页里，不在这一栏重复一套。
 *
 * 人脸缩略图地址一律用后端给的 CoverURL：前端不自己拼缓存键，键算错只会得到 404，
 * 而缩略图缓存是 immutable 的，那个错误会被固化一年。
 */
import { useCallback, useEffect, useState } from 'react'
import { Check, Eye, EyeOff, Loader2, Pencil, Trash2, Users, Images, PawPrint } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  LibraryDetailsAction,
  LibraryDetailsFooter,
  LibraryDetailsHeader,
  LibraryDetailsPanel,
  LibraryDetailsPreview,
  LibraryDetailsSection,
  LibraryMetaList,
  LibraryQuickMark,
} from '@/components/ui/library/index'
import {
  deletePersonGroups,
  getPersonGroup,
  peopleErrorMessage,
  renamePersonGroup,
  setPersonGroupState,
  type PersonGroupDTO,
  type PersonGroupDetailDTO,
} from './api'
import { peopleText, type PeopleCopy } from './copy'
import { formatPersonTimestamp } from '@/features/library/local/workbench/details/format'
import { useLanguage } from '@/contexts/LanguageContext'
import { recognitionCopy } from './recognition-copy'

interface Props {
  personId: string
  copy: PeopleCopy
  /** 分组数据变了（改名 / 确认 / 隐藏）：通知外层重拉一级列表。 */
  onChanged: () => void
  /** 分组已经不存在了（被删除）：外层清掉聚焦并刷新。 */
  onGone: () => void
  /** 打开这个分组（与一级列表双击同一个去处）。 */
  onOpenGroup: (personId: string) => void
  onShowInGallery: (personId: string) => void
  /** 外层改了别处数据后自增（与一级列表共用同一个重载键），用来刷新这里的计数。 */
  reloadKey?: number
}

function groupLabel(group: PersonGroupDTO, unnamed: string): string {
  const name = group.name?.trim()
  return name && name.length > 0 ? name : unnamed
}

/** 分组状态文案：确认状态那几个标签与一级筛选栏共用同一批词。 */
function stateLabel(copy: PeopleCopy, state: string): string {
  if (state === 'confirmed') return copy.filterConfirmed
  if (state === 'candidate') return copy.filterCandidate
  if (state === 'hidden') return copy.filterHidden
  return state
}

export function PersonDetails({ personId, copy: baseCopy, onChanged, onGone, onOpenGroup, onShowInGallery, reloadKey = 0 }: Props) {
  const { lang } = useLanguage()
  const [detail, setDetail] = useState<PersonGroupDetailDTO | null>(null)
  const animal = detail?.kind === 'cat' || detail?.kind === 'dog'
  const copy = animal ? recognitionCopy(lang, 'animals') : baseCopy
  const GroupIcon = animal ? PawPrint : Users
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [nameDraft, setNameDraft] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(true)

  // 只要一张脸：这一栏要的是计数（faceTotal），人脸网格在二级详情里。
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void (async () => {
      try {
        const next = await getPersonGroup(personId, 1, 0)
        if (cancelled) return
        setDetail(next)
        setNameDraft(next.name ?? '')
        setError('')
      } catch (err) {
        if (!cancelled) setError(peopleErrorMessage(err))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [personId, reloadKey])

  // 换人物时把编辑态收回：改名输入框与删除确认不该跨人物留着。
  useEffect(() => {
    setRenaming(false)
    setDeleteOpen(false)
  }, [personId])

  /** 写操作统一收口：跑一个后端调用，用返回的 DTO 刷新本栏，再通知外层重拉列表。 */
  const runAction = useCallback(
    async (action: () => Promise<PersonGroupDTO>) => {
      if (busy) return
      setBusy(true)
      try {
        const updated = await action()
        setDetail((current) => (current ? { ...current, ...updated } : current))
        onChanged()
      } catch (err) {
        toast.error(peopleErrorMessage(err))
      } finally {
        setBusy(false)
      }
    },
    [busy, onChanged],
  )

  const handleDelete = async () => {
    setBusy(true)
    try {
      await deletePersonGroups([personId])
      setDeleteOpen(false)
      onGone()
    } catch (err) {
      toast.error(peopleErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const label = detail ? groupLabel(detail, copy.unnamed) : copy.unnamed

  /* ── 顶部合并卡片：封面（点开就是二级详情）+ 可改的名字 + 确认/隐藏快捷标记 ── */
  const previewSegment = (
    <LibraryDetailsPreview
      onOpen={() => onOpenGroup(personId)}
      disabled={!detail}
      title={copy.openGroup}
      openLabel={copy.openGroup}
    >
      {detail?.coverUrl ? (
        <img src={detail.coverUrl} alt="" draggable={false} className="size-full object-cover" />
      ) : (
        <span className="flex size-full items-center justify-center" style={{ backgroundColor: 'var(--muted)' }}>
          <GroupIcon size={26} strokeWidth={1.3} style={{ color: 'var(--muted-foreground)' }} />
        </span>
      )}
    </LibraryDetailsPreview>
  )

  const titleSegment = (
    <div>
      {renaming ? (
        <span className="flex items-center gap-1.5">
          <Input
            autoFocus
            value={nameDraft}
            onChange={(event) => setNameDraft(event.target.value)}
            placeholder={copy.renamePlaceholder}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void runAction(() => renamePersonGroup(personId, nameDraft)).then(() => setRenaming(false))
              if (event.key === 'Escape') {
                setNameDraft(detail?.name ?? '')
                setRenaming(false)
              }
            }}
            className="h-8 min-w-0 flex-1 border-primary bg-input px-2 text-sm focus-visible:border-primary"
          />
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void runAction(() => renamePersonGroup(personId, nameDraft)).then(() => setRenaming(false))}
            className="h-8 shrink-0 px-2.5 text-[11px] font-medium"
          >
            <Check className="size-3" />
            {copy.save}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setNameDraft(detail?.name ?? '')
              setRenaming(false)
            }}
            className="h-8 shrink-0 px-2.5 text-[11px]"
          >
            {copy.cancel}
          </Button>
        </span>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          disabled={!detail}
          onClick={() => setRenaming(true)}
          title={copy.rename}
          className="group h-auto w-full items-start justify-start gap-1.5 px-0 py-0 text-left font-normal hover:bg-transparent"
        >
          <h2 className="min-w-0 flex-1 text-sm leading-snug font-semibold break-words">{label}</h2>
          <Pencil
            className="mt-1 size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
          />
        </Button>
      )}
    </div>
  )

  const marksSegment = detail && (
    <div className="flex items-center gap-1">
      <LibraryQuickMark
        icon={Check}
        active={detail.state === 'confirmed'}
        title={detail.state === 'confirmed' ? copy.filterConfirmed : copy.confirmGroup}
        onClick={() => {
          if (detail.state !== 'confirmed') void runAction(() => setPersonGroupState(personId, 'confirmed'))
        }}
      />
      <LibraryQuickMark
        icon={detail.state === 'hidden' ? Eye : EyeOff}
        active={detail.state === 'hidden'}
        filled={false}
        danger
        title={detail.state === 'hidden' ? copy.restoreGroup : copy.hideGroup}
        onClick={() => void runAction(() => setPersonGroupState(personId, detail.state === 'hidden' ? 'candidate' : 'hidden'))}
      />
      <span className="flex-1" />
      <span className="truncate text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
        {peopleText(copy.faceCount, { count: detail.faceCount })}
      </span>
    </div>
  )

  const metaRows = detail
    ? [
        { key: 'photos', label: copy.detailPhotos, value: String(detail.faceCount) },
        { key: 'faces', label: copy.detailFaces, value: String(detail.faceTotal) },
        { key: 'state', label: copy.detailState, value: stateLabel(copy, detail.state) },
        { key: 'created', label: copy.detailCreated, value: formatPersonTimestamp(detail.createdAt) },
        { key: 'updated', label: copy.detailUpdated, value: formatPersonTimestamp(detail.updatedAt) },
      ]
    : []

  return (
    <LibraryDetailsPanel data-local-library-guide="details">
      {!detail ? (
        <div
          className="flex min-h-0 flex-1 items-center justify-center px-6 py-16 text-center text-[11px]"
          style={{ color: error ? 'var(--destructive)' : 'var(--muted-foreground)' }}
        >
          {error ? error : <Loader2 size={16} className="animate-spin" />}
        </div>
      ) : (
        <>
          <LibraryDetailsHeader preview={previewSegment} title={titleSegment} marks={marksSegment} />

          <LibraryDetailsSection
            label={copy.detailSection}
            icon={GroupIcon}
            open={infoOpen}
            onToggle={() => setInfoOpen((value) => !value)}
          >
            <LibraryMetaList items={metaRows} />
            {error && (
              <p className="mt-2 text-[10px] leading-relaxed" style={{ color: 'var(--destructive)' }}>
                {error}
              </p>
            )}
            {loading && !error && (
              <p className="mt-2 flex items-center gap-1.5 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                <Loader2 size={10} className="animate-spin" />
                {copy.working}
              </p>
            )}
          </LibraryDetailsSection>

          {deleteOpen && (
            <div
              className="mx-4 mb-3 rounded-lg border px-3 py-2.5 text-[10px] leading-relaxed"
              style={{
                borderColor: 'color-mix(in srgb, var(--destructive) 35%, transparent)',
                backgroundColor: 'color-mix(in srgb, var(--destructive) 7%, transparent)',
              }}
            >
              <p style={{ color: 'var(--foreground)' }}>{peopleText(copy.deleteConfirm, { name: label })}</p>
              <p className="mt-1" style={{ color: 'var(--muted-foreground)' }}>{copy.deleteBody}</p>
              <div className="mt-2 flex items-center gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleDelete()}
                  className="h-7 px-2.5 font-medium"
                >
                  {copy.deleteGroup}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setDeleteOpen(false)}
                  className="h-7 px-2.5"
                >
                  {copy.cancel}
                </Button>
              </div>
            </div>
          )}

          <LibraryDetailsFooter>
            <div className="flex w-full flex-col gap-2">
              <LibraryDetailsAction
                primary
                icon={Images}
                label={copy.openPhotos}
                onClick={() => onOpenGroup(personId)}
                disabled={busy}
              />
              <div className="flex items-center gap-1.5">
                <div className="min-w-0 flex-1">
                  <LibraryDetailsAction
                    compact
                    icon={GroupIcon}
                    label={copy.showInGallery}
                    onClick={() => onShowInGallery(personId)}
                  />
                </div>
                <Button
                  variant="outline"
                  size="icon-lg"
                  disabled={busy}
                  onClick={() => setDeleteOpen((open) => !open)}
                  title={copy.deleteGroup}
                  aria-label={copy.deleteGroup}
                  aria-expanded={deleteOpen}
                  className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive disabled:cursor-not-allowed"
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </div>
          </LibraryDetailsFooter>
        </>
      )}
    </LibraryDetailsPanel>
  )
}
