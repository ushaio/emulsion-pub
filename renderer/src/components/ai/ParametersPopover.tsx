import { useRef } from 'react'
import type { RefObject } from 'react'
import { Image as ImageIcon, Sparkles } from 'lucide-react'
import type { OfficialAiSkill } from '@/lib/official/ai'
import { useLanguage } from '@/contexts/LanguageContext'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import './ModelSettingsPopover.css'
import './ParametersPopover.css'

type ParametersPopoverProps = {
  id: string
  anchorRef: RefObject<HTMLButtonElement | null>
  imageSize?: string
  onImageSizeChange?: (value: string) => void
  skills?: OfficialAiSkill[]
  skillId?: string
  onSkillChange?: (id: string) => void
  onClose: (restoreFocus?: boolean) => void
}

/**
 * 生图参数的独立浮层：和模型设置一样挂在触发按钮旁边，不再把行内面板撑在输入框下方
 * （行内面板会把输入框往上顶，还会让候选列表的光标位置跳一下）。下拉框统一用桌面端的
 * `SelectDropdown`，与模型 / 存储源那些选择器同款。
 *
 * 定位、点外关闭、Escape 走 Radix `Popover`（`PopoverAnchor` 虚拟锚点贴住触发按钮），
 * 原先手写的 ResizeObserver 摆位与全局监听全部删掉。
 */
export function ParametersPopover(props: ParametersPopoverProps) {
  const { locale } = useLanguage()
  const text = (zh: string, en: string) => locale === 'zh' ? zh : en
  const panelRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(props.onClose)
  closeRef.current = props.onClose
  // Escape 与「点外关闭」都要回调 onClose，但只有前者要把焦点还回输入框，这里记一笔来源。
  const escapeRef = useRef(false)
  const { anchorRef } = props

  return (
    <Popover
      open
      onOpenChange={next => {
        if (next) return
        closeRef.current(escapeRef.current)
        escapeRef.current = false
      }}
    >
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent scrollable
        ref={panelRef}
        id={props.id}
        role="dialog"
        aria-label={text('生成参数', 'Generation options')}
        tabIndex={-1}
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        // 外壳沿用 `.model-settings-popover`（含 z-index: 140），这里只补宽度与可用高度
        className="model-settings-popover parameters-popover z-[140] max-h-(--radix-popover-content-available-height) w-[320px] max-w-(--radix-popover-content-available-width)"
        onOpenAutoFocus={event => {
          // 焦点落在容器而不是下拉上：下拉一展开就会抢走 Escape / 方向键（与模型设置同样的时序）。
          event.preventDefault()
          requestAnimationFrame(() => panelRef.current?.focus({ preventScroll: true }))
        }}
        onEscapeKeyDown={event => {
          // 内部下拉展开时先让它自己收起来，浮层保持打开（Escape 逐层退出）。
          if (panelRef.current?.querySelector('[role="listbox"]')) {
            event.preventDefault()
            return
          }
          escapeRef.current = true
        }}
        onCloseAutoFocus={event => event.preventDefault()}
      >
        <div className="model-settings-row">
          <ImageIcon size={16} aria-hidden="true" /><span>{text('图片尺寸', 'Image size')}</span>
          <SelectDropdown className="parameters-select min-w-0 flex-1" value={props.imageSize ?? 'auto'}
            options={[
              { value: 'auto', label: text('自动', 'Auto') },
              { value: '1024x1024', label: '1:1 · 1024 × 1024' },
              { value: '1024x1792', label: '9:16 · 1024 × 1792' },
              { value: '1792x1024', label: '16:9 · 1792 × 1024' },
            ]} ariaLabel={text('图片尺寸', 'Image size')}
            onChange={value => props.onImageSizeChange?.(typeof value === 'string' ? value : value[0] ?? 'auto')} />
        </div>
        {(props.skills ?? []).length > 0 && <div className="model-settings-row">
          <Sparkles size={16} aria-hidden="true" /><span>{text('官方 Skill 模板', 'Official skill template')}</span>
          <SelectDropdown className="parameters-select min-w-0 flex-1" value={props.skillId ?? ''}
            options={(props.skills ?? []).map(skill => ({ value: skill.id, label: skill.name }))} placeholder={text('不添加模板', 'No template')}
            clearLabel={text('不添加模板', 'No template')} ariaLabel={text('官方 Skill 模板', 'Official skill template')}
            onChange={value => props.onSkillChange?.(typeof value === 'string' ? value : value[0] ?? '')} />
        </div>}
        <p className="model-settings-note">{text('只影响本次生图请求，不改动模型设置。', 'Applies to this image request only; model settings are unchanged.')}</p>
      </PopoverContent>
    </Popover>
  )
}
