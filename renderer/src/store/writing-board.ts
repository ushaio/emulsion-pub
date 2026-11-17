import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/**
 * 写作看板（「文章创作 → 看板」页签）。
 *
 * 存什么：分组（列）与卡片两张表。卡片是**规划**，不是文章本身 —— 它记标题、备注、
 * 截止日期，并可选地指向一篇本地文章（`draftKey`），点开即进编辑器。
 *
 * 不存什么：文章正文、发布状态、草稿列表。那些归 client-db / Go，看板只按 key 引用；
 * 文章被删后卡片仍在（`draftKey` 悬空时界面按「已失效」显示，不报错也不自动删卡片），
 * 因为「这篇我本来要写」本身仍是有意义的记录。
 *
 * 顺序：`columns` 的数组顺序 = 列顺序；每列内卡片的顺序 = `cards` 里同 columnId 的相对
 * 顺序（扁平一张表 + 过滤，比每列一个数组少一层同步）。拖拽只在 `onDragEnd` 提交一次。
 *
 * 持久化键：`mo-gallery-writing-board`（只落 columns / cards）。
 */

export interface BoardColumn {
  id: string
  title: string
  /** 完成列：其中的卡片计入进度（默认只有「已发布」）。 */
  done: boolean
  createdAt: number
}

export interface BoardCard {
  id: string
  columnId: string
  title: string
  notes: string
  /** 截止日期（YYYY-MM-DD，空串表示没定）。 */
  dueDate: string
  /** 关联的本地文章键（`story_editor_*` / `blog_draft_*`），空串表示不关联。 */
  draftKey: string
  createdAt: number
  updatedAt: number
}

const uid = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

/**
 * 用 `next` 替换某一列在扁平表里的全部卡片。
 *
 * 列内顺序只由「同一 columnId 在数组里的相对先后」决定，所以把该列的卡片整体挪到
 * 数组末尾（顺序即 `next` 的顺序）与就地重排等价，其余列相对顺序不受影响。
 */
function rebuildWithColumn(cards: BoardCard[], columnId: string, next: BoardCard[]): BoardCard[] {
  return [...cards.filter((card) => card.columnId !== columnId), ...next]
}

/** 默认四列：够覆盖「还没动笔 → 在写 → 等发布 → 已发」这条最常见的链路。 */
function defaultColumns(): BoardColumn[] {
  const now = Date.now()
  return [
    { id: 'col_ideas', title: '待规划', done: false, createdAt: now },
    { id: 'col_writing', title: '写作中', done: false, createdAt: now + 1 },
    { id: 'col_review', title: '待发布', done: false, createdAt: now + 2 },
    { id: 'col_done', title: '已发布', done: true, createdAt: now + 3 },
  ]
}

interface WritingBoardState {
  columns: BoardColumn[]
  cards: BoardCard[]
  /** 新建分组并返回 id（名称已存在时复用同名分组）。 */
  addColumn: (title: string) => string
  renameColumn: (id: string, title: string) => boolean
  /** 删除分组：其中的卡片**移到第一列**（不丢卡片）。只剩一列时拒绝并返回 false。 */
  deleteColumn: (id: string) => boolean
  /** 把分组标记为 / 取消「完成列」（进度统计用）。 */
  setColumnDone: (id: string, done: boolean) => void
  moveColumn: (id: string, toIndex: number) => void
  /** 新建卡片；columnId 不存在时落到第一列。 */
  addCard: (columnId: string, title: string) => string
  updateCard: (id: string, patch: Partial<Pick<BoardCard, 'title' | 'notes' | 'dueDate' | 'draftKey'>>) => void
  deleteCard: (id: string) => void
  /** 把卡片移到目标列的第 toIndex 位（toIndex 按「移走该卡片之后」的列表计）。 */
  moveCard: (cardId: string, toColumnId: string, toIndex: number) => void
  resetBoard: () => void
}

