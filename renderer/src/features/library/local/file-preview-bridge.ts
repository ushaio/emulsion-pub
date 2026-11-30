const CHANNEL = 'mo-gallery-file-preview'
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

export function createFilePreviewBridge(options: {
  events: Pick<Window, 'addEventListener' | 'removeEventListener'>
  frame: () => Window | null
  context: () => unknown
  invoke: (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>
  copyText: (text: string) => Promise<void>
  notify: (message: string, level: 'info' | 'success' | 'error') => void
  close: () => void
  shellAction: (action: 'previous' | 'next' | 'delete') => void
  ready: () => void
  invalidated: () => void
}) {
  let session = crypto.randomUUID()
  let disposed = false
  let loaded = false
  const pending = new Map<number, AbortController>()
  const post = (value: Record<string, unknown>) => options.frame()?.postMessage({ channel: CHANNEL, session, ...value }, '*')
  const init = () => { if (loaded) post({ kind: 'init', context: options.context() }) }
  const cancelAll = () => { for (const controller of pending.values()) controller.abort(); pending.clear() }
  async function request(method: string, params: unknown, signal: AbortSignal) {
    switch (method) {
      case 'plugin.invoke': {
        if (!record(params) || typeof params.method !== 'string' || !/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(params.method) || !('params' in params)) throw new Error('FILE_PREVIEW_INVALID_CALL')
        if (new TextEncoder().encode(JSON.stringify(params)).byteLength > 60 * 1024) throw new Error('FILE_PREVIEW_REQUEST_TOO_LARGE')
        return options.invoke(params.method, params.params, signal)
      }
      case 'clipboard.writeText':
        if (!record(params) || typeof params.text !== 'string' || new TextEncoder().encode(params.text).byteLength > 3 * 1024 * 1024) throw new Error('FILE_PREVIEW_INVALID_CLIPBOARD')
        return options.copyText(params.text)
      case 'ui.notify':
        if (!record(params) || typeof params.message !== 'string' || params.message.length > 2048 || !['info', 'success', 'error'].includes(String(params.level))) throw new Error('FILE_PREVIEW_INVALID_NOTIFICATION')
        options.notify(params.message, params.level as 'info' | 'success' | 'error')
        return null
      case 'ui.close': options.close(); return null
      case 'shell.action':
        if (!record(params) || !['previous', 'next', 'delete'].includes(String(params.action))) throw new Error('FILE_PREVIEW_INVALID_ACTION')
        options.shellAction(params.action as 'previous' | 'next' | 'delete')
        return null
      default: throw new Error('FILE_PREVIEW_UNKNOWN_HOST_METHOD')
    }
  }
  const receive = (event: Event) => {
    const message = event as MessageEvent
    if (disposed || !options.frame() || message.source !== options.frame() || !record(message.data) || message.data.channel !== CHANNEL) return
    const data = message.data
    if (data.kind === 'ready') { init(); return }
    if (loaded && data.session === session && data.kind === 'initialized') { options.ready(); return }
    if (data.session !== session || !Number.isSafeInteger(data.id)) return
    const id = data.id as number
    if (data.kind === 'cancel') { pending.get(id)?.abort(); pending.delete(id); return }
    if (data.kind !== 'request' || typeof data.method !== 'string' || pending.has(id)) return
    if (pending.size >= 16) { post({ kind: 'response', id, ok: false, error: 'FILE_PREVIEW_BUSY' }); return }
    const controller = new AbortController()
    pending.set(id, controller)
    const activeSession = session
    const reply = (value: Record<string, unknown>) => {
      if (!disposed && session === activeSession && pending.get(id) === controller && !controller.signal.aborted) post({ kind: 'response', id, ...value })
    }
    const timer = setTimeout(() => {
      reply({ ok: false, error: 'FILE_PREVIEW_TIMEOUT' })
      controller.abort()
      pending.delete(id)
    }, 30_000)
    void request(data.method, data.params, controller.signal)
      .then(result => reply({ ok: true, result }), error => reply({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      .finally(() => { clearTimeout(timer); if (pending.get(id) === controller) pending.delete(id) })
    controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  }
  options.events.addEventListener('message', receive)
  return {
    update: init,
    /** 焦点在宿主外壳里时按 Ctrl/⌘+F：把查找命令转发给插件自己的查找框。 */
    find() { if (loaded && !disposed) post({ kind: 'find' }) },
    loaded() {
      if (loaded) {
        disposed = true
        cancelAll()
        options.invalidated()
        return
      }
      cancelAll(); session = crypto.randomUUID()
      loaded = true
      init()
    },
    dispose() { disposed = true; cancelAll(); options.events.removeEventListener('message', receive) },
  }
}
