import { ConversationPanel } from '@/components/ai/ConversationPanel'
import { ResizeHandle, usePanelWidth } from '@/components/ui/ResizeHandle'
import { useZineChatCapability } from '@/lib/zine/ai/chat-capability'
import { usePreferences } from '@/store/preferences'

import './zine-assistant.css'

const ASSISTANT_MIN_WIDTH = 320
const ASSISTANT_MAX_WIDTH = 720
const ASSISTANT_DEFAULT_WIDTH = 400

interface ZineAiAssistantProps {
  onClose: () => void
  /** 编辑器工具栏预填的设计命令（如 /快速成刊）。 */
  initialCommand?: { id: number; text: string }
}

/**
 * 编辑器右栏的设计助手。
 *
 * 这里只剩「外壳」：面板宽度、边框、Z 层级与关闭入口；对话界面（会话列表、消息流、
 * 滚动、输入框、命令候选、重命名/删除）全部复用共享的 `ConversationPanel`，
 * zine 专属能力（直改 Agent、权限确认、设计命令、成刊、改动集撤销）由
 * `useZineChatCapability` 以能力对象注入 —— 与 AI 对话页用的是同一套对话组件。
 * 左缘可拖动调宽：拖宽后成刊卡里的方案与观察会自动多排一列（见 zine-assistant.css）。
 */
export function ZineAiAssistant({ onClose, initialCommand }: ZineAiAssistantProps) {
  const language = usePreferences(state => state.language)
  const storedWidth = usePreferences(state => state.zineAssistantWidth)
  const setAssistantWidth = usePreferences(state => state.setZineAssistantWidth)
  const zine = useZineChatCapability({ initialCommand, onClose })
  const resize = usePanelWidth({ stored: storedWidth, commit: setAssistantWidth, min: ASSISTANT_MIN_WIDTH, max: ASSISTANT_MAX_WIDTH })

  // 没有打开刊物时不渲染（能力 hook 内部已按 projectId 决定是否加载会话）。
  if (!zine) return null

  return (
    <aside
      data-zine-editor-control
      aria-label={language === 'zh' ? '设计助手' : 'Design assistant'}
      className="zine-assistant absolute inset-y-0 right-0 z-20 flex h-full min-h-0 max-w-full shrink-0 flex-col overflow-hidden border-l bg-card shadow-xl xl:static xl:shadow-none"
      style={{ width: `${resize.width}px`, borderColor: 'var(--border)' }}
    >
      {/*
        aside 在窄窗口是 absolute（自身即定位祖先），但 xl 及以上换成 static，
        绝对定位的手柄就会挂到编辑器那一层去。这里套一层 relative 承载手柄：
        不给 aside 直接加 `relative`，因为 Tailwind 的 `.relative` 排在 `.absolute`
        之后，会盖掉窄窗口的浮层定位。
      */}
      <div className="relative flex h-full min-h-0 flex-1 flex-col">
        <ResizeHandle
          edge="left"
          label={language === 'zh' ? '调整设计助手宽度' : 'Resize the design assistant'}
          min={ASSISTANT_MIN_WIDTH}
          max={ASSISTANT_MAX_WIDTH}
          defaultWidth={ASSISTANT_DEFAULT_WIDTH}
          {...resize}
        />
        <ConversationPanel runtime={zine.runtime} capability={zine.capability} />
      </div>
    </aside>
  )
}
