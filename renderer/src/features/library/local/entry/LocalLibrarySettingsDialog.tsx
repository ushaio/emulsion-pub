// 资源库窗口 · 标题栏「选项」弹窗
//
// 内容就是系统设置里「资源库」分组的设置面板：外层直接复用系统设置的
// `SettingsPane`（左导航 / 右内容的左右结构）与 `SettingsTabBody`（按标签渲染正文），
// 分组目录也取同一份 `TAB_GROUPS` 里的「资源库」组，所以两边是同一套实现：
// 设置里改了面板、或往「资源库」组里加了标签，弹窗跟着一起变，不会分叉。

import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Settings, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { SettingsPane } from '@/pages/settings/SettingsPane'
import { SettingsTabBody } from '@/pages/settings/SettingsTabBody'
import { CONFIG_TABS, RESOURCE_LIBRARY_GROUP, settingsGroup, type Tab } from '@/pages/settings/tabs'
import { useSettingsNav } from '@/store/preferences'
import { settingsModalLayerZ } from '@/lib/ui/overlay-layers'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

interface Props {
  copy: LocalLibraryCopy
  onClose: () => void
}

export function LocalLibrarySettingsDialog({ copy, onClose }: Props) {
  const navigate = useNavigate()
  const setSettingsTab = useSettingsNav((state) => state.setTab)
  const group = settingsGroup(RESOURCE_LIBRARY_GROUP)
  // 选中标签是弹窗自己的状态，**不与设置页共用** ——
  // `useSettingsNav` 落在 localStorage 且跨窗口同步，弹窗借用它会把系统设置页
  // 当前选中的标签一起改掉（资源库窗口与设置页可能同时开着）。
  const [activeTab, setActiveTab] = useState<Tab | null>(null)

  if (!group || group.tabs.length === 0) return null

  const currentTab = activeTab && group.tabs.some(({ key }) => key === activeTab)
    ? activeTab
    : group.tabs[0].key

  // 组内标签就地切换；组外的（「本地资源库」里的「前往缓存清理」指向系统设置的「缓存」）
  // 关掉弹窗、带上目标标签跳到系统设置页 —— 那已经出了这个分组，弹窗里没有它的位置。
  const selectTab = (key: Tab) => {
    if (group.tabs.some(tabMeta => tabMeta.key === key)) {
      setActiveTab(key)
      return
    }
    onClose()
    setSettingsTab(key)
    navigate('/settings')
  }

  // 挂载点仍由 Nova Dialog 自己 portal 到 body（与原先手工 portal 同因：本组件挂在
  // `.desktop-window-body`（z-index: 0）里，遮罩必须跳出自建包含块才压得住标题栏）；
  // Escape 与点遮罩关闭也交回 Radix。z-index 保留 170，压在库升级弹窗（160）之上。
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      {/* 遮罩不挂 backdrop-filter：满视口模糊要求整屏先进离屏表面，面板里又挂着一整页
          设置卡片，二者叠加打开时就是一次掉帧。与「从资源库导入」那块弹窗同一条取舍。 */}
      <DialogContent
        showCloseButton={false}
        aria-labelledby="local-library-settings-title"
        // 与系统设置同一套面板，也同一套层级接力：里面打开的确认框 / 下拉要能压在 170 之上。
        layerZ={settingsModalLayerZ}
        className="z-[170] flex h-[min(760px,calc(100vh-64px))] w-full sm:max-w-5xl flex-col gap-0 overflow-hidden rounded-xl border bg-background p-0"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex shrink-0 items-center gap-3 border-b p-4" style={{ borderColor: 'var(--border)' }}>
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary">
            <Settings size={17} />
          </span>
          <DialogTitle id="local-library-settings-title" className="min-w-0 flex-1 font-sans text-sm font-semibold">{copy.settings}</DialogTitle>
          <DialogClose asChild>
            <Button variant="ghost" size="icon-sm" aria-label={copy.settings}><X size={15} /></Button>
          </DialogClose>
        </div>
        {/* 左右结构与系统设置一致：左栏是「资源库」分组（当前只有「本地资源库」一项），
            右栏是该标签的面板。滚动由 SettingsTabBody / 各面板自己处理。 */}
        <SettingsPane
          groups={[group]}
          activeTab={currentTab}
          onSelectTab={selectTab}
          ariaLabel={copy.settings}
        >
          <SettingsTabBody
            tab={currentTab}
            onSelectTab={selectTab}
            // 弹窗不拉云端 settings：当前「资源库」分组里没有 CONFIG_TABS，
            // 传空对象无影响；若以后往这组里放 site / comments 这类标签，
            // 弹窗必须自己也取一份 config，否则只会一直显示骨架。
            config={{}}
            updateConfig={() => {}}
            configReady={!CONFIG_TABS.has(currentTab)}
          />
        </SettingsPane>
      </DialogContent>
    </Dialog>
  )
}
