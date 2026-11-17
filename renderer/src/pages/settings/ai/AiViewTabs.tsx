// 系统设置 · AI：左栏的视图切换（模型源 / Agent / 提示词 / 搜索）。
//
// 为什么单独收成一个组件：这排分段控件原先在模型源、Agent、提示词、网络搜索四处
// 各抄了一份 options，改标签要改四处。收成唯一来源后，加/减视图只动这里。
//
// 标签一律压到 2–3 字（「模型源」在这里降级成「模型」，完整说法放 title）：
// 这排控件的职责是切换视图，不是解释视图；232px 宽的左栏也放不下全称。
//
// 「用量统计」不在这排控件里：它是设置导航里单独的一栏（tabs.ts 的 `ai-usage`），
// 因为账目和配置是两回事，塞进配置视图会被当成又一份要保存的设置。

import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import type { AiSettingsView } from './config'

export const AI_VIEW_OPTIONS: { value: AiSettingsView; label: string; title: string }[] = [
  { value: 'providers', label: '模型', title: '模型源' },
  { value: 'agents', label: 'Agent', title: 'Agent 配置' },
  { value: 'prompts', label: '提示词', title: '提示词管理' },
  { value: 'search', label: '搜索', title: '网络搜索' },
]

export function AiViewTabs({ view, onViewChange }: {
  view: AiSettingsView
  onViewChange: (view: AiSettingsView) => void
}) {
  return (
    <SegmentedTabs
      size="sm"
      ariaLabel="AI 视图"
      value={view}
      onChange={onViewChange}
      options={AI_VIEW_OPTIONS}
    />
  )
}
