// 系统设置 · 模型配置：供应商类型的小图标
//
// 这里用各家的**官方品牌标志**（单色矢量），而不是 lucide 的通用图形：
//  - 品牌 logo 由 `components/icons/ProviderIcons.tsx` 提供（lucide 没有这些商标）；
//  - 颜色一律 `currentColor`，跟随正文 / 主题色，不写品牌 hex —— 深色主题下也看得清，
//    也不至于把某家的品牌色记错（火山引擎的蓝、OpenAI 的黑都容易被猜歪）；
//  - 「兼容 OpenAI API」就是 OpenAI 协议的通用入口，用 OpenAI 官方标志；
//    「OpenAI 官方」与它共用同一标志，区别只在默认接入点。

import type { ComponentType } from 'react'
import {
  BailianIcon,
  DeepSeekIcon,
  MoonshotIcon,
  OllamaIcon,
  OpenAIIcon,
  OpenRouterIcon,
  SiliconCloudIcon,
  VolcengineIcon,
  ZhipuIcon,
} from '@/components/icons/ProviderIcons'
import type { AiProviderIconKey } from './config'

const BRAND_ICONS: Record<AiProviderIconKey, ComponentType<{ size?: number }>> = {
  generic: OpenAIIcon,
  openai: OpenAIIcon,
  dashscope: BailianIcon,
  deepseek: DeepSeekIcon,
  zhipu: ZhipuIcon,
  moonshot: MoonshotIcon,
  siliconflow: SiliconCloudIcon,
  volcengine: VolcengineIcon,
  openrouter: OpenRouterIcon,
  ollama: OllamaIcon,
}

export function ProviderTypeIcon({ icon, size = 14 }: { icon: AiProviderIconKey; size?: number }) {
  const BrandIcon = BRAND_ICONS[icon] ?? OpenAIIcon
  return <BrandIcon size={size} />
}
