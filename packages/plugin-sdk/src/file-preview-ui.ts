export const FILE_PREVIEW_CHANNEL = 'mo-gallery-file-preview'

export interface FilePreviewUIContext {
  pluginId: string
  pluginVersion: string
  file: { name: string; extension: string; size: number }
  locale: string
  theme: 'light' | 'dark'
  tokens: Record<string, string>
  shell: { previous: boolean; next: boolean; delete: boolean; keyboardEnabled: boolean }
}

export function createFilePreviewClient() {
  let session = ''
  let sequence = 0
  let disposed = false
  let current: FilePreviewUIContext | undefined
  const listeners = new Set<(context: FilePreviewUIContext) => void>()
  const findListeners = new Set<() => void>()
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  const post = (value: Record<string, unknown>) => window.parent.postMessage({ channel: FILE_PREVIEW_CHANNEL, session, ...value }, '*')
  const rejectPending = () => {
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('FILE_PREVIEW_CLOSED')) }
    pending.clear()
  }
  const receive = (event: MessageEvent) => {
    if (event.source !== window.parent || !event.data || event.data.channel !== FILE_PREVIEW_CHANNEL) return
    const data = event.data
    if (data.kind === 'init' && typeof data.session === 'string' && data.session && data.context) {
      if (session !== data.session) rejectPending()
      session = data.session
      current = data.context as FilePreviewUIContext
      post({ kind: 'initialized' })
      for (const listener of listeners) listener(current)
    } else if (data.kind === 'find' && data.session === session && session) {
      // 宿主在焦点不在沙箱里时按 Ctrl/⌘+F，转发过来让查看器打开自己的查找框。
      for (const listener of findListeners) listener()
    } else if (data.kind === 'response' && data.session === session && Number.isSafeInteger(data.id)) {
      const entry = pending.get(data.id)
      if (!entry) return
      pending.delete(data.id)
      clearTimeout(entry.timer)
      if (data.ok === true) entry.resolve(data.result)
      else entry.reject(new Error(typeof data.error === 'string' ? data.error : 'FILE_PREVIEW_INVALID_RESPONSE'))
    }
  }
  window.addEventListener('message', receive)
  function request<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    if (disposed || !session) return Promise.reject(new Error('FILE_PREVIEW_NOT_READY'))
    if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'))
    const id = ++sequence
    return new Promise<T>((resolve, reject) => {
      const finish = () => signal?.removeEventListener('abort', abort)
      const abort = () => {
        clearTimeout(timer)
        pending.delete(id)
        post({ kind: 'cancel', id })
        finish()
        reject(new DOMException('Aborted', 'AbortError'))
      }
      const timer = setTimeout(() => {
        pending.delete(id)
        post({ kind: 'cancel', id })
        finish()
        reject(new Error('FILE_PREVIEW_TIMEOUT'))
      }, 35_000)
      pending.set(id, { resolve: value => { finish(); resolve(value as T) }, reject: error => { finish(); reject(error) }, timer })
      signal?.addEventListener('abort', abort, { once: true })
      post({ kind: 'request', id, method, params })
    })
  }
  post({ kind: 'ready' })
  return {
    onInit(listener: (context: FilePreviewUIContext) => void) {
      listeners.add(listener)
      if (current) listener(current)
      return () => { listeners.delete(listener) }
    },
    invoke<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> { return request('plugin.invoke', { method, params }, signal) },
    /** 宿主转发来的查找快捷键（焦点在插件界面之外时按 Ctrl/⌘+F）。返回取消订阅。 */
    onFind(listener: () => void) {
      findListeners.add(listener)
      return () => { findListeners.delete(listener) }
    },
    copyText(text: string): Promise<void> { return request('clipboard.writeText', { text }) },
    notify(message: string, level: 'info' | 'success' | 'error' = 'info'): Promise<void> { return request('ui.notify', { message, level }) },
    close(): Promise<void> { return request('ui.close', null) },
    shellAction(action: 'previous' | 'next' | 'delete'): Promise<void> { return request('shell.action', { action }) },
    dispose() {
      for (const id of pending.keys()) post({ kind: 'cancel', id })
      disposed = true
      window.removeEventListener('message', receive)
      rejectPending()
      listeners.clear()
      findListeners.clear()
    },
  }
}
