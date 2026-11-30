import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { readHostTokens } from '@/lib/plugins/theme'
import { usePreferences } from '@/store/preferences'
import { createFilePreviewBridge } from '../file-preview-bridge'
import { filePreviewApi, type FilePreviewProvider } from '../file-preview-api'
import type { LocalAsset } from '../types'

export function PluginFilePreview({ asset, provider, onClose, shell }: {
  asset: LocalAsset; provider: FilePreviewProvider; onClose: () => void
  shell: { previous?: () => void; next?: () => void; delete?: () => void; keyboardEnabled: boolean }
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const bridge = useRef<ReturnType<typeof createFilePreviewBridge> | null>(null)
  const language = usePreferences(s => s.language)
  const context = useRef<unknown>(null)
  const close = useRef(onClose)
  close.current = onClose
  const actions = useRef(shell)
  actions.current = shell
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  const english = language.startsWith('en')
  const entry = provider.entry.split('/').at(-1)!
  const src = `/__plugin-ui/${encodeURIComponent(provider.id)}/${encodeURIComponent(entry)}?v=${encodeURIComponent(provider.version)}`
  // shell 是父组件每次渲染都会新建的对象；只把里面真正会变化的布尔量放进
  // context 的依赖。否则用户点一下资源库别处、父组件重渲染，就会把新的
  // context 推给插件，PSD 查看器收到后重新解析整个文件。
  const previousAvailable = Boolean(shell.previous)
  const nextAvailable = Boolean(shell.next)
  const deleteAvailable = Boolean(shell.delete)
  const keyboardEnabled = shell.keyboardEnabled

  useLayoutEffect(() => {
    const update = () => {
      context.current = {
        pluginId: provider.id, pluginVersion: provider.version,
        file: { name: asset.fileName, extension: asset.extension, size: asset.byteSize },
        locale: language, theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light', tokens: readHostTokens(),
        shell: { previous: previousAvailable, next: nextAvailable, delete: deleteAvailable, keyboardEnabled },
      }
      bridge.current?.update()
    }
    update()
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] })
    return () => observer.disconnect()
  }, [provider.id, provider.version, asset.fileName, asset.extension, asset.byteSize, language, previousAvailable, nextAvailable, deleteAvailable, keyboardEnabled])

  useLayoutEffect(() => {
    setState('loading')
    const timer = setTimeout(() => setState('failed'), 15_000)
    const instance = createFilePreviewBridge({
      events: window, frame: () => frame.current?.contentWindow ?? null, context: () => context.current,
      invoke: (method, params, signal) => filePreviewApi.invoke(asset.originalUrl, provider, method, params, signal),
      copyText: text => navigator.clipboard.writeText(text),
      notify: (message, level) => { if (level === 'error') toast.error(message); else if (level === 'success') toast.success(message); else toast(message) },
      close: () => { if (actions.current.keyboardEnabled) close.current() },
      shellAction: action => {
        if (!actions.current.keyboardEnabled || !actions.current[action]) throw new Error('FILE_PREVIEW_ACTION_UNAVAILABLE')
        actions.current[action]()
      },
      ready: () => {
        clearTimeout(timer)
        setState('ready')
        // 预览打开后把键盘焦点交给插件界面：方向键切换文件、Ctrl+F 查找、Esc 关闭
        // 都由插件自己处理（宿主外壳不拦截这些键）。
        frame.current?.contentWindow?.focus()
      },
      invalidated: () => { clearTimeout(timer); setState('failed') },
    })
    bridge.current = instance
    return () => { clearTimeout(timer); instance.dispose(); bridge.current = null }
  }, [asset.originalUrl, provider.id, provider.version, attempt])

  useEffect(() => {
    // 焦点在外壳（标题栏按钮等）时，Ctrl/⌘+F 也要能打开插件自己的查找框：
    // 宿主把命令转发进去，插件决定查找框长什么样。焦点已在沙箱里时不经过这里。
    const handler = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f') return
      event.preventDefault()
      bridge.current?.find()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  return <div className="relative flex min-h-0 flex-1 flex-col">
    {state !== 'ready' && <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background text-sm text-muted-foreground" role="status">
      <p>{state === 'failed' ? (english ? 'Plugin interface could not be loaded.' : '插件查看界面加载失败。') : (english ? 'Loading plugin…' : '正在加载插件…')}</p>
      {state === 'failed' && <Button variant="outline" onClick={() => setAttempt(value => value + 1)}>{english ? 'Retry' : '重试'}</Button>}
    </div>}
    <iframe key={attempt} ref={frame} title={provider.name} src={src} sandbox="allow-scripts" referrerPolicy="no-referrer"
      onLoad={() => bridge.current?.loaded()} onError={() => setState('failed')}
      className="min-h-0 w-full flex-1 border-0 bg-transparent" />
  </div>
}
