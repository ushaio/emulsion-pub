import { clearLibrarySelectionOnBackground, handleLibrarySelectionKey } from '@/components/ui/library/selection-events'
import { LibrarySelectionBar, LibraryCountBar, LibraryScrollArea, LibraryGridContent, useLibraryGridWidth, libraryCardShellClassName, libraryThumbnailClassName, libraryTileStyle, LibraryCardBadge, LibraryCardFocusRing, LIBRARY_TILE_GAP, useLibraryTileDerived, useLibraryTileRoot } from '@/components/ui/library'
import { usePreferences } from '@/store/preferences'
import { FaceSelectionToolbar } from './FaceSelectionToolbar'
import { selectLibraryItem, type LibrarySelectionIntent } from '@/lib/library/selection'
/**
 * 人物分组详情：重命名、确认/隐藏、移出人脸、换封面、合并到别的分组、删除。
 *
 * 所有写操作都返回刷新后的分组 DTO，这里直接用它更新标题栏，再让外层重拉列表：
 * 一次点击不必等两趟往返才看到结果。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Eye,
  EyeOff,
  ImagePlus,
  Loader2,
  Merge,
  PawPrint,
  Pencil,
  Trash2,
  UserMinus,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog'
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
import { recognitionApis, type RecognitionKind } from './recognition-api'

const FACE_PAGE_SIZE = 120

interface Props {
  personId: string
  kind: RecognitionKind
  copy: PeopleCopy
  onBack: () => void
  /** 分组变了（改名/合并/删除/移出）时通知外层重拉列表。 */
  onChanged: () => void
  onShowInGallery: (personId: string) => void
  onSelectSource: (assetId: string | null) => void
}

function groupLabel(group: PersonGroupDTO, unnamed: string): string {
  const name = group.name?.trim()
  return name && name.length > 0 ? name : unnamed
}

/** 人脸角标按钮：浮在照片上的小方块，深底白字（照片底色不可控，这里不走主题 token）。 */
const FACE_ICON_BUTTON = 'size-6 rounded-md bg-black/55 text-white hover:bg-black/70'

