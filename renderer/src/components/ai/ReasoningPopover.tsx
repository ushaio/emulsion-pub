import { useRef } from 'react'
import type { RefObject } from 'react'
import { Brain } from 'lucide-react'
import type { EditorAiReasoningEffort } from '@mo-gallery/ai-agent'
import { useLanguage } from '@/contexts/LanguageContext'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Slider } from '@/components/ui/slider'
import './ModelSettingsPopover.css'

type Reasoning = EditorAiReasoningEffort | 'default'
// 与共享协议一致：default 表示不额外指定（请求里省略该字段），其余三档原样下发。
// 数组顺序就是滑杆从左到右的档位顺序。
const efforts = ['default', 'low', 'medium', 'high'] as const satisfies readonly Reasoning[]

type ReasoningPopoverProps = {
  id: string
  anchorRef: RefObject<HTMLButtonElement | null>
  reasoning: Reasoning
  onChange: (value: Reasoning) => void
  onClose: (restoreFocus?: boolean) => void
}

/**
 * 思考强度的独立浮层：从模型设置里拆出来，挂在模型按钮右侧。
 * 选择方式与原来一致（滑杆 + 刻度），只是不再和 Agent / 模型挤在同一个面板里，
 * 因为外部 CLI Agent 也支持思考强度，它和「选哪个模型」是两件事。
 *
 * 定位、外点关闭、Escape 全部交给 Nova 的 Popover（虚拟锚点挂在输入区的思考强度按钮上），
 * 这里只保留业务内容与两处自有行为：打开时把焦点放到滑杆上、Escape 时把焦点还给触发按钮。
 */
export function ReasoningPopover(props: ReasoningPopoverProps) {
  const { locale } = useLanguage()
  const text = (zh: string, en: string) => locale === 'zh' ? zh : en
  const effortHostRef = useRef<HTMLDivElement>(null)
  const rowRef = useRef<HTMLButtonElement>(null)
  const closeRef = useRef(props.onClose)
  closeRef.current = props.onClose
  const effortIndex = Math.max(0, efforts.indexOf(props.reasoning))
  const effortLabel = props.reasoning === 'default' ? 'omit' : props.reasoning

  /**
   * Radix 的滑杆只有一个可聚焦的滑块（`role="slider"` 落在滑块上，不在根节点），
   * 所以焦点交给宿主里的那个滑块 —— 原来直接 focus 原生 range 的手感因此保留；
   * 万一取不到滑块（比如被禁用），退回落点在这一行上。
   */
  const focusEffort = () => {
    const host = effortHostRef.current
    const thumb = host?.querySelector<HTMLElement>('[role="slider"]')
      ?? host?.querySelector<HTMLElement>('[data-slot="slider-thumb"]')
    ;(thumb ?? rowRef.current)?.focus({ preventScroll: true })
  }

  return (
    <Popover open onOpenChange={next => { if (!next) closeRef.current(false) }}>
      {/* 触发按钮长在输入区里（跨组件），所以用虚拟锚点定位，不再手算 fixed 坐标。 */}
      <PopoverAnchor virtualRef={props.anchorRef} />
      <PopoverContent
        id={props.id}
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        role="dialog"
        aria-label={text('思考强度', 'Reasoning effort')}
        className="model-settings-popover z-[140] w-[360px] max-w-[calc(100vw-2rem)] gap-0"
        onEscapeKeyDown={() => closeRef.current(true)}
        onOpenAutoFocus={event => {
          // 浮层自己不当焦点落点，等输入框的外点监听先卸掉，再把焦点送进滑杆。
          event.preventDefault()
          requestAnimationFrame(() => focusEffort())
        }}
      >
        <Button ref={rowRef} type="button" variant="ghost" size="sm" className="model-settings-row"
          onClick={() => focusEffort()} aria-controls={`${props.id}-effort`}>
          <Brain aria-hidden="true" /><span id={`${props.id}-effort-label`}>{text('思考强度', 'Reasoning effort')}</span>
          <span className="model-settings-value">{effortLabel}</span>
        </Button>
        <div className="model-settings-effort">
          <div ref={effortHostRef} id={`${props.id}-effort`} className="mx-3.5 mt-2.5">
            <Slider min={0} max={efforts.length - 1} step={1} value={[effortIndex]}
              aria-label={text('思考强度', 'Reasoning effort')}
              aria-describedby={`${props.id}-effort-note`}
              onValueChange={values => props.onChange(efforts[values[0] ?? 0])} />
          </div>
          <div className="model-settings-ticks">
            {efforts.map((effort, index) => <Button key={effort} type="button" variant="ghost" size="sm"
              className="h-auto" aria-pressed={props.reasoning === effort}
              aria-label={`${text('思考强度', 'Reasoning effort')}: ${effort === 'default' ? 'omit' : effort}`}
              data-filled={index <= effortIndex || undefined} onClick={() => props.onChange(effort)}>
              <span aria-hidden="true" />{effort === 'default' ? 'omit' : effort}
            </Button>)}
          </div>
          <p id={`${props.id}-effort-note`} className="model-settings-note">{text('omit：不额外指定思考强度，使用模型或 CLI 自己的默认值。', 'omit: use the model or CLI default without specifying an effort.')}</p>
        </div>
      </PopoverContent>
    </Popover>
  )
}
