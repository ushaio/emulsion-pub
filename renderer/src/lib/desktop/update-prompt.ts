import { create } from 'zustand'

/**
 * 「进入应用自动检查更新」提示与「设置 · 关于」之间的交接。
 *
 * 启动时若发现新版本，会用一条携带「下载更新」按钮的 toast 提示用户；点该按钮会跳到
 * 「设置 · 关于」并自动开始下载。这里用一个小 store 记录「待自动下载」意图：写入意图与
 * 面板挂载没有固定先后，用响应式 flag 才能覆盖「面板已经挂着、意图后到」的情况，避免
 * 只在挂载时读一次而漏掉。
 */
interface UpdatePromptState {
  /** 有「点了下载更新按钮、需要跳到关于页自动开始下载」的待处理意图。 */
  pendingAutoDownload: boolean
  /** 记录意图（由启动提示的 toast 按钮调用）。 */
  requestAutoDownload: () => void
  /** 消费并清除意图（由关于页在拿到更新信息后调用）。 */
  clearAutoDownload: () => void
}

export const useUpdatePrompt = create<UpdatePromptState>((set) => ({
  pendingAutoDownload: false,
  requestAutoDownload: () => set({ pendingAutoDownload: true }),
  clearAutoDownload: () => set({ pendingAutoDownload: false }),
}))
