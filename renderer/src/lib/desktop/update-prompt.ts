import { create } from 'zustand'

/**
 * 「进入应用自动检查更新」提示与「设置 · 关于」之间的交接。
 *
 * 启动时若发现新版本，会用一条携带「下载更新」按钮的 toast 提示用户；点该按钮会跳到
 * 「设置 · 关于」并自动开始下载。这里用一个小 store 记录「待自动下载」意图：设置页/
 * 关于页可能在应用生命周期内被 `<Activity>` 缓存（隐藏不卸载），单纯靠「挂载时读一次
 * 模块变量」会漏掉「已经挂着」的情况，因此用响应式的 `pendingAutoDownload`，关于页无论
 * 是首次挂载还是已被缓存都会在它变为 true 时被唤醒。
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
