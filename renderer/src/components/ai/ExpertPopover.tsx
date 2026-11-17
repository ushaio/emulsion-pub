/**
 * 专家选择浮层 —— 输入区附件按钮右侧那个入口。
 *
 * 「专家」与「Agent」是两个正交的概念，这里只负责**专家**：
 *   - 专家 = 谁来思考（人设 + 方法），对话中随时可切 —— 换专家只是换一种工作方式，
 *     不改变上下文作者身份；
 *   - Agent = 用什么执行（MO Agent / DSH / Claude Code / Codex / opencode），
 *     发出第一条消息后锁定。
 *
 * 所以这一层**没有**「选定后不可切换」的说明，也没有锁定态：那是 Agent 浮层的事。
 */
import { useRef } from 'react'
import type { RefObject } from 'react'
import { Check, Plus, Sparkles } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import type { AiExpertProfile } from '@/pages/settings/ai/config'
import './ModelSettingsPopover.css'

type ExpertPopoverProps = {
  id: string
  anchorRef: RefObject<HTMLButtonElement | null>
  experts: AiExpertProfile[]
  /** 当前选中的专家 id；空串表示「不使用专家」。 */
  expertId: string
  onSelect: (id: string) => void
  onClose: (restoreFocus?: boolean) => void
  /** 打开「更多专家」→ 专家广场：挑现成角色，装完就出现在这里。 */
  onOpenPlaza?: () => void
}

export function ExpertPopover(props: ExpertPopoverProps) {
  const { locale, t } = useLanguage()
  const text = (zh: string, en: string) => locale === 'zh' ? zh : en
  const closeRef = useRef(props.onClose)
  closeRef.current = props.onClose
  const currentRef = useRef<HTMLButtonElement>(null)

  return (
    <Popover open onOpenChange={next => { if (!next) closeRef.current(false) }}>
      <PopoverAnchor virtualRef={props.anchorRef} />
      <PopoverContent
        id={props.id}
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        role="dialog"
        aria-label={text('专家', 'Expert')}
        className="model-settings-popover z-[140] max-h-(--radix-popover-content-available-height) w-[300px] max-w-[calc(100vw-2rem)] gap-0"
        onEscapeKeyDown={() => closeRef.current(true)}
        onOpenAutoFocus={event => {
          event.preventDefault()
          requestAnimationFrame(() => currentRef.current?.focus({ preventScroll: true }))
        }}
      >
        <p className="model-settings-note">
          {text(
            '专家决定以什么身份和方法回答，随时可换。',
            'An expert sets how the assistant thinks — switch any time.',
          )}
        </p>

        {/* 「不使用专家」：留出回到裸模型的路，否则一旦选过就回不去。 */}
        <Button
          ref={!props.expertId ? currentRef : undefined}
          type="button"
          variant="ghost"
          size="sm"
          className="model-settings-option"
          aria-pressed={!props.expertId}
          onClick={() => { props.onSelect(''); closeRef.current(true) }}
        >
          <span className="min-w-0 flex-1">
            <span className="model-settings-name">{t('admin.ai_expert_none')}</span>
          </span>
          {!props.expertId && <Check aria-hidden="true" />}
        </Button>

        {props.experts.length === 0 && (
          <p className="model-settings-note" role="status">{text('还没有专家', 'No experts yet')}</p>
        )}

        {props.experts.map(expert => {
          const active = expert.id === props.expertId
          return (
            <Button
              key={expert.id}
              ref={active ? currentRef : undefined}
              type="button"
              variant="ghost"
              size="sm"
              className="model-settings-option"
              aria-pressed={active}
              title={expert.tagline || expert.system_prompt.slice(0, 120) || undefined}
              onClick={() => { props.onSelect(expert.id); closeRef.current(true) }}
            >
              <span className="min-w-0 flex-1">
                <span className="model-settings-name">{expert.name}</span>
                {expert.tagline && <span className="model-settings-option-sub">{expert.tagline}</span>}
              </span>
              {active && <Check aria-hidden="true" />}
            </Button>
          )
        })}

        {/* 「更多专家」：去专家广场挑现成角色。装进来的是专家，不会动 Agent 清单。 */}
        {props.onOpenPlaza && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="model-settings-option model-settings-more"
            onClick={() => props.onOpenPlaza?.()}
          >
            <Sparkles aria-hidden="true" />
            <span className="min-w-0 flex-1 text-left">{text('更多专家', 'More experts')}</span>
            <Plus aria-hidden="true" />
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}
