/**
 * 「文章创作 → 看板」页签：把写作当成一条流水线来规划。
 *
 * 为什么是看板而不是又一个列表：左栏的本地列表回答「我有什么」，看板回答「我打算写什么、
 * 到哪一步了」。卡片只是**规划记录**（标题 / 备注 / 截止日 / 可选关联的一篇本地文章），
 * 正文仍归编辑器与 client-db —— 这里一个字都不写文章。
 *
 * 拖拽按基线走 dnd-kit：卡片排序用 `SortableContext`，跨列用列自身的 droppable；
 * 状态只在 `onDragEnd` 提交一次（`moveCard`），拖拽过程只动本地 activeId 与拖拽浮层。
 */
'use client'

import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  CalendarClock,
  Kanban,
  Link2,
  Link2Off,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  SquareArrowOutUpRight,
  Trash2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Progress } from '@/components/ui/progress'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { cardsInColumn, useWritingBoard, type BoardCard, type BoardColumn } from '@/store/writing-board'
import './BoardTab.css'

/** 可关联的本地文章：由页面把叙事编辑草稿与博客草稿统一成同一形状。 */
export interface BoardDraftOption {
  key: string
  title: string
}

interface BoardTabProps {
  t: (key: string) => string
  /** 本地文章清单，供卡片「关联本地文章」挑选。 */
  drafts: BoardDraftOption[]
  /** 打开某篇本地文章（切到本地页签并进编辑器）。 */
  onOpenDraft: (key: string) => void
}

const NO_DRAFT = '__none__'

