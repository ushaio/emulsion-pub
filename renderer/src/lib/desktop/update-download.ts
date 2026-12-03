import { create } from 'zustand'
import { toast } from 'sonner'
import {
  getUpdateDownloadState,
  onUpdateProgress,
  startUpdateDownload,
  type UpdateDownloadProgress,
  type UpdateDownloadResult,
  type UpdateDownloadState,
} from './app-updater'

/**
 * 更新包下载任务的前端视图。
 *
 * 任务本身在 Go 侧跑（`StartUpdateDownload` 立即返回），所以这里只维护「我看到的状态」：
 * 「关于」页切走、甚至整页重载，任务都还在下。状态放在模块级 store 而不是组件的
 * `useState`，页面卸载后进度与「已下载」不会跟着消失；重新进入时再用后端快照校正。
 *
 * 进度优先用 `app-update:progress` 事件（够密、够顺），轮询只负责发现「任务结束了」：
 * 成功要拿到文件名/安装方式，失败要拿到后端记下的原因——两者都只存在于状态快照里。
 */
const POLL_INTERVAL_MS = 900
// 连续读不到状态就放弃轮询：多半是后端还没起来或 IPC 断了，继续转只会让按钮永远「下载中」。
const MAX_POLL_FAILURES = 5

let unsubscribeProgress: (() => void) | null = null
/** 每次 start / reset / 恢复都自增；旧轮询看到序号变了就自己退出。 */
let pollSeq = 0

function ensureProgressSubscription() {
  if (unsubscribeProgress) return
  unsubscribeProgress = onUpdateProgress((progress) => {
    // 只有任务在跑时才接受事件：完成后再来的迟到事件不能把进度条又点亮。
    if (!useUpdateDownload.getState().downloading) return
    useUpdateDownload.setState({ progress })
  })
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function errorMessage(error: unknown) {
  if (error instanceof Error && error.message) return error.message
  return typeof error === 'string' && error ? error : '下载更新失败'
}

function resultFromSnapshot(snapshot: UpdateDownloadState): UpdateDownloadResult | null {
  if (!snapshot.downloaded || !snapshot.installMode) return null
  return { path: snapshot.path, name: snapshot.name, installMode: snapshot.installMode }
}

async function pollUntilSettled(seq: number) {
  let failures = 0
  while (seq === pollSeq) {
    await delay(POLL_INTERVAL_MS)
    if (seq !== pollSeq) return

    let snapshot: UpdateDownloadState
    try {
      snapshot = await getUpdateDownloadState()
    } catch {
      failures += 1
      if (failures >= MAX_POLL_FAILURES && seq === pollSeq) {
        useUpdateDownload.setState({
          downloading: false,
          progress: null,
          error: '无法读取下载状态，请重新检查更新',
        })
        return
      }
      continue
    }
    if (seq !== pollSeq) return
    failures = 0

    if (snapshot.downloading) {
      useUpdateDownload.setState({ progress: snapshot.progress })
      continue
    }

    const result = resultFromSnapshot(snapshot)
    if (result) {
      useUpdateDownload.setState({ downloading: false, progress: null, error: '', result })
      toast.success('更新包下载并校验完成')
      return
    }

    useUpdateDownload.setState({
      downloading: false,
      progress: null,
      error: snapshot.error || '更新包没有下载完成',
    })
    // 用户此刻很可能已切到别的页面：失败也要让他知道，而不是等下次打开「关于」才发现。
    toast.error('更新包下载失败，可在「设置 · 关于」重试')
    return
  }
}

interface UpdateDownloadStore {
  downloading: boolean
  progress: UpdateDownloadProgress | null
  result: UpdateDownloadResult | null
  /** 后端记下的失败原因原文；上屏用固定的人话，原文进诊断信息。 */
  error: string
  /** 启动下载；`total` 只用于首帧占位，真实总量随后端进度事件到来。 */
  start: (total?: number) => Promise<void>
  /** 从后端快照恢复：切页回来、或整页重载后接着看进度 / 直接安装。 */
  hydrate: () => Promise<void>
  /** 丢弃本地视图（例如检查到的新版本与已下载的包不是同一个）。 */
  reset: () => void
}

export const useUpdateDownload = create<UpdateDownloadStore>((set, get) => ({
  downloading: false,
  progress: null,
  result: null,
  error: '',

  start: async (total) => {
    ensureProgressSubscription()
    const current = get()
    if (current.downloading || current.result) return

    pollSeq += 1
    const seq = pollSeq
    set({
      downloading: true,
      progress: { downloaded: 0, total: total ?? 0, percent: 0 },
      result: null,
      error: '',
    })

    try {
      await startUpdateDownload()
    } catch (error) {
      set({ downloading: false, progress: null, error: errorMessage(error) })
      return
    }
    void pollUntilSettled(seq)
  },

  hydrate: async () => {
    ensureProgressSubscription()
    if (get().downloading || get().result) return

    let snapshot: UpdateDownloadState
    try {
      snapshot = await getUpdateDownloadState()
    } catch {
      return
    }
    // 快照回来之前用户可能已经点了下载，别用「没有任务」覆盖它。
    if (get().downloading || get().result) return

    // 先判「还在下」：同一版本重下时后端可能已经握着一个旧包的路径，进度优先。
    if (snapshot.downloading) {
      pollSeq += 1
      const seq = pollSeq
      set({ downloading: true, progress: snapshot.progress, error: '' })
      void pollUntilSettled(seq)
      return
    }

    const result = resultFromSnapshot(snapshot)
    if (result) set({ result, progress: null, error: '' })
  },

  reset: () => {
    pollSeq += 1
    set({ downloading: false, progress: null, result: null, error: '' })
  },
}))