export function PersonDetail({ personId, kind, copy, onBack, onChanged, onShowInGallery, onSelectSource }: Props) {
  const api = recognitionApis[kind]
  const loadRequest = useRef(0)
  const [detail, setDetail] = useState<PersonGroupDetailDTO | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [nameDraft, setNameDraft] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [mergeTargets, setMergeTargets] = useState<PersonGroupDTO[]>([])
  const [mergeOpen, setMergeOpen] = useState(false)
  const [mergeTarget, setMergeTarget] = useState('')
  const [deleteOpen, setDeleteOpen] = useState(false)
  // 批量「移出 / 移到其他人物」都先确认：一次动的是多张脸，误点之后没有撤销。
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false)
  // 单张人脸的「移出此人」同样先确认：按钮是浮在照片角落的 24px 小方块，误点很常见。
  const [removeFaceTarget, setRemoveFaceTarget] = useState<PersonFaceDTO | null>(null)
  const [assignTarget, setAssignTarget] = useState('')
  const selectionAnchor = useRef<string | null>(null)
  // 瓦片形状跟随资源库「设置 › 资源库 › 个性化 › 瓦片形状」偏好，与资源浏览视图同一套外壳。
  const corners = usePreferences((state) => state.libraryTileCorners)
  // 网格与「全部资源」视图同一套布局：瓦片尺寸取 --mo-library-tile、列数按容器宽度
  // 与瓦片尺寸算（与 LocalAssetGrid 同公式），间距取 LIBRARY_TILE_GAP。
  const scrollRef = useRef<HTMLDivElement | null>(null)
  useLibraryTileRoot(scrollRef)
  const { gridRef, gridWidth } = useLibraryGridWidth()
  const tileColumns = useLibraryTileDerived(
    useCallback((tile: number) => Math.max(1, Math.floor(gridWidth / tile)), [gridWidth]),
  )
  const tileSide = gridWidth > 0
    ? Math.max(1, Math.round((gridWidth - Math.max(0, tileColumns - 1) * LIBRARY_TILE_GAP) / tileColumns))
    : 0

  const load = useCallback(
    async (faceOffset = 0) => {
      const request = ++loadRequest.current
      setLoading(true)
      try {
        const next = await getPersonGroup(personId, FACE_PAGE_SIZE, faceOffset)
        if (request !== loadRequest.current) return
        setDetail((current) => (faceOffset > 0 && current ? { ...next, faces: [...current.faces, ...next.faces] } : next))
        setNameDraft(next.name ?? '')
        setError('')
      } catch (err) {
        if (request === loadRequest.current) setError(peopleErrorMessage(err))
      } finally {
        if (request === loadRequest.current) setLoading(false)
      }
    },
    [personId],
  )

  useEffect(() => {
    setSelected(new Set())
    selectionAnchor.current = null
    setMergeOpen(false)
    setDeleteOpen(false)
    setRemoveConfirmOpen(false)
    setRemoveFaceTarget(null)
    setAssignTarget('')
    void load(0)
    return () => { loadRequest.current++ }
  }, [load])

  const otherGroups = useMemo(
    () => mergeTargets.filter((group) => group.personId !== personId && group.kind === detail?.kind),
    [mergeTargets, personId, detail?.kind],
  )

  const loadMergeTargets = useCallback(async () => {
    try {
      setMergeTargets(await api.groups({ state: '' }))
    } catch (err) {
      toast.error(peopleErrorMessage(err))
    }
  }, [api])

  useEffect(() => {
    if (selected.size > 0 && mergeTargets.length === 0) void loadMergeTargets()
  }, [selected.size, mergeTargets.length, loadMergeTargets])

  /** 写操作统一收口：跑一个后端调用，用返回的 DTO 刷新标题栏，再通知外层。 */
  const runAction = useCallback(
    async (action: () => Promise<PersonGroupDTO>) => {
      if (busy) return false
      setBusy(true)
      try {
        const updated = await action()
        setDetail((current) => (current ? { ...current, ...updated } : current))
        setSelected(new Set())
        onChanged()
        return true
      } catch (err) {
        toast.error(peopleErrorMessage(err))
        return false
      } finally {
        setBusy(false)
      }
    },
    [busy, onChanged],
  )

  const selectFace = (face: PersonFaceDTO, intent?: LibrarySelectionIntent) => {
    if (busy) return
    const next = selectLibraryItem(detail?.faces.map((item) => item.faceId) ?? [], [...selected], selectionAnchor.current, face.faceId, intent)
    setSelected(new Set(next.selectedIds))
    selectionAnchor.current = next.anchorId
    const focused = next.selectedIds.includes(face.faceId) ? face : detail?.faces.find((item) => item.faceId === next.selectedIds.at(-1))
    onSelectSource(focused?.assetId ?? null)
  }

  const clearSelection = () => {
    if (busy) return
    setSelected(new Set())
    selectionAnchor.current = null
    onSelectSource(null)
  }
  const selectAllFaces = () => {
    if (busy) return
    const faces = detail?.faces ?? []
    setSelected(new Set(faces.map((face) => face.faceId)))
    selectionAnchor.current = faces[0]?.faceId ?? null
    onSelectSource(faces.at(-1)?.assetId ?? null)
  }

  const faces = detail?.faces ?? []
  const label = detail ? groupLabel(detail, copy.unnamed) : ''
  const hasMore = detail ? detail.faces.length < detail.faceTotal : false

  const removeSelected = async (): Promise<boolean> => {
    const faceIds = [...selected]
    if (faceIds.length === 0) return false
    setBusy(true)
    try {
      for (const faceId of faceIds) await removePersonFace(personId, faceId)
      setSelected(new Set())
      await load(0)
      onChanged()
      return true
    } catch (err) {
      toast.error(peopleErrorMessage(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  const assignSelected = async (targetId: string): Promise<boolean> => {
    const faceIds = [...selected]
    if (faceIds.length === 0 || !targetId) return false
    setBusy(true)
    try {
      for (const faceId of faceIds) await assignPersonFace(targetId, faceId)
      setSelected(new Set())
      await load(0)
      onChanged()
      return true
    } catch (err) {
      toast.error(peopleErrorMessage(err))
      return false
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
      onClick={() => setRemoveFaceTarget(face)}
      title={copy.removeFace}
      aria-label={copy.removeFace}
      className={FACE_ICON_BUTTON}
    >
      <UserMinus className="size-3" />
    </Button>
  )

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-recognition-detail="">
      <AlertDialog open={mergeOpen} onOpenChange={(open) => { if (!busy) setMergeOpen(open) }}>
        <AlertDialogContent>
          <AlertDialogHeader icon={Merge}><AlertDialogTitle>{copy.mergeSelected}</AlertDialogTitle><AlertDialogDescription>{copy.mergeHint}</AlertDialogDescription></AlertDialogHeader>
          <Select value={mergeTarget} onValueChange={setMergeTarget} disabled={busy || otherGroups.length === 0}>
            <SelectTrigger aria-label={copy.mergePlaceholder} className="w-full"><SelectValue placeholder={otherGroups.length ? copy.mergePlaceholder : copy.mergeNoTarget} /></SelectTrigger>
            <SelectContent>{otherGroups.map((group) => <SelectItem key={group.personId} value={group.personId}><span className="flex items-center gap-2">{group.coverUrl && <img src={group.coverUrl} alt="" className="size-7 rounded object-cover" />}<span className="truncate">{groupLabel(group, copy.unnamed)}</span><span className="text-xs text-muted-foreground">{peopleText(copy.faceCount, { count: group.faceCount })}</span></span></SelectItem>)}</SelectContent>
          </Select>
          <AlertDialogFooter><AlertDialogCancel disabled={busy}>{copy.cancel}</AlertDialogCancel><AlertDialogAction disabled={busy || !otherGroups.some((group) => group.personId === mergeTarget)} onClick={(event) => { event.preventDefault(); void runAction(() => mergePersonGroups(personId, mergeTarget)).then((success) => { if (success) { setMergeOpen(false); onBack() } }) }}>{copy.mergeConfirm}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={deleteOpen} onOpenChange={(open) => { if (!busy) setDeleteOpen(open) }}>
        <AlertDialogContent>
          <AlertDialogHeader icon={Trash2} tone="destructive"><AlertDialogTitle>{peopleText(copy.deleteConfirm, { name: label })}</AlertDialogTitle><AlertDialogDescription>{copy.deleteBody}</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel disabled={busy}>{copy.cancel}</AlertDialogCancel><AlertDialogAction variant="destructive" disabled={busy} onClick={(event) => { event.preventDefault(); void handleDelete() }}>{copy.deleteGroup}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={removeConfirmOpen} onOpenChange={(open) => { if (!busy) setRemoveConfirmOpen(open) }}>
        <AlertDialogContent>
          <AlertDialogHeader tone="destructive">
            <AlertDialogTitle>{peopleText(copy.removeFacesConfirmTitle, { count: selected.size })}</AlertDialogTitle>
            <AlertDialogDescription>{copy.removeFacesConfirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{copy.cancel}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={busy} onClick={(event) => { event.preventDefault(); void removeSelected().then((success) => { if (success) setRemoveConfirmOpen(false) }) }}>{copy.removeFace}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={removeFaceTarget !== null} onOpenChange={(open) => { if (!busy && !open) setRemoveFaceTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader tone="destructive">
            <AlertDialogTitle>{peopleText(copy.removeFaceConfirmTitle, { name: label })}</AlertDialogTitle>
            <AlertDialogDescription>{copy.removeFaceConfirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{copy.cancel}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy || !removeFaceTarget}
              onClick={(event) => {
                event.preventDefault()
                const face = removeFaceTarget
                if (!face) return
                void runAction(() => removePersonFace(personId, face.faceId)).then((success) => {
                  if (!success) return
                  setRemoveFaceTarget(null)
                  void load(0)
                })
              }}
            >{copy.removeFace}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={assignTarget !== ''} onOpenChange={(open) => { if (!busy && !open) setAssignTarget('') }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{peopleText(copy.assignFacesConfirmTitle, { count: selected.size, name: otherGroups.find((group) => group.personId === assignTarget)?.name?.trim() || copy.unnamed })}</AlertDialogTitle>
            <AlertDialogDescription>{copy.assignFacesConfirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{copy.cancel}</AlertDialogCancel>
            <AlertDialogAction disabled={busy || !assignTarget} onClick={(event) => { event.preventDefault(); void assignSelected(assignTarget).then((success) => { if (success) setAssignTarget('') }) }}>{copy.moveConfirm}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 分组操作做成底部悬浮工具栏（与选中人脸时的 FaceSelectionToolbar 同一套定位与壳体）；
          批选了人脸时让位给后者，两组操作不同时堆在底边。 */}
      {selected.size === 0 && detail && (
        <div className="pointer-events-none absolute inset-x-3 bottom-4 z-30 flex justify-center" data-recognition-action-bar="">
          <LibrarySelectionBar className="max-w-full">
            <div className="flex min-w-0 flex-wrap items-center justify-center gap-0.5">
              {detail.state !== 'confirmed' && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void runAction(() => setPersonGroupState(personId, 'confirmed'))}
                  className="h-8 gap-1.5 text-xs"
                >
                  <Check className="size-3.5" />
                  {copy.confirmGroup}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void runAction(() => setPersonGroupState(personId, detail.state === 'hidden' ? 'candidate' : 'hidden'))}
                className="h-8 gap-1.5 text-xs"
              >
                {detail.state === 'hidden' ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                {detail.state === 'hidden' ? copy.restoreGroup : copy.hideGroup}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setMergeTarget('')
                  setMergeOpen(true)
                  void loadMergeTargets()
                }}
                className="h-8 gap-1.5 text-xs"
              >
                <Merge className="size-3.5" />
                {copy.merge}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setDeleteOpen((open) => !open)}
                className="h-8 gap-1.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 className="size-3.5" />
                {copy.deleteGroup}
              </Button>
              <div className="mx-0.5 h-4 w-px" style={{ backgroundColor: 'var(--border)' }} />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onShowInGallery(personId)}
                className="h-8 gap-1.5 text-xs font-medium"
              >
                <Users className="size-3.5" />
                {copy.showInGallery}
              </Button>
            </div>
          </LibrarySelectionBar>
        </div>
      )}

      {selected.size > 0 && (
        <FaceSelectionToolbar copy={copy} count={selected.size} busy={busy} targets={otherGroups}
          onRemove={() => setRemoveConfirmOpen(true)}
          onAssign={(target) => setAssignTarget(target)}
          onClear={clearSelection} />
      )}

      <LibraryScrollArea viewportRef={scrollRef} className="min-h-0 flex-1"
        onClick={(event) => clearLibrarySelectionOnBackground(event, clearSelection)}
        onKeyDown={(event) => handleLibrarySelectionKey(event, selectAllFaces, clearSelection)}>
        {/* 顶栏与「全部资源」视图的粘性计数栏一致（LibraryCountBar + px-1.5）：左侧图标 +
            面包屑式标题（返回 / 分组名，点名字进入重命名），右侧张数胶囊；滚动时贴在顶部。 */}
        <LibraryCountBar
          className="px-1.5"
          icon={kind === 'animals' ? PawPrint : Users}
          title={renaming ? (
            <span className="flex min-w-0 items-center gap-1">
              <Input
                autoFocus
                value={nameDraft}
                onChange={(event) => setNameDraft(event.target.value)}
                placeholder={copy.renamePlaceholder}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void runAction(() => renamePersonGroup(personId, nameDraft)).then((success) => { if (success) setRenaming(false) })
                  if (event.key === 'Escape') setRenaming(false)
                }}
                className="h-6 w-36 border-border bg-input px-1.5 text-[11px]"
              />
              <Button
                size="xs"
                disabled={busy}
                onClick={() => void runAction(() => renamePersonGroup(personId, nameDraft)).then((success) => { if (success) setRenaming(false) })}
                className="h-6 px-1.5 text-[11px] font-medium"
              >
                <Check className="size-3" />
                {copy.save}
              </Button>
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  setRenaming(false)
                  setNameDraft(detail?.name ?? '')
                }}
                className="h-6 px-1.5 text-[11px]"
              >
                {copy.cancel}
              </Button>
            </span>
          ) : (
            <nav aria-label={label} title={label} className="min-w-0">
              <ol className="flex min-w-0 items-center whitespace-nowrap">
                <li className="flex min-w-0 shrink-0 items-center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="none"
                    onClick={onBack}
                    title={copy.back}
                    className="h-6 shrink-0 gap-1 rounded-sm px-0.5 text-left text-[length:inherit] text-inherit underline-offset-2 hover:underline focus-visible:underline focus-visible:ring-1 focus-visible:ring-inset"
                  >
                    <ArrowLeft aria-hidden="true" className="size-3 shrink-0" />
                    <span>{copy.back}</span>
                  </Button>
                </li>
                <li className="flex min-w-0 items-center">
                  <ChevronRight aria-hidden="true" className="size-2.5 shrink-0 opacity-45" />
                  <button
                    type="button"
                    onClick={() => setRenaming(true)}
                    title={copy.rename}
                    className="group inline-flex h-6 min-w-0 items-center gap-1 rounded-sm px-0.5 text-left text-[length:inherit] text-inherit underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
                  >
                    <span className="max-w-[220px] truncate font-medium text-foreground">{label}</span>
                    <Pencil className="size-2.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
                  </button>
                </li>
              </ol>
            </nav>
          )}
          count={(
            <>
              {peopleText(copy.faceTotal, { count: detail?.faceTotal ?? 0 })}
              {detail && detail.excludedCount > 0 && ` · ${peopleText(copy.excludedCount, { count: detail.excludedCount })}`}
            </>
          )}
        />
        {/* 内容区与「全部资源」视图同壳：LibraryGridContent 给同一份左右内边距
            （左 6px、右给滚动条留 12px），底部多留出悬浮工具栏的高度。 */}
        <LibraryGridContent ref={gridRef} className="pb-24">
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
          <div
            className="grid"
            style={{ gridTemplateColumns: `repeat(${tileColumns}, minmax(0, 1fr))`, gap: LIBRARY_TILE_GAP, paddingBottom: LIBRARY_TILE_GAP }}
          >
              {faces.map((face, index) => {
                const isSelected = selected.has(face.faceId)
                const isCover = detail?.coverFaceId === face.faceId
                return (
                  <div
                    key={face.faceId}
                    data-recognition-face-card=""
                    className={libraryCardShellClassName('w-full', corners)}
                    style={{
                      ...libraryTileStyle(),
                      ...(tileSide > 0 ? { height: tileSide } : { aspectRatio: '1 / 1' }),
                    }}
                  >
                    <Button type="button" variant="ghost" disabled={busy}
                      aria-label={peopleText(copy.sourceImageLabel, { index: index + 1 })}
                      aria-pressed={isSelected} data-recognition-face={face.faceId}
                      className="size-full rounded-[inherit] p-0 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                      onClick={(event) => selectFace(face, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })}
                      onKeyDown={(event) => {
                        if (event.key !== ' ' && event.key !== 'Enter') return
                        event.preventDefault()
                        selectFace(face, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })
                      }}>
                      {face.url && <img src={face.url} alt="" draggable={false} loading="lazy" className={libraryThumbnailClassName('crop')} />}
                    </Button>
                    <span className="pointer-events-none absolute top-2 left-2 z-20 flex items-center gap-1">
                      {isCover && (
                        <LibraryCardBadge>{copy.done}</LibraryCardBadge>
                      )}
                      {face.quality === 'low' && (
                        <LibraryCardBadge>{copy.lowQuality}</LibraryCardBadge>
                      )}
                    </span>
                    <span className="absolute top-1 right-1 z-20 flex gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
                      {coverFace(face)}
                      {removeFace(face)}
                    </span>
                    <LibraryCardFocusRing active={isSelected} />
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
                  className="px-3 text-xs"
                >
                  {loading && <Loader2 className="size-3 animate-spin" />}
                  {peopleText(copy.loadMore, { count: detail?.faceTotal ?? 0 })}
                </Button>
              </div>
            )}
          </>
        )}
        </LibraryGridContent>
      </LibraryScrollArea>
    </div>
  )
}