/** 本地日期串（YYYY-MM-DD）：截止日按用户本地日历比，不用 UTC。 */
function todayKey(): string {
  const now = new Date()
  const month = `${now.getMonth() + 1}`.padStart(2, '0')
  const day = `${now.getDate()}`.padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

type DueTone = 'overdue' | 'today' | 'soon'

/** 截止日的紧迫档位：逾期 / 今天 / 三天内（其余返回 null，只显示日期本身）。 */
function dueTone(dueDate: string, today: string): DueTone | null {
  if (!dueDate) return null
  if (dueDate < today) return 'overdue'
  if (dueDate === today) return 'today'
  const diff = (Date.parse(dueDate) - Date.parse(today)) / 86_400_000
  return diff <= 3 ? 'soon' : null
}

function DueBadge({ dueDate, t }: { dueDate: string; t: (key: string) => string }) {
  const tone = dueTone(dueDate, todayKey())
  if (!tone) {
    return (
      <span className="inline-flex items-center gap-1 text-caption text-muted-foreground">
        <CalendarClock size={11} aria-hidden />
        {dueDate}
      </span>
    )
  }
  const label = tone === 'overdue' ? t('admin.board_overdue') : tone === 'today' ? t('admin.board_due_today') : t('admin.board_due_soon')
  // 红色只留给逾期：今天 / 临近截止都是中性色，不抢逾期卡片的提示。
  return (
    <Badge
      variant={tone === 'overdue' ? 'destructive' : 'secondary'}
      className={cn(
        'h-4 gap-1 px-1.5 text-caption font-normal',
        tone === 'overdue' ? '' : tone === 'today' ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      <CalendarClock size={10} aria-hidden />
      {label} · {dueDate}
    </Badge>
  )
}

/** 卡片本体（拖拽浮层与真实卡片共用同一套排版，因此单独成件）。 */
function CardBody({
  card,
  t,
  linkedTitle,
  linkMissing,
  dragging,
}: {
  card: BoardCard
  t: (key: string) => string
  linkedTitle?: string
  linkMissing: boolean
  dragging?: boolean
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', dragging && 'opacity-95')}>
      <p className="line-clamp-2 text-ui-sm font-medium leading-snug">{card.title}</p>
      {(card.dueDate || card.draftKey) && (
        <div className="flex min-w-0 items-center gap-1.5">
          {card.dueDate ? <DueBadge dueDate={card.dueDate} t={t} /> : null}
          {card.draftKey ? (
            <span
              className={cn('inline-flex shrink-0 items-center', linkMissing ? 'text-muted-foreground/60' : 'text-muted-foreground')}
              title={linkMissing ? t('admin.board_card_link_missing') : linkedTitle}
            >
              {linkMissing ? <Link2Off size={11} aria-hidden /> : <Link2 size={11} aria-hidden />}
            </span>
          ) : null}
        </div>
      )}
    </div>
  )
}

function SortableCard({
  card,
  t,
  linkedTitle,
  linkMissing,
  onEdit,
  onOpenDraft,
}: {
  card: BoardCard
  t: (key: string) => string
  linkedTitle?: string
  linkMissing: boolean
  onEdit: () => void
  onOpenDraft?: () => void
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: card.id,
    data: { type: 'card', columnId: card.columnId },
  })
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    // 被拖的那张只留占位：浮层跟手，本体不缩放（会和内容排版打架）。
    opacity: isDragging ? 0.4 : undefined,
  }
  // 抓起卡片后浏览器仍可能补一次 click；按指针位移把这次 click 认成拖拽而不是「编辑」。
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null)

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="group/card select-none rounded-md border border-border/60 bg-card px-2.5 py-2 transition-colors hover:border-border"
    >
      <div className="flex items-start gap-1">
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          onPointerDownCapture={(event) => {
            pointerStartRef.current = { x: event.clientX, y: event.clientY }
          }}
          onClick={(event) => {
            const start = pointerStartRef.current
            pointerStartRef.current = null
            if (event.detail > 0 && start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return
            onEdit()
          }}
          className="min-w-0 flex-1 cursor-grab rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 active:cursor-grabbing"
        >
          <CardBody card={card} t={t} linkedTitle={linkedTitle} linkMissing={linkMissing} />
        </button>
        <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover/card:opacity-100 focus-within:opacity-100">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-xs" aria-label={`${card.title} · ${t('common.edit')}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem onSelect={onEdit}>
                <Pencil />
                {t('common.edit')}
              </DropdownMenuItem>
              {onOpenDraft ? (
                <DropdownMenuItem onSelect={onOpenDraft}>
                  <SquareArrowOutUpRight />
                  {t('admin.board_card_open_draft')}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  )
}

function ColumnShell({
  column,
  count,
  dropped,
  children,
  onAddCard,
  onRename,
  onToggleDone,
  onDelete,
  t,
}: {
  column: BoardColumn
  count: number
  dropped: boolean
  children: ReactNode
  onAddCard: () => void
  onRename: () => void
  onToggleDone: () => void
  onDelete: () => void
  t: (key: string) => string
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: column.id,
    data: { type: 'column', columnId: column.id },
  })

  return (
    <div className={cn(
      'flex h-full w-[268px] shrink-0 flex-col rounded-lg border border-border/50 bg-muted/20',
      dropped && 'board-column--dropped',
    )}>
      <div className="flex items-center gap-1 px-2.5 py-2">
        <button
          type="button"
          onDoubleClick={onRename}
          className="min-w-0 flex-1 truncate text-left text-label font-medium text-foreground/80"
          title={column.title}
        >
          {column.title}
        </button>
        <span className="shrink-0 font-mono text-caption tabular-nums text-muted-foreground">{count}</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-xs" aria-label={`${column.title} · ${t('admin.board_column_rename')}`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem onSelect={onRename}>
              <Pencil />
              {t('admin.board_column_rename')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onToggleDone}>
              <Kanban />
              {column.done ? t('admin.board_column_done_remove') : t('admin.board_column_done')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onDelete}>
              <Trash2 />
              {t('admin.board_column_delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <ScrollArea
        viewportRef={setNodeRef}
        className={cn(
          'min-h-24 flex-1 transition-colors',
          isOver && 'bg-muted/35',
        )}
       contentClassName="space-y-1.5 px-2 pb-2">
        {children}
      </ScrollArea>

      <div className="px-2 pb-2">
        <Button variant="ghost" size="sm" className="w-full justify-start text-muted-foreground" onClick={onAddCard}>
          <Plus />
          {t('admin.board_card_add')}
        </Button>
      </div>
    </div>
  )
}

export function BoardTab({ t, drafts, onOpenDraft }: BoardTabProps) {
  const columns = useWritingBoard((state) => state.columns)
  const cards = useWritingBoard((state) => state.cards)
  const addColumn = useWritingBoard((state) => state.addColumn)
  const renameColumn = useWritingBoard((state) => state.renameColumn)
  const deleteColumn = useWritingBoard((state) => state.deleteColumn)
  const setColumnDone = useWritingBoard((state) => state.setColumnDone)
  const addCard = useWritingBoard((state) => state.addCard)
  const updateCard = useWritingBoard((state) => state.updateCard)
  const deleteCard = useWritingBoard((state) => state.deleteCard)
  const moveCard = useWritingBoard((state) => state.moveCard)
  const resetBoard = useWritingBoard((state) => state.resetBoard)

  const [activeId, setActiveId] = useState<string | null>(null)
  const [overColumnId, setOverColumnId] = useState<string | null>(null)
  const [droppedColumnId, setDroppedColumnId] = useState<string | null>(null)
  const [cardDialogId, setCardDialogId] = useState<string | null>(null)
  const [cardForm, setCardForm] = useState({ title: '', notes: '', dueDate: '', draftKey: '' })
  const [deletingCardId, setDeletingCardId] = useState<string | null>(null)
  const [renamingColumn, setRenamingColumn] = useState<BoardColumn | null>(null)
  const [columnName, setColumnName] = useState('')
  const [deletingColumn, setDeletingColumn] = useState<BoardColumn | null>(null)
  const [resetOpen, setResetOpen] = useState(false)
  const [newColumnOpen, setNewColumnOpen] = useState(false)
  const dropPulseTimer = useRef<number | null>(null)

  useEffect(() => () => {
    if (dropPulseTimer.current) window.clearTimeout(dropPulseTimer.current)
  }, [])

  function pulseColumn(columnId: string) {
    if (dropPulseTimer.current) window.clearTimeout(dropPulseTimer.current)
    setDroppedColumnId(columnId)
    dropPulseTimer.current = window.setTimeout(() => {
      setDroppedColumnId(null)
      dropPulseTimer.current = null
    }, 480)
  }

  const draftsByKey = useMemo(() => new Map(drafts.map((draft) => [draft.key, draft])), [drafts])

  const progress = useMemo(() => {
    const doneColumnIds = new Set(columns.filter((column) => column.done).map((column) => column.id))
    const done = cards.filter((card) => doneColumnIds.has(card.columnId)).length
    return { done, total: cards.length, percent: cards.length ? Math.round((done / cards.length) * 100) : 0 }
  }, [cards, columns])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const activeCard = activeId ? cards.find((card) => card.id === activeId) ?? null : null
  const dialogCard = cardDialogId ? cards.find((card) => card.id === cardDialogId) ?? null : null
  const dialogDraft = dialogCard?.draftKey ? draftsByKey.get(dialogCard.draftKey) : undefined

  function openCardDialog(card: BoardCard) {
    setCardForm({ title: card.title, notes: card.notes, dueDate: card.dueDate, draftKey: card.draftKey })
    setCardDialogId(card.id)
  }

  function handleCreateCard(columnId: string) {
    // 先落一张占位卡片（列表立刻多一行，不是等到弹窗保存才出现），弹窗里的标题留空，
    // 让占位文案「要写什么？」起作用；用户取消时卡片就停在「未命名卡片」上。
    const id = addCard(columnId, t('admin.board_card_untitled'))
    setCardForm({ title: '', notes: '', dueDate: '', draftKey: '' })
    setCardDialogId(id)
  }

  function handleSaveCard() {
    if (!cardDialogId) return
    updateCard(cardDialogId, {
      title: cardForm.title,
      notes: cardForm.notes,
      dueDate: cardForm.dueDate,
      draftKey: cardForm.draftKey,
    })
    setCardDialogId(null)
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null)
    setOverColumnId(null)
    const { active, over } = event
    if (!over || over.id === active.id) return
    const dragged = cards.find((card) => card.id === active.id)
    if (!dragged) return

    const overData = over.data.current as { type?: string; columnId?: string } | undefined
    const sourceList = cardsInColumn(cards, dragged.columnId)
    const fromIndex = sourceList.findIndex((card) => card.id === dragged.id)

    let targetColumnId: string
    let targetIndex: number

    if (overData?.type === 'card') {
      const overCard = cards.find((card) => card.id === over.id)
      if (!overCard) return
      targetColumnId = overCard.columnId
      // 下标取**拖动前**那一列里的位置，与 `arrayMove` 同口径（`moveCard` 同列时就是
      // arrayMove 的摘-插），所以这里不能先把被拖卡片过滤掉，否则同列向下拖会少落一位。
      const overList = cardsInColumn(cards, targetColumnId)
      targetIndex = overList.findIndex((card) => card.id === overCard.id)
    } else {
      targetColumnId = overData?.columnId ?? ''
      if (!targetColumnId) return
      // 落在列的空白处 = 放到末尾。
      targetIndex = cardsInColumn(cards, targetColumnId).filter((card) => card.id !== dragged.id).length
    }

    // 位置没变就不提交：免得每次「拿起又放回」都写一次 store 并刷新 updatedAt。
    if (targetColumnId === dragged.columnId && fromIndex === targetIndex) return
    moveCard(dragged.id, targetColumnId, targetIndex)
    pulseColumn(targetColumnId)
  }

  function handleDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id))
    setOverColumnId(null)
  }

  function handleDragOver(event: DragOverEvent) {
    const overData = event.over?.data.current as { columnId?: string } | undefined
    setOverColumnId(overData?.columnId ?? null)
  }

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col gap-3 overflow-hidden px-1">
      {/* 工具栏：进度 + 新建入口。看板本身是规划视图，不放编辑相关按钮。 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-40 flex-1 items-center gap-2">
          <span className="shrink-0 text-xs text-muted-foreground">{t('admin.board_progress')}</span>
          <Progress value={progress.percent} className="h-1 max-w-40" aria-label={t('admin.board_progress')} />
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {progress.done}/{progress.total}
          </span>
        </div>
        <Button variant="outline" size="sm" onClick={() => { setColumnName(''); setNewColumnOpen(true) }}>
          <Plus />
          {t('admin.board_column_add')}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" aria-label={t('admin.board_reset')}>
              <RotateCcw />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setResetOpen(true)}>
              <RotateCcw />
              {t('admin.board_reset')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <p className="text-xs text-muted-foreground">
        {cards.length === 0 ? t('admin.board_empty_hint') : t('admin.board_hint')}
      </p>

      <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={() => { setActiveId(null); setOverColumnId(null) }}
        accessibility={{
          announcements: {
            onDragStart: () => t('admin.board_drag_hint'),
            onDragOver: () => t('admin.board_drag_hint'),
            onDragEnd: () => t('admin.board_drag_hint'),
            onDragCancel: () => t('admin.board_drag_hint'),
          },
          screenReaderInstructions: { draggable: t('admin.board_drag_hint') },
        }}
      >
        <ScrollArea className="min-h-0 flex-1" contentClassName="flex items-start gap-2.5 pb-2" orientation="horizontal">
          {columns.map((column) => {
            const columnCards = cardsInColumn(cards, column.id)
            return (
              <ColumnShell
                key={column.id}
                column={column}
                count={columnCards.length}
                dropped={droppedColumnId === column.id}
                t={t}
                onAddCard={() => handleCreateCard(column.id)}
                onRename={() => { setColumnName(column.title); setRenamingColumn(column) }}
                onToggleDone={() => setColumnDone(column.id, !column.done)}
                onDelete={() => setDeletingColumn(column)}
              >
                <SortableContext items={columnCards.map((card) => card.id)} strategy={verticalListSortingStrategy}>
                  {columnCards.map((card) => {
                    const linked = card.draftKey ? draftsByKey.get(card.draftKey) : undefined
                    return (
                      <SortableCard
                        key={card.id}
                        card={card}
                        t={t}
                        linkedTitle={linked?.title || card.draftKey}
                        linkMissing={!!card.draftKey && !linked}
                        onEdit={() => openCardDialog(card)}
                        onOpenDraft={linked ? () => onOpenDraft(linked.key) : undefined}
                      />
                    )
                  })}
                </SortableContext>
              </ColumnShell>
            )
          })}
        </ScrollArea>

        <DragOverlay dropAnimation={{ duration: 240, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1.1)' }}>
          {activeCard ? (
            <div className={cn(
              'w-[252px] rounded-md border border-border/60 bg-card px-2.5 py-2 shadow-lg transition-transform duration-150',
              overColumnId && overColumnId !== activeCard.columnId ? 'rotate-3 scale-[1.02]' : 'rotate-0 scale-100',
            )}>
              <CardBody
                card={activeCard}
                t={t}
                dragging
                linkedTitle={activeCard.draftKey ? draftsByKey.get(activeCard.draftKey)?.title : undefined}
                linkMissing={!!activeCard.draftKey && !draftsByKey.has(activeCard.draftKey)}
              />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      {/* 卡片编辑：标题 / 备注 / 截止日 / 关联文章。 */}
      <Dialog open={!!cardDialogId} onOpenChange={(open) => { if (!open) setCardDialogId(null) }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('common.edit')}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="board-card-title">{t('admin.board_card_title_placeholder')}</Label>
              <Input
                id="board-card-title"
                value={cardForm.title}
                onChange={(event) => setCardForm((form) => ({ ...form, title: event.target.value }))}
                placeholder={t('admin.board_card_title_placeholder')}
                autoFocus
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="board-card-notes">{t('admin.board_card_notes_placeholder')}</Label>
              <Textarea
                id="board-card-notes"
                value={cardForm.notes}
                onChange={(event) => setCardForm((form) => ({ ...form, notes: event.target.value }))}
                placeholder={t('admin.board_card_notes_placeholder')}
                className="min-h-20"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="board-card-due">{t('admin.board_card_due')}</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="board-card-due"
                  type="date"
                  value={cardForm.dueDate}
                  onChange={(event) => setCardForm((form) => ({ ...form, dueDate: event.target.value }))}
                  className="w-40"
                />
                {cardForm.dueDate ? (
                  <Button variant="ghost" size="sm" onClick={() => setCardForm((form) => ({ ...form, dueDate: '' }))}>
                    {t('admin.board_card_due_clear')}
                  </Button>
                ) : null}
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t('admin.board_card_link')}</Label>
              <Select
                value={cardForm.draftKey || NO_DRAFT}
                onValueChange={(value) => setCardForm((form) => ({ ...form, draftKey: value === NO_DRAFT ? '' : value }))}
              >
                <SelectTrigger size="sm" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_DRAFT}>{t('admin.board_card_link_none')}</SelectItem>
                  {drafts.map((draft) => (
                    <SelectItem key={draft.key} value={draft.key}>
                      {draft.title || draft.key}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {cardForm.draftKey && !draftsByKey.has(cardForm.draftKey) ? (
                <p className="text-caption text-muted-foreground">{t('admin.board_card_link_missing')}</p>
              ) : null}
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                setDeletingCardId(cardDialogId)
                setCardDialogId(null)
              }}
            >
              <Trash2 />
              {t('common.delete')}
            </Button>
            {dialogDraft ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setCardDialogId(null)
                  onOpenDraft(dialogDraft.key)
                }}
              >
                <SquareArrowOutUpRight />
                {t('admin.board_card_open_draft')}
              </Button>
            ) : null}
            <Button size="sm" onClick={handleSaveCard}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 新建分组 */}
      <Dialog open={newColumnOpen} onOpenChange={setNewColumnOpen}>
        <DialogContent className="sm:max-w-xs">
          <DialogHeader>
            <DialogTitle>{t('admin.board_column_add')}</DialogTitle>
          </DialogHeader>
          <Input
            value={columnName}
            onChange={(event) => setColumnName(event.target.value)}
            placeholder={t('admin.board_column_title_placeholder')}
            autoFocus
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || !columnName.trim()) return
              addColumn(columnName)
              setNewColumnOpen(false)
            }}
          />
          <DialogFooter>
            <Button
              size="sm"
              disabled={!columnName.trim()}
              onClick={() => {
                addColumn(columnName)
                setNewColumnOpen(false)
              }}
            >
              {t('common.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 重命名分组 */}
      <Dialog open={!!renamingColumn} onOpenChange={(open) => { if (!open) setRenamingColumn(null) }}>
        <DialogContent className="sm:max-w-xs">
          <DialogHeader>
            <DialogTitle>{t('admin.board_column_rename')}</DialogTitle>
          </DialogHeader>
          <Input
            value={columnName}
            onChange={(event) => setColumnName(event.target.value)}
            placeholder={t('admin.board_column_title_placeholder')}
            autoFocus
          />
          <DialogFooter>
            <Button
              size="sm"
              disabled={!columnName.trim()}
              onClick={() => {
                if (renamingColumn) renameColumn(renamingColumn.id, columnName)
                setRenamingColumn(null)
              }}
            >
              {t('common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删卡片先确认：卡片里可能写着半天想清楚的思路，误点一次就没了。 */}
      <AlertDialog open={!!deletingCardId} onOpenChange={(open) => { if (!open) setDeletingCardId(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader icon={Trash2} tone="destructive">
            <AlertDialogTitle>{t('admin.board_card_delete')}</AlertDialogTitle>
            <AlertDialogDescription>{t('admin.board_card_delete_confirm')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deletingCardId) deleteCard(deletingCardId)
                setDeletingCardId(null)
              }}
            >
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 删除分组：卡片回到第一列，不跟着删。 */}
      <AlertDialog open={!!deletingColumn} onOpenChange={(open) => { if (!open) setDeletingColumn(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader icon={Trash2} tone="destructive">
            <AlertDialogTitle>{t('admin.board_column_delete')}</AlertDialogTitle>
            <AlertDialogDescription>{t('admin.board_column_delete_hint')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deletingColumn) deleteColumn(deletingColumn.id)
                setDeletingColumn(null)
              }}
            >
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 恢复默认分组 */}
      <AlertDialog open={resetOpen} onOpenChange={setResetOpen}>
        <AlertDialogContent>
          <AlertDialogHeader icon={RotateCcw}>
            <AlertDialogTitle>{t('admin.board_reset')}</AlertDialogTitle>
            <AlertDialogDescription>{t('admin.board_reset_confirm')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                resetBoard()
                setResetOpen(false)
              }}
            >
              {t('common.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
