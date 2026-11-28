import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useState } from 'react'
import { Navigate, Route, Routes, useParams, useSearchParams } from 'react-router-dom'
import { Window } from '@wailsio/runtime'
import { AuthProvider } from '@/contexts/AuthContext'
import { OfficialAuthProvider } from '@/contexts/OfficialAuthContext'
import { DesktopWindowFrame } from '@/components/layout/DesktopWindowFrame'
import { PluginUiFrame } from '@/components/settings/PluginUiFrame'
import { PageHeader } from '@/components/layout/PageHeader'
import { Skeleton } from '@/components/admin/Skeleton'
import {
  DesktopStorageSourceForm,
  type PluginDescriptor,
  type StorageSource,
} from '@/pages/settings/StorageTab'
import { GetDesktopSystemPlugins, GetStorageSources } from '@/../bindings/mo-gallery-desktop/app'
import { definedRecord } from '@/lib/desktop/wails-contracts'
import { broadcastDataRevision } from '@/lib/cache/data-revision'

/**
 * 存储源表单独立窗口：在系统设置里点「新增来源」或某条来源的「编辑」时，
 * 表单（DesktopStorageSourceForm）直接在窗口中填写 —— 设置里只保留列表。
 * Go 侧按插件 id 保证单实例；重复触发时 SetURL 切换到新参数。
 *
 * 与主窗口共用同一个前端 bundle，main.tsx 依据 hash（#/source-form/<pluginId>）
 * 渲染这个根。保存 / 取消后关闭窗口，并通过 localStorage 广播让主窗口的
 * 来源列表重新加载（见 lib/cache/data-revision.ts 的跨窗口失效）。
 */
function SourceFormWindowBody() {
  const { pluginId = '' } = useParams()
  const [searchParams] = useSearchParams()
  const sourceId = searchParams.get('source') ?? ''

  const [plugin, setPlugin] = useState<PluginDescriptor | null>(null)
  const [source, setSource] = useState<StorageSource | null>(null)
  const [sourcesReady, setSourcesReady] = useState(!sourceId)
  // 插件界面自己上报的未保存状态；由标题区展示，不在窗口里另起一条状态行。
  const [dirty, setDirty] = useState(false)

  useEffect(() => {
    let active = true
    void GetDesktopSystemPlugins()
      .then((plugins) => {
        if (active) setPlugin(((plugins || []).find(item => item.id === pluginId) ?? null) as PluginDescriptor | null)
      })
      .catch(() => undefined)
    return () => { active = false }
  }, [pluginId])

  useEffect(() => {
    if (!sourceId) {
      setSource(null)
      setSourcesReady(true)
      return
    }
    setSourcesReady(false)
    let active = true
    void GetStorageSources()
      .then((result) => {
        if (!active) return
        const found = (result || []).find(item => item.id === sourceId) as StorageSource | undefined
        setSource(found ? {
          ...found,
          accessKey: found.accessKey ?? undefined,
          secretKey: found.secretKey ?? undefined,
          bucket: found.bucket ?? undefined,
          region: found.region ?? undefined,
          endpoint: found.endpoint ?? undefined,
          publicUrl: found.publicUrl ?? undefined,
          basePath: found.basePath ?? undefined,
          branch: found.branch ?? undefined,
          accessMethod: found.accessMethod ?? undefined,
          config: definedRecord(found.config),
        } : null)
      })
      .catch(() => { if (active) setSource(null) })
      .finally(() => { if (active) setSourcesReady(true) })
    return () => { active = false }
  }, [sourceId])

  const close = () => Window.Close()
  const handleSaved = () => {
    // 主窗口的来源列表 / 总览据此重新加载（本窗口随即关闭，不需要自己的 bump）
    broadcastDataRevision('storage-sources', 'overview')
    close()
  }
  // 插件自带的界面自己决定流程：保存后可能还要测连接，所以只广播失效、
  // 不关窗，收尾交给它显式 notify 的 ui.close。
  const handlePersisted = () => broadcastDataRevision('storage-sources', 'overview')

  const editing = Boolean(sourceId)
  const title = `${editing ? '编辑存储源' : '新增存储源'} · ${plugin?.name || pluginId}`
  // 插件声明了 ui@1 就用它自带的界面；否则继续走宿主按 configSchema 渲染的表单。
  const usesPluginUi = Boolean(plugin?.ui?.entry)

  // 这个窗口没有 AdminLayout / SettingsPage 那层实色区兜底。窗口底现在是 Solid
  // （不再有 DWM 亚克力），但 root 自己不铺底色时仍然只剩窗口的 BackgroundColour
  // （app_settings_window.go 的固定 RGB），跟应用主题对不上：应用夜间模式时整窗仍是
  // 那块深蓝底，宿主按 configSchema 渲染的表单与插件自带界面（PluginUiFrame 的
  // iframe，html/body 是 transparent）都会透在它上面。所以补一层 .desktop-settings-body
  // ——与系统设置右列同一个类，沿用 index.css 里那条铺 var(--background) 的规则。
  return (
    <div className="desktop-settings-body flex h-full flex-col">
      <PageHeader
        title={title}
        actions={usesPluginUi && dirty ? (
          <span className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>未保存的更改</span>
        ) : undefined}
      />
      <ScrollArea className="min-h-0 flex-1" contentClassName="p-6" scrollable={!usesPluginUi}>
        <div className={usesPluginUi ? 'mx-auto flex h-full w-full max-w-3xl flex-col' : 'mx-auto w-full max-w-2xl'}>
          {!plugin || !sourcesReady ? (
            <div className="space-y-3">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-2/3" />
            </div>
          ) : usesPluginUi ? (
            <PluginUiFrame
              plugin={plugin}
              source={source ?? undefined}
              onClose={close}
              onPersisted={handlePersisted}
              onDirtyChange={setDirty}
            />
          ) : (
            <DesktopStorageSourceForm
              plugin={plugin ?? undefined}
              source={source ?? undefined}
              onCancel={close}
              onSaved={handleSaved}
            />
          )}
        </div>
      </ScrollArea>
    </div>
  )
}

export default function SourceFormWindowApp() {
  return (
    // 标题栏（DesktopTitleBar）读取站点会话状态，与设置窗口一样需要认证 Provider
    <OfficialAuthProvider>
      <AuthProvider>
        <DesktopWindowFrame variant="plugins">
          {/* HashRouter 由 main.tsx 的窗口分流层统一提供 */}
          <Routes>
            <Route path="/source-form/:pluginId" element={<SourceFormWindowBody />} />
            <Route path="*" element={<Navigate to="/source-form/" replace />} />
          </Routes>
        </DesktopWindowFrame>
      </AuthProvider>
    </OfficialAuthProvider>
  )
}
