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
 * 归属关系单独存成 `assignments`（文章键 → 文件夹 id），不写入文章正文记录。
 */
export interface LocalArticleFolder {
  id: string
  name: string
  parentId?: string
  /** 创建时间（毫秒），用于文件夹之间的稳定排序。 */
  createdAt: number
}

interface LocalArticleFoldersState {
  folders: LocalArticleFolder[]
  /** 文章键 → 文件夹 id。未出现的键位于文章根目录。 */
  assignments: Record<string, string>
  createFolder: (name: string, parentId?: string) => string | null
  /** 改名；空名或与同级文件夹重名时返回 false。 */
  renameFolder: (id: string, name: string) => boolean
  moveFolder: (id: string, parentId?: string) => boolean
  deleteFolder: (id: string) => boolean
  /** 把一篇文章放进文件夹；folderId 为 null 表示移回文章根目录。 */
  assignDraft: (draftKey: string, folderId: string | null) => boolean
  /** 文章彻底删除后清掉它的归属标注（避免索引越长越脏）。 */
  forgetDraft: (draftKey: string) => void
}

const normalizeName = (name: string) => name.trim().replace(/\s+/g, ' ')

export const useLocalArticleFolders = create<LocalArticleFoldersState>()(
  persist(
    (set, get) => ({
      folders: [],
      assignments: {},

      createFolder: (name, parentId) => {
        const trimmed = normalizeName(name)
        if (!trimmed) return null
        if (parentId && !get().folders.some(folder => folder.id === parentId)) return null
        if (get().folders.some(folder => folder.name === trimmed && folder.parentId === parentId)) return null
        const id = `folder_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
        set((state) => ({ folders: [...state.folders, { id, name: trimmed, parentId, createdAt: Date.now() }] }))
        return id
      },

      renameFolder: (id, name) => {
        const trimmed = normalizeName(name)
        if (!trimmed) return false
        const current = get().folders.find(folder => folder.id === id)
        if (!current) return false
        const clash = get().folders.some((folder) => folder.id !== id && folder.name === trimmed && folder.parentId === current.parentId)
        if (clash) return false
        set((state) => ({
          folders: state.folders.map((folder) => (folder.id === id ? { ...folder, name: trimmed } : folder)),
        }))
        return true
      },

      moveFolder: (id, parentId) => {
        const folders = get().folders
        const current = folders.find(folder => folder.id === id)
        if (!current || (parentId && !folders.some(folder => folder.id === parentId))) return false
        if (folders.some(folder => folder.id !== id && folder.parentId === parentId && folder.name === current.name)) return false
        let ancestor = parentId
        while (ancestor) {
          if (ancestor === id) return false
          ancestor = folders.find(folder => folder.id === ancestor)!.parentId
        }
        set(state => ({ folders: state.folders.map(folder => folder.id === id ? { ...folder, parentId } : folder) }))
        return true
      },

      deleteFolder: (id) => {
        const folder = get().folders.find(folder => folder.id === id)
        if (!folder) return false
        const children = get().folders.filter(item => item.parentId === id)
        if (children.some(child => get().folders.some(item => item.id !== id && item.parentId === folder.parentId && item.name === child.name))) return false
        set((state) => {
          const assignments: Record<string, string> = {}
          for (const [draftKey, folderId] of Object.entries(state.assignments)) {
            if (folderId !== id) assignments[draftKey] = folderId
            else if (folder.parentId) assignments[draftKey] = folder.parentId
          }
          return {
            folders: state.folders.filter(item => item.id !== id).map(item => item.parentId === id ? { ...item, parentId: folder.parentId } : item),
            assignments,
          }
        })
        return true
      },

      assignDraft: (draftKey, folderId) => {
        if (folderId !== null && !get().folders.some(folder => folder.id === folderId)) return false
        set((state) => {
          const assignments = { ...state.assignments }
          if (folderId === null) delete assignments[draftKey]
          else assignments[draftKey] = folderId
          return { assignments }
        })
        return true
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
