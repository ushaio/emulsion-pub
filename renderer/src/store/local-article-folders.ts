import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/**
 * 本地文章（「文章创作 → 本地」页签）的**逻辑文件夹**。
 *
 * 「逻辑」是这个 store 存在的全部理由：文件夹只存在于这份 localStorage 索引里，
 * **不映射到磁盘目录**。文章的落盘位置仍由本地文章自己的存储策略决定（一篇文章一个
 * 目录，位置在「设置 → 本地 → 文章」里改），这里只是给列表加一层分类标签 ——
 * 因此拖动 / 改名 / 删文件夹都不会动任何文件，删掉文件夹也不会删文章。
 *
 * 为什么不做成真实文件夹：本地文章的键（`story_editor_*` / `blog_draft_*`）已经是
 * 稳定标识，Go 侧按它建目录、发布时按它查 remoteRefs；把用户随手分的类做成真实目录
 * 会把「移动文章」变成一次跨目录搬迁，还要处理与既有目录布局的冲突。分类是**视图**
 * 层面的事，就留在视图层。
 *
 * 归属关系单独存成 `assignments`（文章键 → 文件夹 id），而不是挂在文章记录里：
 * 文章由 client-db / Go 管理，加字段要动迁移；而逻辑文件夹本来就允许「文章删了、
 * 标注还在」这种悬空状态（读取时忽略即可，见 `draftsInFolder`）。
 */
export interface LocalArticleFolder {
  id: string
  name: string
  /** 创建时间（毫秒），用于文件夹之间的稳定排序。 */
  createdAt: number
}

interface LocalArticleFoldersState {
  folders: LocalArticleFolder[]
  /** 文章键 → 文件夹 id。未出现的键即「未分类」。 */
  assignments: Record<string, string>
  /** 新建一个文件夹并返回它的 id（名称已存在时复用同名文件夹）。 */
  createFolder: (name: string) => string
  /** 改名；空名或与其它文件夹重名时返回 false（调用方给 toast）。 */
  renameFolder: (id: string, name: string) => boolean
  /** 删除文件夹本身，**不删文章**：其中的文章回到「未分类」。 */
  deleteFolder: (id: string) => void
  /** 把一篇文章放进文件夹；folderId 为 null 表示移回「未分类」。 */
  assignDraft: (draftKey: string, folderId: string | null) => void
  /** 文章彻底删除后清掉它的归属标注（避免索引越长越脏）。 */
  forgetDraft: (draftKey: string) => void
}

const normalizeName = (name: string) => name.trim().replace(/\s+/g, ' ')

export const useLocalArticleFolders = create<LocalArticleFoldersState>()(
  persist(
    (set, get) => ({
      folders: [],
      assignments: {},

      createFolder: (name) => {
        const trimmed = normalizeName(name)
        const existing = get().folders.find((folder) => folder.name === trimmed)
        if (existing) return existing.id
        const id = `folder_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
        set((state) => ({ folders: [...state.folders, { id, name: trimmed, createdAt: Date.now() }] }))
        return id
      },

      renameFolder: (id, name) => {
        const trimmed = normalizeName(name)
        if (!trimmed) return false
        const clash = get().folders.some((folder) => folder.id !== id && folder.name === trimmed)
        if (clash) return false
        set((state) => ({
          folders: state.folders.map((folder) => (folder.id === id ? { ...folder, name: trimmed } : folder)),
        }))
        return true
      },

      deleteFolder: (id) => {
        set((state) => {
          const assignments: Record<string, string> = {}
          for (const [draftKey, folderId] of Object.entries(state.assignments)) {
            if (folderId !== id) assignments[draftKey] = folderId
          }
          return { folders: state.folders.filter((folder) => folder.id !== id), assignments }
        })
      },

      assignDraft: (draftKey, folderId) => {
        set((state) => {
          const assignments = { ...state.assignments }
          if (folderId === null) delete assignments[draftKey]
          else assignments[draftKey] = folderId
          return { assignments }
        })
      },

      forgetDraft: (draftKey) => {
        set((state) => {
          if (!(draftKey in state.assignments)) return state
          const assignments = { ...state.assignments }
          delete assignments[draftKey]
          return { assignments }
        })
      },
    }),
    {
      name: 'mo-gallery:local-article-folders',
      // 只持久化数据，不持久化方法本身（persist 默认会合并整个 state，这里显式收窄）
      partialize: (state) => ({ folders: state.folders, assignments: state.assignments }),
    },
  ),
)