export const useWritingBoard = create<WritingBoardState>()(
  persist(
    (set, get) => ({
      columns: defaultColumns(),
      cards: [],

      addColumn: (title) => {
        const trimmed = title.trim().replace(/\s+/g, ' ')
        const existing = get().columns.find((column) => column.title === trimmed)
        if (existing) return existing.id
        const id = uid('col')
        set((state) => ({
          columns: [...state.columns, { id, title: trimmed, done: false, createdAt: Date.now() }],
        }))
        return id
      },

      renameColumn: (id, title) => {
        const trimmed = title.trim().replace(/\s+/g, ' ')
        if (!trimmed) return false
        if (get().columns.some((column) => column.id !== id && column.title === trimmed)) return false
        set((state) => ({
          columns: state.columns.map((column) => (column.id === id ? { ...column, title: trimmed } : column)),
        }))
        return true
      },

      deleteColumn: (id) => {
        const { columns } = get()
        if (columns.length <= 1) return false
        const fallback = columns.find((column) => column.id !== id)
        if (!fallback) return false
        set((state) => ({
          columns: state.columns.filter((column) => column.id !== id),
          cards: state.cards.map((card) => (card.columnId === id ? { ...card, columnId: fallback.id } : card)),
        }))
        return true
      },

      setColumnDone: (id, done) => {
        set((state) => ({
          columns: state.columns.map((column) => (column.id === id ? { ...column, done } : column)),
        }))
      },

      moveColumn: (id, toIndex) => {
        set((state) => {
          const from = state.columns.findIndex((column) => column.id === id)
          if (from < 0) return state
          const columns = [...state.columns]
          const [moved] = columns.splice(from, 1)
          const clamped = Math.max(0, Math.min(toIndex, columns.length))
          columns.splice(clamped, 0, moved)
          return { columns }
        })
      },

      addCard: (columnId, title) => {
        const id = uid('card')
        const fallbackColumn = get().columns[0]?.id ?? ''
        const now = Date.now()
        set((state) => ({
          cards: [
            ...state.cards,
            {
              id,
              columnId: state.columns.some((column) => column.id === columnId) ? columnId : fallbackColumn,
              title: title.trim() || '未命名卡片',
              notes: '',
              dueDate: '',
              draftKey: '',
              createdAt: now,
              updatedAt: now,
            },
          ],
        }))
        return id
      },

      updateCard: (id, patch) => {
        set((state) => ({
          cards: state.cards.map((card) =>
            card.id === id
              ? {
                ...card,
                ...patch,
                title: patch.title === undefined ? card.title : patch.title.trim() || card.title,
                updatedAt: Date.now(),
              }
              : card,
          ),
        }))
      },

      deleteCard: (id) => {
        set((state) => ({ cards: state.cards.filter((card) => card.id !== id) }))
      },

      moveCard: (cardId, toColumnId, toIndex) => {
        set((state) => {
          const card = state.cards.find((item) => item.id === cardId)
          if (!card) return state
          if (!state.columns.some((column) => column.id === toColumnId)) return state
          if (card.columnId === toColumnId) {
            // 同列：按 `arrayMove` 的语义（toIndex 是**结果列表**里的下标），
            // 与拖拽那边算出来的下标同口径 —— 先摘后插会少落一位。
            const list = state.cards.filter((item) => item.columnId === toColumnId)
            const from = list.findIndex((item) => item.id === cardId)
            if (from < 0) return state
            const to = Math.max(0, Math.min(toIndex, list.length - 1))
            if (from === to) return state
            const next = [...list]
            const [moved] = next.splice(from, 1)
            next.splice(to, 0, moved)
            return { cards: rebuildWithColumn(state.cards, toColumnId, next) }
          }
          // 跨列：目标列先摘掉（本不在里面，纯保险），再插到 toIndex（越界即末尾）。
          const target = state.cards.filter((item) => item.columnId === toColumnId && item.id !== cardId)
          const at = Math.max(0, Math.min(toIndex, target.length))
          const moved: BoardCard = { ...card, columnId: toColumnId, updatedAt: Date.now() }
          target.splice(at, 0, moved)
          const rest = state.cards.filter((item) => item.columnId !== toColumnId && item.id !== cardId)
          return { cards: rebuildWithColumn(rest, toColumnId, target) }
        })
      },

      resetBoard: () => {
        set({ columns: defaultColumns(), cards: [] })
      },
    }),
    {
      name: 'mo-gallery-writing-board',
      version: 1,
      partialize: (state) => ({ columns: state.columns, cards: state.cards }),
    },
  ),
)

/** 某一列里卡片的顺序（组件与拖拽计算共用，避免两处各写一份过滤）。 */
export function cardsInColumn(cards: BoardCard[], columnId: string): BoardCard[] {
  return cards.filter((card) => card.columnId === columnId)
}
