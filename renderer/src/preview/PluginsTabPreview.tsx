/**
 * 临时预览：把插件页签「头部行 + Node 运行环境」的三种状态摆在一起，便于人工核对版式与
 * 最小窗口宽度下的折行。容器宽度与主题属性都按真实设置页那一套来（插件页签没有 max-w-5xl
 * 限宽），但不触碰 Wails 绑定，所以 Node 状态是手写的、按钮是空实现。
 * 核对完成后本文件与 plugins-tab-preview.html 一起删除（与 MarketplaceCategoriesPreview 同规矩）。
 *
 * URL 参数：
 *   ?theme=dark|light
 *   &w=1024   模拟窗口宽度（默认 1024，即桌面端最小窗口；这一侧没有 max-w-5xl 限宽）
 *   &only=1   只渲染第 1 个场景
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Archive, CheckCircle2, CircleAlert, Cpu, Puzzle, RefreshCw, Search } from 'lucide-react'
import { Badge, Section, btnOutline } from '@/pages/settings/shared'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { usePreferences } from '@/store/preferences'
import { NodeRuntimePanel, type NodeRuntimeState } from '@/pages/settings/NodeRuntimeCard'
import '../index.css'

usePreferences.persist.setOptions({ name: 'mo-gallery-plugins-tab-preview' })
const params = new URLSearchParams(window.location.search)
usePreferences.setState({
  theme: params.get('theme') === 'dark' ? 'dark' : 'light',
})
const SIM_WIDTH = Number(params.get('w') || 1024)

/* 与 StorageTab 头部行逐字同构（复制而非复用：真实那一侧读的是组件状态）。 */
function HeaderRow({ view, dev }: { view: 'marketplace' | 'installed'; dev: boolean }) {
  const [current, setCurrent] = useState(view)
  const [query, setQuery] = useState('')
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <SegmentedTabs
        fill={false}
        ariaLabel="插件视图"
        value={current}
        onChange={setCurrent}

        options={[
          { value: 'marketplace', label: '插件市场' },
          { value: 'installed', label: '已安装 (2)' },
        ]}
      />
      {current === 'marketplace' ? (
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
          <label className="relative w-full max-w-64">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--muted-foreground)' }} />
            <Input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索插件" className="pl-8 pr-3 text-xs" />
          </label>
          <Button type="button" variant="outline" size="icon" className="shrink-0" title="刷新插件市场" aria-label="刷新插件市场">
            <RefreshCw size={15} />
          </Button>
        </div>
      ) : (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <Button type="button" variant="outline" size="default" className="h-9 shrink-0 gap-1.5 text-xs" title="导入经过签名校验的插件包">
            <Archive size={15} />导入插件包
          </Button>
          {dev && (
            <Button type="button" variant="outline" size="default" className="h-9 shrink-0 gap-1.5 text-xs" title="安装未打包的插件目录（仅开发构建）">
              <Puzzle size={15} />安装开发目录
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/* 改版前的版式（等价于 `git show HEAD:src/pages/settings/NodeRuntimeCard.tsx` 的 body，去掉
   绑定、状态写成 props）：只用来量「同一份信息以前占多少高度」，随预览一起删。 */
function LegacyNodeSection({ status }: { status: LegacyStatus }) {
  const SOURCES: Record<string, string> = { bundled: '应用内置运行时', electron: '应用自带的 Electron（内置 Node）', downloaded: '已下载的官方运行时', system: '系统已安装的 Node' }
  const sourceLabel = status.source ? SOURCES[status.source] || status.source : ''
  return (
    <Section
      title="Node 运行环境"
      description="插件与人脸识别共用的运行时。安装包不再内置它：优先使用应用自带或已下载的官方运行时，也可以直接使用系统安装的 Node。"
      action={status.available
        ? <Badge tone="green"><CheckCircle2 className="h-3 w-3" /> 已就绪</Badge>
        : <Badge tone="amber"><CircleAlert className="h-3 w-3" /> 未就绪</Badge>}>
      <div className="grid gap-1.5 text-xs" style={{ color: 'var(--muted-foreground)' }}>
        <div className="flex items-center gap-2">
          <Cpu className="h-3.5 w-3.5 shrink-0" />
          <span>{status.available ? `当前使用：${sourceLabel}${status.version ? ` · Node ${status.version}` : ''}` : '还没找到可用的 Node 运行时，插件与人脸识别都无法启动。'}</span>
        </div>
        <div className="pl-5">下载版本 Node 22.23.2（官方 nodejs.org，下载后校验 SHA-256），最低要求 Node 22.19.0。</div>
        {status.downloaded && <div className="pl-5">本地已下载：Node 22.23.2（可离线使用）。</div>}
        {status.systemNodeVersion && (
          <div className="pl-5">
            {status.systemNodeAcceptable
              ? `检测到系统 Node ${status.systemNodeVersion}，可用来兜底。`
              : `检测到系统 Node ${status.systemNodeVersion}，但版本低于最低要求。`}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {/* 这一段是改版前版式的复刻（只用于量高度），按钮仍按旧版尺寸 h-9 保留，避免影响对比结论 */}
        <Button type="button" size="default" className="h-9 text-xs">{status.downloaded ? '重新下载官方 Node' : '下载官方 Node 22.23.2'}</Button>
        <Label htmlFor="legacy-use-system-node" className={`${btnOutline} cursor-pointer select-none`}>
          <Checkbox id="legacy-use-system-node" checked={false} disabled aria-label="使用系统已安装的 Node" />
          使用系统已安装的 Node
        </Label>
      </div>
      <p className="text-[11px] leading-4" style={{ color: 'var(--muted-foreground)' }}>
        打开「使用系统已安装的 Node」后，插件与人脸识别会运行在系统 PATH 上的 Node（未经过官方哈希校验）。下载的官方运行时会校验 SHA-256，是更稳妥的选择。
      </p>
    </Section>
  )
}

interface LegacyStatus {
  available: boolean
  source?: string
  version?: string
  downloaded?: boolean
  systemNodeVersion?: string
  systemNodeAcceptable?: boolean
}

const noop = () => {}

function runtime(state: Partial<NodeRuntimeState>): NodeRuntimeState {
  return { status: null, loading: false, installing: false, saving: false, progress: null, install: noop, setAllowSystemNode: noop, ...state }
}

const SCENARIOS: Array<{ title: string; view: 'marketplace' | 'installed'; state: NodeRuntimeState; legacy?: LegacyStatus }> = [
  {
    title: '① 就绪（折叠：只有标题与一行状态）',
    view: 'marketplace',
    state: runtime({
      status: {
        available: true, source: 'downloaded', version: '22.23.2', downloaded: true, downloadedVersion: '22.23.2',
        recommendedVersion: '22.23.2', minimumVersion: '22.19.0', systemNodeVersion: '22.14.0', systemNodeAcceptable: false,
        allowSystemNode: false,
      } as never,
    }),
    legacy: { available: true, source: 'downloaded', version: '22.23.2', downloaded: true, systemNodeVersion: '22.14.0', systemNodeAcceptable: false },
  },
  {
    title: '② 未就绪（染色 + 主按钮 + 详情默认展开）',
    view: 'marketplace',
    state: runtime({
      status: {
        available: false, downloaded: false, recommendedVersion: '22.23.2', minimumVersion: '22.19.0',
        systemNodeVersion: '20.11.1', systemNodeAcceptable: false, allowSystemNode: false,
      } as never,
    }),
    legacy: { available: false, systemNodeVersion: '20.11.1', systemNodeAcceptable: false },
  },
  {
    title: '③ 下载中（进度条接在状态行下面）',
    view: 'installed',
    state: runtime({
      status: {
        available: false, downloaded: false, recommendedVersion: '22.23.2', minimumVersion: '22.19.0',
        allowSystemNode: false,
      } as never,
      installing: true,
      progress: { phase: 'downloading', received: 48 * 1024 * 1024, total: 118 * 1024 * 1024, percent: 41 },
    }),
  },
  {
    title: '④ 就绪 + 详情展开（系统 Node 开关 / 重新下载）',
    view: 'installed',
    state: runtime({
      status: {
        available: true, source: 'bundled', version: '22.23.2', downloaded: true, downloadedVersion: '22.23.2',
        recommendedVersion: '22.23.2', minimumVersion: '22.19.0', systemNodeVersion: '22.14.0', systemNodeAcceptable: true,
        allowSystemNode: true,
      } as never,
    }),
  },
]

function Preview() {
  const only = Number(params.get('only') || 0)
  const scenarios = only ? [SCENARIOS[only - 1]] : SCENARIOS
  return (
    <div className="desktop-settings-body min-h-screen" style={{ backgroundColor: 'var(--background)', color: 'var(--foreground)' }}>
      <div className="mx-auto flex flex-col gap-8 p-6" style={{ width: SIM_WIDTH }}>
        {scenarios.map((scenario, index) => (
          <div key={scenario.title} className="flex flex-col gap-3">
            <div className="text-[11px] font-medium uppercase tracking-[0.12em]" style={{ color: 'var(--muted-foreground)' }}>
              {scenario.title}
            </div>
            <div className="space-y-6" data-scenario={index + 1}>
              <HeaderRow view={scenario.view} dev />
              {scenario.legacy && <LegacyNodeSection status={scenario.legacy} />}
              <NodeRuntimePanel runtime={scenario.state} />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
