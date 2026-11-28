import { useRef } from 'react'
import type { RefObject } from 'react'
import { Check } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { agentBackendIcon } from './agent-backend'
import './ModelSettingsPopover.css'

/** Agent 选项：按名字列出与切换；`backend` 只用来选图标，不额外写一行来源说明。 */
export type AgentOption = {
  id: string
  name: string
  backend?: string
  external_kind?: string
}

type AgentPopoverProps = {
  id: string
  anchorRef: RefObject<HTMLButtonElement | null>
  agents: AgentOption[]
  agentId: string
  onSelect: (id: string) => void
  onClose: (restoreFocus?: boolean) => void
}

/**
 * Agent 选择浮层：入口是输入框底栏那枚 Agent chip。
 *
 * 它原本是模型设置浮层里的一个 Select，藏在一堆模型选项里，看不出「这一轮是谁在
 * 出手」；更关键的是切换没有代价——聊到一半换 Agent，前面的上下文其实已经不是同
 * 一个人写的了。现在入口独立，并且只有**还没发过言的新对话**能点开：一旦这个对话
 * 用某位 Agent 发了第一条消息，宿主就把它钉住，chip 变成只读展示。
 */
export function AgentPopover(props: AgentPopoverProps) {
  const { locale } = useLanguage()
  const text = (zh: string, en: string) => locale === 'zh' ? zh : en
  const closeRef = useRef(props.onClose)
  closeRef.current = props.onClose
  /** 当前选中项：打开时把焦点落在它上面，键盘进来就能直接换。 */
  const currentRef = useRef<HTMLButtonElement>(null)

  return (
    <Popover open onOpenChange={next => { if (!next) closeRef.current(false) }}>
      {/* 触发按钮长在输入区里（跨组件），用虚拟锚点定位。 */}
      <PopoverAnchor virtualRef={props.anchorRef} />
      <PopoverContent scrollable
        id={props.id}
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        role="dialog"
        aria-label={text('Agent 角色', 'Agent identity')}
        className="model-settings-popover z-[140] max-h-(--radix-popover-content-available-height) w-[300px] max-w-[calc(100vw-2rem)]" scrollContentClassName="gap-0"
        onEscapeKeyDown={() => closeRef.current(true)}
        onOpenAutoFocus={event => {
          event.preventDefault()
          requestAnimationFrame(() => currentRef.current?.focus({ preventScroll: true }))
        }}
      >
        <p className="model-settings-note">
          {text(
            '选定后本对话内无法再切换。',
            'Once selected, this conversation keeps that Agent.',
          )}
        </p>
        {props.agents.length === 0 && (
          <p className="model-settings-note" role="status">{text('没有可用的 Agent', 'No available Agent')}</p>
        )}
        {props.agents.map(agent => {
          const active = agent.id === props.agentId
          const BackendIcon = agentBackendIcon(agent.backend, agent.external_kind)
          return (
            <Button
              key={agent.id}
              ref={active ? currentRef : undefined}
              type="button"
              variant="ghost"
              size="sm"
              className="model-settings-option"
              aria-pressed={active}
              onClick={() => { props.onSelect(agent.id); closeRef.current(true) }}
            >
              <BackendIcon aria-hidden="true" />
              <span className="min-w-0 flex-1"><span className="model-settings-name">{agent.name}</span></span>
              {active && <Check aria-hidden="true" />}
            </Button>
          )
        })}
      </PopoverContent>
    </Popover>
  )
}
