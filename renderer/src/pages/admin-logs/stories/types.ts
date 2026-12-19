'use client'

import type { StoryDto } from '@/lib/api/types'
import type { StoryEditorDraftData } from '@/lib/db/client-db'
import type { UploadSettings } from '@/components/admin/ImageUploadSettingsModal'

export interface StoriesTabProps {
  token: string | null
  t: (key: string) => string
  notify: (message: string, type?: 'success' | 'error' | 'info') => void
  editStoryId?: string
  editSource?: 'prompt' | 'draft' | 'database'
  /** 首页照片流「写叙事」交接：新建叙事时预置这些已选照片 */
  newStoryPhotoIds?: string[]
  editFromDraft?: StoryEditorDraftData | null
  onDraftConsumed?: () => void
  /**
   * 编辑器**显式保存**（保存按钮 / Ctrl+S）成功后回调。
   *
   * 列表卡片渲染的是 `loadDrafts` 抓下来的快照，保存只写磁盘不会让快照自己更新，
   * 于是「保存 → 看左栏」还是旧标题 / 旧时间 / 旧封面，非手动点刷新不可。
   * 自动保存刻意不触发：每 2 秒重载一次整张草稿列表没有意义，且用户看不见。
   */
  onDraftSaved?: () => void
  /** 编辑器关闭后回调（未连接站点时用于切回草稿页签） */
  onEditorClosed?: () => void
  refreshKey?: number
  createRequestKey?: number
  listPaneCollapsed?: boolean
  onToggleListPane?: () => void
  /** 隐藏自带左栏列表（从草稿页签进入编辑时，左栏由草稿列表提供） */
  hideListPane?: boolean
  /** 当前子页签是否可见（沉浸模式仅在编辑器可见时保持） */
  active?: boolean
  /** 远端只读浏览（叙事页签降级为服务器现状视图）：禁用编辑保存，不再作为编辑入口。 */
  readOnly?: boolean
  /** 发布本地文章到显式目标（本地优先）；未提供时不渲染发布按钮。 */
  onPublish?: (key: string) => void
}

export interface StorySnapshot {
  title: string
  editorType: StoryDto['editorType']
  contentEditorTypes: StoryDto['contentEditorTypes']
  tiptapContent: string
  tiptapContentJson?: StoryDto['tiptapContentJson']
  milkContent?: string | null
  /** mo-editor 自己的正文记录（原生文档模型 JSON） */
  moContent?: string | null
  /** 三条正文记录各自的最近更新时间 */
  contentUpdatedAt?: StoryDto['contentUpdatedAt']
  isPublished: boolean
  createdAt: string
  storyDate: string
  photoIds: string[]
  coverPhotoId?: string
  coverCrop?: { x: number; y: number; width: number; height: number } | null
}

export interface DraftRestoreDialogState {
  isOpen: boolean
  draft: StoryEditorDraftData | null
  story: StoryDto | null
}

export interface UploadProgressState {
  current: number
  total: number
  currentFile: string
}

export interface PasteUploadState {
  settings: UploadSettings
  hasConfirmedSettings: boolean
}
