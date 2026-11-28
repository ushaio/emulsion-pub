/**
 * 人物分组详情：重命名、确认/隐藏、移出人脸、换封面、合并到别的分组、删除。
 *
 * 所有写操作都返回刷新后的分组 DTO，这里直接用它更新标题栏，再让外层重拉列表：
 * 一次点击不必等两趟往返才看到结果。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Eye,
  EyeOff,
  ImagePlus,
  Loader2,
  Merge,
  Trash2,
  UserMinus,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  assignPersonFace,
  deletePersonGroups,
  getPersonGroup,
  listPeopleGroups,
  mergePersonGroups,
  peopleErrorMessage,
  removePersonFace,
  renamePersonGroup,
  setPersonGroupCover,
  setPersonGroupState,
  type PersonFaceDTO,
  type PersonGroupDTO,
  type PersonGroupDetailDTO,
} from './api'
import type { PeopleCopy } from './copy'
import { peopleText } from './copy'

const FACE_PAGE_SIZE = 120

interface Props {
  personId: string
  copy: PeopleCopy
  onBack: () => void
  /** 分组变了（改名/合并/删除/移出）时通知外层重拉列表。 */
  onChanged: () => void
  onShowInGallery: (personId: string) => void
}

function groupLabel(group: PersonGroupDTO, unnamed: string): string {
  const name = group.name?.trim()
  return name && name.length > 0 ? name : unnamed
}

/** 人脸角标按钮：浮在照片上的小方块，深底白字（照片底色不可控，这里不走主题 token）。 */
const FACE_ICON_BUTTON = 'size-6 rounded-md bg-black/55 text-white hover:bg-black/70'

