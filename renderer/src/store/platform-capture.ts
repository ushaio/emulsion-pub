import { create } from 'zustand'
import { Events } from '@wailsio/runtime'
import { toast } from 'sonner'
import { GetPlatformCaptureState, SetPlatformCaptureEnabled, StartPlatformMediaCapture, DismissPlatformMediaCaptureTarget, CancelPlatformMediaCapture } from '@/../bindings/mo-gallery-desktop/app'
import type { PlatformCaptureSelection, PlatformCaptureTask } from '@/../bindings/mo-gallery-desktop/models'
import { getErrorMessage } from '@/lib/session/auth-errors'
import { usePreferences } from '@/store/preferences'

/** Session-only UI mirror. Go owns targets, frozen destinations and task revisions. */
interface CaptureState {
  enabled: boolean
  changing: boolean
  pending: PlatformCaptureSelection[]
  tasks: PlatformCaptureTask[]
  setEnabled: (enabled: boolean) => Promise<void>
  sync: () => Promise<void>
  start: (targetId: string, relativeFolder?: string) => Promise<void>
  dismiss: (targetId: string) => Promise<void>
  cancel: (taskId: string) => Promise<void>
}

export function captureTaskTerminal(state: string) {
  return ['completed', 'duplicate', 'failed', 'canceled', 'partial'].includes(state)
}

const reported = new Set<string>()
const starting = new Set<string>()
let syncGeneration = 0
let stateGeneration = 0
const text = (zh: string, en: string) => usePreferences.getState().language === 'en' ? en : zh

function reportTask(task: PlatformCaptureTask) {
  const toastId = `platform-capture-${task.id}`
  if (!captureTaskTerminal(task.state)) {
    toast.loading(task.state === 'queued' ? text('等待采集', 'Capture queued') : task.state === 'saving' ? text('正在保存素材', 'Saving media') : text('正在读取素材', 'Reading media'), {
      id: toastId,
      description: `${task.title} · ${(task.bytes / 1048576).toFixed(1)} MiB`,
      action: { label: text('取消', 'Cancel'), onClick: () => { void usePlatformCapture.getState().cancel(task.id) } },
    })
    return
  }
  toast.dismiss(toastId)
  if (reported.has(task.id)) return
  reported.add(task.id)
  const description = task.path || undefined
  if (task.state === 'completed') toast.success(text('素材已保存', 'Media saved'), { description })
  else if (task.state === 'duplicate') toast.info(text('目标目录中已有相同素材', 'This media already exists in the destination'), { description })
  else if (task.state === 'canceled') toast.info(text('已取消采集', 'Capture canceled'))
  else if (task.state === 'partial') toast.warning(task.error, { description })
  else toast.error(task.error || text('素材采集失败', 'Media capture failed'))
}

export const usePlatformCapture = create<CaptureState>((set, get) => ({
  enabled: false,
  changing: false,
  pending: [],
  tasks: [],
  setEnabled: async (enabled) => {
    stateGeneration++
    set({ changing: true })
    try {
      await SetPlatformCaptureEnabled(enabled, usePreferences.getState().language)
      // Electron：同时告知主进程（开启后 webview 右键菜单里才有「采集」入口）。
      const bridge = (window as unknown as { __EMULSION__?: { capture?: { setEnabled?: (v: boolean) => Promise<unknown> } } }).__EMULSION__
      if (bridge?.capture?.setEnabled) await bridge.capture.setEnabled(enabled)
      await get().sync()
    }
    catch (error) { toast.error(getErrorMessage(error)) }
    finally { set({ changing: false }) }
  },
  sync: async () => {
    const request = ++syncGeneration
    const generation = stateGeneration
    const snapshot = await GetPlatformCaptureState()
    if (request !== syncGeneration || generation !== stateGeneration) return
    const prior = new Map(get().tasks.map((task) => [task.id, task]))
    const tasks = snapshot.tasks.map((task) => {
      const previous = prior.get(task.id)
      return previous && previous.revision > task.revision ? previous : task
    })
    set({ enabled: snapshot.enabled, pending: snapshot.pending.filter((item) => !starting.has(item.targetId)), tasks })
    tasks.forEach(reportTask)
  },
  start: async (targetId, relativeFolder = '') => {
    if (starting.has(targetId)) return
    stateGeneration++
    starting.add(targetId)
    set({ pending: get().pending.filter((item) => item.targetId !== targetId) })
    try { await StartPlatformMediaCapture({ targetId, relativeFolder }) }
    catch (error) { toast.error(getErrorMessage(error)) }
    finally {
      try { await get().sync().catch(() => {}) }
      finally { starting.delete(targetId) }
    }
  },
  dismiss: async (targetId) => {
    stateGeneration++
    set({ pending: get().pending.filter((item) => item.targetId !== targetId) })
    try { await DismissPlatformMediaCaptureTarget(targetId) }
    catch (error) { toast.error(getErrorMessage(error)) }
  },
  cancel: async (taskId) => {
    try { await CancelPlatformMediaCapture(taskId); await get().sync() }
    catch (error) { toast.error(getErrorMessage(error)) }
  },
}))

export function subscribePlatformCapture() {
  let stopped = false
  const refresh = () => { if (!stopped) void usePlatformCapture.getState().sync().catch(() => {}) }
  const unsubSelected = Events.On('platform-web:capture-selected', refresh)
  const unsubProgress = Events.On('platform-web:capture-progress', refresh)
  // Electron 采集下载失败（主进程 → 广播）：直接弹错误提示，不进 Go 的 tasks。
  const unsubError = Events.On('platform-web:capture-error', (event) => {
    const data = (event as { data?: { message?: string } } | undefined)?.data
    toast.error(data?.message || text('采集失败', 'Capture failed'))
  })
  refresh()
  const timer = window.setInterval(refresh, 1000)
  return () => { stopped = true; unsubSelected(); unsubProgress(); unsubError(); window.clearInterval(timer) }
}