export function PersonDetail({ personId, copy, onBack, onChanged, onShowInGallery }: Props) {
  const [detail, setDetail] = useState<PersonGroupDetailDTO | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [nameDraft, setNameDraft] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [mergeTargets, setMergeTargets] = useState<PersonGroupDTO[]>([])
  const [mergeOpen, setMergeOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  /** 「移出到谁」的选择器值：选中即执行，执行完清空回占位文案。 */
  const [assignTarget, setAssignTarget] = useState('')

  const load = useCallback(
    async (faceOffset = 0) => {
      setLoading(true)
      try {
        const next = await getPersonGroup(personId, FACE_PAGE_SIZE, faceOffset)
        setDetail((current) => (faceOffset > 0 && current ? { ...next, faces: [...current.faces, ...next.faces] } : next))
        setNameDraft(next.name ?? '')
        setError('')
      } catch (err) {
        setError(peopleErrorMessage(err))
      } finally {
        setLoading(false)
      }
    },
    [personId],
  )

  useEffect(() => {
    setSelected(new Set())
    setMergeOpen(false)
    setDeleteOpen(false)
    void load(0)
  }, [load])

  const otherGroups = useMemo(
    () => mergeTargets.filter((group) => group.personId !== personId),
    [mergeTargets, personId],
  )

  const loadMergeTargets = useCallback(async () => {
    try {
      setMergeTargets(await listPeopleGroups({ state: '' }))
    } catch (err) {
      toast.error(peopleErrorMessage(err))
    }
  }, [])

  /** 写操作统一收口：跑一个后端调用，用返回的 DTO 刷新标题栏，再通知外层。 */
  const runAction = useCallback(
    async (action: () => Promise<PersonGroupDTO>) => {
      if (busy) return
      setBusy(true)
      try {
        const updated = await action()
        setDetail((current) => (current ? { ...current, ...updated } : current))
        setSelected(new Set())
        onChanged()
      } catch (err) {
        toast.error(peopleErrorMessage(err))
      } finally {
        setBusy(false)
      }
    },
    [busy, onChanged],
  )

  const toggleFace = (faceId: string) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(faceId)) next.delete(faceId)
      else next.add(faceId)
      return next
    })
  }

  const faces = detail?.faces ?? []
  const selectedFaces = faces.filter((face) => selected.has(face.faceId))
  const label = detail ? groupLabel(detail, copy.unnamed) : ''
  const hasMore = detail ? detail.faces.length < detail.faceTotal : false

  const removeSelected = async () => {
    const faceIds = [...selected]
    if (faceIds.length === 0) return
    setBusy(true)
    try {
      for (const faceId of faceIds) await removePersonFace(personId, faceId)
      setSelected(new Set())
      await load(0)
      onChanged()
    } catch (err) {
      toast.error(peopleErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const assignSelected = async (targetId: string) => {
    const faceIds = [...selected]
    if (faceIds.length === 0 || !targetId) return
    setBusy(true)
    try {
      for (const faceId of faceIds) await assignPersonFace(targetId, faceId)
      setSelected(new Set())
      await load(0)
      onChanged()
    } catch (err) {
      toast.error(peopleErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async () => {
    setBusy(true)
    try {
      await deletePersonGroups([personId])
      onChanged()
      onBack()
    } catch (err) {
      toast.error(peopleErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const coverFace = (face: PersonFaceDTO) => (
    <Button
      variant="secondary"
      size="icon-xs"
      disabled={busy}
      onClick={() => void runAction(() => setPersonGroupCover(personId, face.faceId))}
      title={copy.setCover}
      aria-label={copy.setCover}
      className={FACE_ICON_BUTTON}
    >
      <ImagePlus className="size-3" />
    </Button>
  )

  const removeFace = (face: PersonFaceDTO) => (
    <Button
      variant="secondary"
      size="icon-xs"
      disabled={busy}
      onClick={() => void runAction(() => removePersonFace(personId, face.faceId))}
      title={copy.removeFace}
      aria-label={copy.removeFace}
      className={FACE_ICON_BUTTON}
    >
      <UserMinus className="size-3" />
    </Button>
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <Button variant="outline" size="sm" onClick={onBack} className="text-[11px]">
          <ArrowLeft className="size-3" />
          {copy.back}
        </Button>
        {renaming ? (
          <span className="flex items-center gap-1.5">
            <Input
              autoFocus
              value={nameDraft}
              onChange={(event) => setNameDraft(event.target.value)}
              placeholder={copy.renamePlaceholder}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void runAction(() => renamePersonGroup(personId, nameDraft)).then(() => setRenaming(false))
                if (event.key === 'Escape') setRenaming(false)
              }}
              className="h-7 w-40 border-border bg-input px-2 text-xs"
            />
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void runAction(() => renamePersonGroup(personId, nameDraft)).then(() => setRenaming(false))}
              className="text-[11px] font-medium"
            >
              <Check className="size-3" />
              {copy.save}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setRenaming(false)
                setNameDraft(detail?.name ?? '')
              }}
              className="text-[11px]"
            >
              {copy.cancel}
            </Button>
          </span>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setRenaming(true)}
            className="min-w-0 gap-1.5 px-1.5 text-sm font-medium"
            title={copy.rename}
          >
            <span className="max-w-[220px] truncate">{label}</span>
          </Button>
        )}
        <span className="text-[11px] text-muted-foreground">
          {peopleText(copy.faceTotal, { count: detail?.faceTotal ?? 0 })}
          {detail && detail.excludedCount > 0 && ` · ${peopleText(copy.excludedCount, { count: detail.excludedCount })}`}
        </span>
        <span className="flex-1" />
        {detail?.state !== 'confirmed' && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void runAction(() => setPersonGroupState(personId, 'confirmed'))}
            className="text-[11px]"
          >
            <Check className="size-3" />
            {copy.confirmGroup}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void runAction(() => setPersonGroupState(personId, detail?.state === 'hidden' ? 'candidate' : 'hidden'))}
          className="text-[11px]"
        >
          {detail?.state === 'hidden' ? <Eye className="size-3" /> : <EyeOff className="size-3" />}
          {detail?.state === 'hidden' ? copy.restoreGroup : copy.hideGroup}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !detail}
          onClick={() => {
            setMergeOpen((open) => !open)
            void loadMergeTargets()
          }}
          className="text-[11px]"
        >
          <Merge className="size-3" />
          {copy.merge}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => setDeleteOpen((open) => !open)}
          className="text-[11px] text-destructive hover:bg-destructive/10 hover:text-destructive"
        >
          <Trash2 className="size-3" />
          {copy.deleteGroup}
        </Button>
        <Button size="sm" onClick={() => onShowInGallery(personId)} className="text-[11px] font-medium">
          <Users className="size-3" />
          {copy.showInGallery}
        </Button>
      </div>

      {mergeOpen && (
        <div className="shrink-0 border-b border-border px-4 py-2 text-[11px]">
          <p className="text-muted-foreground">{copy.mergeHint}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {otherGroups.length === 0 ? (
              <span className="text-muted-foreground">{copy.emptyTitle}</span>
            ) : (
              otherGroups.map((group) => (
                <Button
                  key={group.personId}
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    void runAction(() => mergePersonGroups(personId, group.personId)).then(() => {
                      setMergeOpen(false)
                      onBack()
                    })
                  }}
                >
                  {group.coverUrl ? (
                    <img src={group.coverUrl} alt="" className="size-5 rounded object-cover" draggable={false} />
                  ) : null}
                  <span className="max-w-[160px] truncate">{groupLabel(group, copy.unnamed)}</span>
                </Button>
              ))
            )}
          </div>
        </div>
      )}

      {deleteOpen && (
        <div className="shrink-0 border-b border-border px-4 py-2 text-[11px]">
          <p>{peopleText(copy.deleteConfirm, { name: label })}</p>
          <p className="mt-1 text-muted-foreground">{copy.deleteBody}</p>
          <div className="mt-2 flex items-center gap-2">
            <Button
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => void handleDelete()}
              className="px-2.5 font-medium"
            >
              {copy.deleteGroup}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDeleteOpen(false)}
              className="px-2.5"
            >
              {copy.cancel}
            </Button>
          </div>
        </div>
      )}

      {selected.size > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-[11px]">
          <span className="font-medium">{peopleText(copy.selectedCount, { count: selected.size })}</span>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void removeSelected()}
          >
            <UserMinus className="size-3" />
            {copy.removeFace}
          </Button>
          {otherGroups.length > 0 && (
            <span className="flex items-center gap-1.5">
              {copy.assignTo}
              {/* 选中即执行（原 select 的 onChange 语义），执行完把选择器清回占位文案。 */}
              <Select
                value={assignTarget || undefined}
                disabled={busy}
                onValueChange={(value) => {
                  setAssignTarget(value)
                  void assignSelected(value).finally(() => setAssignTarget(''))
                }}
              >
                <SelectTrigger size="sm" className="w-auto px-2 text-[11px]">
                  <SelectValue placeholder={copy.assignPlaceholder} />
                </SelectTrigger>
                <SelectContent>
                  {otherGroups.map((group) => (
                    <SelectItem key={group.personId} value={group.personId}>
                      {groupLabel(group, copy.unnamed)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => setSelected(new Set())}
          >
            {copy.clearSelection}
          </Button>
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1" contentClassName="p-4">
        {error ? (
          <p className="py-10 text-center text-xs text-destructive">{error}</p>
        ) : loading && faces.length === 0 ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </div>
        ) : faces.length === 0 ? (
          <p className="py-10 text-center text-xs text-muted-foreground">{copy.emptyTitle}</p>
        ) : (
          <>
            <p className="mb-2 text-[11px] text-muted-foreground">{copy.faceHint}</p>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
              {faces.map((face) => {
                const isSelected = selected.has(face.faceId)
                const isCover = detail?.coverFaceId === face.faceId
                return (
                  <div
                    key={face.faceId}
                    className="group relative aspect-square overflow-hidden rounded-lg border"
                    style={{
                      borderColor: isSelected ? 'var(--primary)' : 'var(--border)',
                      backgroundColor: 'var(--muted)',
                      boxShadow: isSelected ? '0 0 0 2px color-mix(in srgb, var(--primary) 45%, transparent)' : undefined,
                    }}
                  >
                    {face.url ? (
                      <img
                        src={face.url}
                        alt=""
                        draggable={false}
                        loading="lazy"
                        className="size-full cursor-pointer object-cover"
                        onClick={() => toggleFace(face.faceId)}
                      />
                    ) : (
                      <span className="size-full" onClick={() => toggleFace(face.faceId)} />
                    )}
                    <span className="pointer-events-none absolute top-1 left-1 flex gap-1">
                      {isCover && (
                        <span className="rounded bg-black/55 px-1 text-[9px] text-white">{copy.done}</span>
                      )}
                      {face.quality === 'low' && (
                        <span className="rounded bg-black/55 px-1 text-[9px] text-white">{copy.lowQuality}</span>
                      )}
                    </span>
                    <span className="absolute top-1 right-1 hidden gap-1 group-hover:flex">
                      {coverFace(face)}
                      {removeFace(face)}
                    </span>
                  </div>
                )
              })}
            </div>
            {hasMore && (
              <div className="mt-4 flex justify-center">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={loading}
                  onClick={() => void load(faces.length)}
                  className="px-3 text-[11px]"
                >
                  {loading && <Loader2 className="size-3 animate-spin" />}
                  {peopleText(copy.loadMore, { count: detail?.faceTotal ?? 0 })}
                </Button>
              </div>
            )}
          </>
        )}
      </ScrollArea>
    </div>
  )
}
