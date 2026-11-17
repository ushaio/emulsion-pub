import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ClipboardEventHandler, KeyboardEventHandler, ReactNode, RefObject } from 'react'
import { toast } from 'sonner'
import { ArrowUp, Bot, Brain, ChevronDown, Image as ImageIcon, Loader2, Lock, MessageSquare, Paperclip, Quote, Settings2, Sparkles, Square, UserRound, X } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import type { EditorAiReasoningEffort } from '@mo-gallery/ai-agent'
import type { AttachedImage } from '@/lib/ai-assistant/chat/types'
import type { AgentMentionCandidate } from '@/lib/agent/composer-mentions'
import type { OfficialAiSkill } from '@/lib/official/ai'
import {
  PLACEHOLDER_TEXT_ATTR,
  SKILL_CHIP_ATTR,
  clearEmptyEditable,
  insertPlainText,
  readCaretOffset,
  readChipOffset,
  readEditableText,
  replaceTextWithMention,
  renderEditableContent,
  setPlaceholderText,
  writeCaretOffset,
} from '@/lib/ai-assistant/chat/composer-editable'
import type { ComposerInputHandle } from '@/lib/ai-assistant/chat/composer-editable'
import {
  formatCompactTokenCount,
  formatGenerationDuration,
  formatTokenCount,
  type AiSessionUsageSummary,
} from '@/lib/ai-assistant/chat/utils'
import { MAX_ATTACHED_IMAGES, MAX_IMAGE_SIZE } from '@/lib/ai-assistant/chat/constants'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useNavigate } from 'react-router-dom'
import { useSettingsNav } from '@/store/preferences'
import { ModelSettingsPopover, type ModelSettingsModelOption } from './ModelSettingsPopover'
import { AgentPopover, type AgentOption } from './AgentPopover'
import { AgentPlazaDialog } from './AgentPlazaDialog'
import { ExpertPopover } from './ExpertPopover'
import type { AiExpertProfile } from '@/pages/settings/ai/config'
import { ReasoningPopover } from './ReasoningPopover'
import { ParametersPopover } from './ParametersPopover'
import './AssistantComposer.css'

/** 斜杠命令候选（zine 的设计命令、后续宿主的其它命令）。 */
export type ComposerCommand = {
  id: string
  /** 插进输入框的文本（如 `/快速成刊 `）。 */
  text: string
  description: string
}

export type AssistantComposerProps = {
  input: string
  /**
   * 输入区是 contenteditable，不是 textarea：宿主要读光标、改文字都走这组方法。
   * （`el()` 只给需要量尺寸的宿主用。）
   */
  inputRef: RefObject<ComposerInputHandle | null>
  /** 每次输入把当前文本与光标位置一起交出去 —— 宿主靠光标位置算 `@` 提及的范围。 */
  onChange: (text: string, caret: number) => void
  onKeyDown: KeyboardEventHandler<HTMLElement>
  onPaste: ClipboardEventHandler<HTMLElement>
  onSelectText: (text: string, caret: number) => void
  /** 附件能力：不传即表示该宿主不接收图片（按钮与拖放一并隐藏）。 */
  onFiles?: (files: File[]) => void
  busy: boolean
  /** Text stays editable during a run; hosts may explicitly lock unsafe editor flows. */
  textDisabled?: boolean
  context?: ReactNode
  recovery?: ReactNode
  modelSelectable?: boolean
  sending: boolean
  loadingConversation: boolean
  loadingImages: boolean
  attachmentError: string | undefined
  canSend: boolean
  onSend: () => void
  onStop: () => void
  conversationKey: string | null
  quote: string | undefined
  onRemoveQuote: () => void
  images: AttachedImage[]
  onRemoveImage: (id: string) => void
  /**
   * 生图能力：不传 `onModeChange` 表示该宿主只有聊天（模式开关、图片参数、
   * Agent 路由里的生图项一并隐藏）。能力决定「有没有」，不决定「长什么样」。
   */
  imageMode?: boolean
  onModeChange?: (imageMode: boolean) => void
  models: ModelSettingsModelOption[]
  modelId: string
  modelLabel: string
  /**
   * 未裁剪的完整模型名，只给模型浮层用：按钮宽度上限 17rem，长串会被 `truncate` 截成
   * 看不出模型名的样子，所以按钮只显示模型名（`modelLabel`），浮层里空间够，显示全名。
   */
  modelLabelFull?: string
  modelOverride: boolean
  agentName: string | undefined
  /** Agent 清单，供底栏 Agent 浮层按名字列出与切换。 */
  agents: AgentOption[]
  agentId: string
  onAgentSelect: (id: string) => void
  /**
   * 该对话已经用某位 Agent 说过话了：底栏的 Agent chip 变成只读展示。
   * 换人等于换掉前面那串回答的作者，所以只允许在还没发过言的新对话里换。
   */
  agentLocked?: boolean
  /**
   * 专家（人设与方法）。与 Agent 正交：专家随时可切，不随对话锁定。
   * 不传表示该宿主没有专家概念（浮窗 / 纸刊），入口一并隐藏。
   */
  experts?: AiExpertProfile[]
  /** 当前选中的专家 id；空串表示不使用专家。 */
  expertId?: string
  onExpertSelect?: (id: string) => void
  onModelSelect: (id: string) => void
  onResetRoute?: () => void
  /** 打开模型面板时的回调：宿主据此按需拉取外部 CLI 自己的模型清单（不必一进页面就拉）。 */
  onModelPanelOpen?: () => void
  /** 当前思考强度；不接思考控制的宿主（浮窗 / 纸刊）可不传，控件随 onReasoningChange 一起消失。 */
  reasoning?: EditorAiReasoningEffort | 'default'
  onReasoningChange?: (value: EditorAiReasoningEffort | 'default') => void
  imageSize?: string
  onImageSizeChange?: (value: string) => void
  skills?: OfficialAiSkill[]
  skillId?: string
  onSkillChange?: (id: string) => void
  mentionOpen: boolean
  mentionCandidates: AgentMentionCandidate[]
  mentionIndex: number
  onMentionSelect: (candidate: AgentMentionCandidate) => void
  onDismissMention: () => void
  /**
   * 正文里哪些片段是「命令式文本」（`/skill`、`@mcp:id`、`@文章:标题`）。
   * 传了就把这些片段画成标签；不传时输入框行为与现在完全一致。
   */
  mentionTokens?: readonly string[]
  /** 斜杠命令候选：不传（默认）时输入框行为与现在完全一致。 */
  commands?: ComposerCommand[]
  commandsOpen?: boolean
  commandIndex?: number
  onCommandIndexChange?: (index: number) => void
  onCommandSelect?: (command: ComposerCommand) => void
  onCommandDismiss?: () => void
  /**
   * 输入框里已经是完整命令（含参数）时，Enter 交给宿主的发送逻辑，
   * 不拿去做候选补全 —— zine 的 `/快速成刊 主题` 因此可以直接回车执行。
   */
  onCommandEnterCommit?: boolean
  /**
   * 本会话的用量汇总（见 `summarizeSessionUsage`）：输入框下方状态行显示
   * 累计 token、缓存命中率与平均输出速度。不传表示该宿主不显示这一行。
   */
  sessionUsage?: AiSessionUsageSummary
}

/** Controlled draft and request callbacks; only transient presentation state lives here. */
export function AssistantComposer(props: AssistantComposerProps) {
  const { locale, t } = useLanguage()
  // 「前往设置」落到主窗口内的设置页，并切到模型配置标签（这里缺的是模型）
  const navigate = useNavigate()
  const setSettingsTab = useSettingsNav((state) => state.setTab)
  const text = (zh: string, en: string) => locale === 'zh' ? zh : en
  const [panel, setPanel] = useState<'parameters' | 'model' | 'reasoning' | 'agent' | 'expert' | null>(null)
  /** 智能体广场弹窗（Agent 浮层里「更多」的出口）。 */
  const [plazaOpen, setPlazaOpen] = useState(false)
  const [dragging, setDragging] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const modelButtonRef = useRef<HTMLButtonElement>(null)
  /** Agent chip 的锚点：浮层挂在它上面，不另算坐标。 */
  const agentButtonRef = useRef<HTMLButtonElement>(null)
  /** 专家入口的锚点（附件按钮右侧）。 */
  const expertButtonRef = useRef<HTMLButtonElement>(null)
  const editableRef = useRef<HTMLDivElement>(null)
  /**
   * 标签左侧的字数与「最后一次见到的光标位置」。前者用来把标签放回原处，
   * 后者用来在用户从参数浮层挑完技能时，把标签插在他刚才停的地方 —— 浮层一开焦点
   * 就离开输入区，Selection 已经读不到了，只能靠这枚缓存。
   */
  const chipOffsetRef = useRef(0)
  const lastCaretRef = useRef(0)
  /** 输入法组合期间别去重建那棵子树，否则拼音会被打断。 */
  const composingRef = useRef(false)
  const reasoningButtonRef = useRef<HTMLButtonElement>(null)
  const parameterButtonRef = useRef<HTMLButtonElement>(null)
  const dismissMentionRef = useRef(props.onDismissMention)
  dismissMentionRef.current = props.onDismissMention
  const id = useId()
  const locked = props.busy || props.loadingImages
  const textLocked = props.textDisabled ?? (props.loadingConversation || (props.busy && !props.sending) || props.loadingImages)
  const imageMode = Boolean(props.imageMode)
  const commandList = props.commands ?? []
  const commandsVisible = Boolean(props.commandsOpen && commandList.length > 0 && !panel && !textLocked)
  const commandIndex = Math.min(props.commandIndex ?? 0, Math.max(0, commandList.length - 1))
  const mentionVisible = props.mentionOpen && !panel && !textLocked
  const mentionIndex = Math.min(props.mentionIndex, Math.max(0, props.mentionCandidates.length - 1))

  const focusInput = () => {
    setPanel(null)
    dismissMentionRef.current()
    requestAnimationFrame(() => props.inputRef.current?.focus({ preventScroll: true }))
  }

  /**
   * 选中的官方技能是一枚真实的 DOM 节点（`contenteditable="false"`），夹在正文里跟着文字
   * 一起换行 —— 想让它出现在句子中间，输入区就不能是 textarea。标签本身不贡献任何字符，
   * 技能提示词仍然只在发送时由宿主拼进请求。
   */
  const activeSkill = imageMode ? props.skills?.find(skill => skill.id === props.skillId) : undefined
  const placeholder = props.sending ? text('写下一条消息，回复完成后再发送…', 'Draft the next message; send when this reply finishes…') : imageMode
    ? text('描述你想创作的画面，或添加参考图片…', 'Describe an image to create, or add a reference…')
    : t('admin.ai_input_placeholder')
  const lastAttachmentErrorRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (props.attachmentError && props.attachmentError !== lastAttachmentErrorRef.current) toast.error(props.attachmentError)
    lastAttachmentErrorRef.current = props.attachmentError
  }, [props.attachmentError])
  const removeSkillRef = useRef<() => void>(() => {})
  removeSkillRef.current = () => { props.onSkillChange?.(''); focusInput() }

  const drawContent = (value: string) => {
    const root = editableRef.current
    if (!root) return
    renderEditableContent(root, {
      text: value,
      chip: activeSkill
        ? { id: activeSkill.id, label: activeSkill.name, title: activeSkill.description || activeSkill.name }
        : null,
      chipOffset: chipOffsetRef.current,
      placeholder,
      removeLabel: text('移除技能', 'Remove skill'),
      onRemoveChip: () => removeSkillRef.current(),
      mentions: props.mentionTokens ?? [],
    })
  }

  // 外部写入（模板、切会话、出图后的清空）之后把 DOM 拉回与 props.input 一致。
  // 用户自己打字时两者本来就相等，所以这里不会动手 —— 一旦重建就会踩掉 IME 组合态和光标。
  useLayoutEffect(() => {
    const root = editableRef.current
    if (!root || composingRef.current) return
    const chipIdInDom = root.querySelector(`[${SKILL_CHIP_ATTR}]`)?.getAttribute(SKILL_CHIP_ATTR) ?? null
    const chipId = activeSkill?.id ?? null
    // 占位提示挂在属性上：挂载后第一帧文本与标签都「一致」，只比这两项会漏掉它。
    const wantPlaceholder = props.input === ''
    const hasPlaceholder = root.hasAttribute(PLACEHOLDER_TEXT_ATTR)
    if (readEditableText(root) === props.input && chipIdInDom === chipId && hasPlaceholder === wantPlaceholder) return
    const caret = readCaretOffset(root)
    // 从无到有装上标签时落在用户上次停留的位置，而不是永远插在开头。
    if (chipId && !chipIdInDom) chipOffsetRef.current = Math.min(lastCaretRef.current, props.input.length)
    if (!chipId) chipOffsetRef.current = 0
    drawContent(props.input)
    if (caret !== null) writeCaretOffset(root, Math.min(caret, props.input.length))
  }, [props.input, activeSkill])

  // 宿主拿到的那枚 ref 就是这组方法：有的宿主只需要 focus()，有的要把 @ 提及补进正文。
  useLayoutEffect(() => {
    props.inputRef.current = {
      focus: options => editableRef.current?.focus(options),
      getText: () => {
        const root = editableRef.current
        return root ? readEditableText(root) : ''
      },
      setText: value => {
        drawContent(value)
        if (editableRef.current) writeCaretOffset(editableRef.current, value.length)
      },
      getCaret: () => {
        const root = editableRef.current
        return root ? readCaretOffset(root) : null
      },
      setCaret: offset => {
        const root = editableRef.current
        if (!root) return
        if (document.activeElement !== root) root.focus({ preventScroll: true })
        writeCaretOffset(root, offset)
      },
      // 选中候选后把 `@`/`/` 那段换成标签：只动那一段，别的节点（含 IME 组合态）不动。
      insertMention: (token, range) => {
        const root = editableRef.current
        if (!root) return
        replaceTextWithMention(root, token, range)
        if (document.activeElement !== root) root.focus({ preventScroll: true })
        emitChange()
      },
    }
    return () => { props.inputRef.current = null }
  })

  /** 输入区的每一次变化都走这里：先修好 DOM（摘占位提示、清被杀掉的标签），再把文本与光标交给宿主。 */
  const emitChange = () => {
    const root = editableRef.current
    if (!root) return
    // 退格把标签整个删掉时，选中状态也得跟着清 —— 否则发送时还会默默拼上这段提示词。
    if (props.skillId && !root.querySelector(`[${SKILL_CHIP_ATTR}]`)) props.onSkillChange?.('')
    chipOffsetRef.current = readChipOffset(root) ?? 0
    const text = readEditableText(root)
    // 退格删光后残留的 <br> 会把占位提示顶到第二行，先清干净再算光标。
    // IME 组合态里不动 DOM —— 组合中的缓冲区一旦被清掉，候选词就断了。
    if (!composingRef.current) clearEmptyEditable(root)
    const caret = readCaretOffset(root) ?? 0
    lastCaretRef.current = caret
    setPlaceholderText(root, text, placeholder)
    setPanel(null)
    props.onChange(text, caret)
  }

  const emitSelect = () => {
    const root = editableRef.current
    if (!root) return
    const caret = readCaretOffset(root) ?? 0
    lastCaretRef.current = caret
    props.onSelectText(readEditableText(root), caret)
  }

  useEffect(() => {
    setPanel(null)
    setDragging(false)
  }, [imageMode, props.conversationKey, locked])

  // 命令候选跟随输入变化重算，宿主传新候选时把高亮拉回第一项。
  useEffect(() => {
    if (!commandsVisible) return
    props.onCommandIndexChange?.(0)
    // 只在候选集合本身变化时重置，输入框每一次按键不必触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commandList.length, commandsVisible])

  // 候选列表在窄栏里向上弹，滚到高亮项即可（不动外层滚动容器）。
  useEffect(() => {
    if (!commandsVisible) return
    const option = document.getElementById(`${id}-command-${commandIndex}`)
    const list = option?.parentElement
    if (!option || !list) return
    const optionRect = option.getBoundingClientRect()
    const listRect = list.getBoundingClientRect()
    if (optionRect.top < listRect.top) list.scrollTop -= listRect.top - optionRect.top
    else if (optionRect.bottom > listRect.bottom) list.scrollTop += optionRect.bottom - listRect.bottom
  }, [commandIndex, commandsVisible, id])

  /** 命令候选占位时优先消费方向键 / Tab / Esc，其余按键照旧。 */
  const handleCommandKeyDown = (event: React.KeyboardEvent<HTMLElement>): boolean => {
    if (!commandsVisible || !props.onCommandSelect) return false
    if (event.key === 'Escape') { event.preventDefault(); props.onCommandDismiss?.(); return true }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const direction = event.key === 'ArrowDown' ? 1 : -1
      props.onCommandIndexChange?.((commandIndex + direction + commandList.length) % commandList.length)
      return true
    }
    const enterCommits = event.key === 'Enter' && !event.shiftKey && props.onCommandEnterCommit
    if ((event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !enterCommits)) && commandList[commandIndex]) {
      event.preventDefault()
      props.onCommandSelect(commandList[commandIndex]!)
      return true
    }
    return false
  }

  const closeModel = useCallback((restoreFocus = false) => {
    setPanel(null)
    if (restoreFocus) modelButtonRef.current?.focus({ preventScroll: true })
  }, [])

  const closeExpert = useCallback((restoreFocus = false) => {
    setPanel(null)
    if (restoreFocus) expertButtonRef.current?.focus({ preventScroll: true })
  }, [])

  const closeReasoning = useCallback((restoreFocus = false) => {
    setPanel(null)
    if (restoreFocus) reasoningButtonRef.current?.focus({ preventScroll: true })
  }, [])

  const closeParameters = useCallback((restoreFocus = false) => {
    setPanel(null)
    if (restoreFocus) parameterButtonRef.current?.focus({ preventScroll: true })
  }, [])

  const closeAgent = useCallback((restoreFocus = false) => {
    setPanel(null)
    if (restoreFocus) agentButtonRef.current?.focus({ preventScroll: true })
  }, [])

  /**
   * 「更多」→ 智能体广场弹窗。它是模态的：广场面板里要读真实配置、写 AiConfig，
   * 浮在输入框旁边的小浮层装不下这些卡片，也不该在用户挑角色时被输入区的点按打断。
   * 打开时先收起 Agent 浮层（两者不叠着显示），关掉后焦点回到 Agent 入口。
   */
  const openAgentPlaza = useCallback(() => {
    setPanel(null)
    setPlazaOpen(true)
  }, [])

  useEffect(() => {
    // 只剩输入框候选列表还挂在文档上：模型 / 思考强度 / 参数都是自己的浮层，各自处理外点与 Escape。
    if (!mentionVisible) return
    const close = (restore: boolean) => {
      setPanel(null)
      dismissMentionRef.current()
      if (restore) props.inputRef.current?.focus({ preventScroll: true })
    }
    const pointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        close(false)
        // Do not steal focus from an outside control; restore only when clicking non-focusable space.
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) props.inputRef.current?.focus({ preventScroll: true })
        })
      }
    }
    const focusIn = (event: FocusEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close(false)
    }
    const keyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true) }
    }
    document.addEventListener('pointerdown', pointerDown)
    document.addEventListener('focusin', focusIn)
    document.addEventListener('keydown', keyDown)
    return () => {
      document.removeEventListener('pointerdown', pointerDown)
      document.removeEventListener('focusin', focusIn)
      document.removeEventListener('keydown', keyDown)
    }
  }, [mentionVisible, props.inputRef])

  useEffect(() => {
    if (!mentionVisible) return
    // scrollIntoView 会连带滚动 overflow-hidden 的祖先（整个工作区上移），只滚候选列表自身。
    const option = document.getElementById(`${id}-option-${mentionIndex}`)
    const list = option?.parentElement
    if (!option || !list) return
    const optionRect = option.getBoundingClientRect()
    const listRect = list.getBoundingClientRect()
    if (optionRect.top < listRect.top) list.scrollTop -= listRect.top - optionRect.top
    else if (optionRect.bottom > listRect.bottom) list.scrollTop += optionRect.bottom - listRect.bottom
  }, [id, mentionIndex, mentionVisible])

  const openPanel = (next: 'parameters' | 'model' | 'reasoning' | 'agent' | 'expert') => {
    dismissMentionRef.current()
    // 模型清单可能很大（codex 的 `debug models` 一次六百多 KB），只在真正要挑模型时让宿主去拉。
    if (next === 'model') props.onModelPanelOpen?.()
    setPanel(current => current === next ? null : next)
  }
  // 界面上的思考强度：default 在请求里就是不发送该字段，这里沿用模型设置里的 omit 写法。
  // reasoning 变为可选后，接了思考控制的宿主必传；这里兜底成 default 只为类型完整。
  const reasoningLabel = !props.reasoning || props.reasoning === 'default' ? 'omit' : props.reasoning
  // 底栏按钮上显示当前档位（默认 / 低 / 中 / 高），而不是一个泛称：
  // 它开的是思考强度浮层，按钮写着「设置」既不对题、也看不出现在是哪一档。
  const reasoningChipLabel = props.reasoning === 'low' ? t('admin.ai_reasoning_low')
    : props.reasoning === 'medium' ? t('admin.ai_reasoning_medium')
      : props.reasoning === 'high' ? t('admin.ai_reasoning_high')
        : t('admin.ai_reasoning_default')
  // 状态行只讲「模型怎么来的」：Agent 名字已经由底栏的 chip 常显，不必再说一遍。
  const route = props.modelOverride
    ? text('手动覆盖 · 保留角色', 'Manual override · identity retained')
    : text('跟随 Agent / 默认', 'Follow Agent / defaults')
  const agentLabel = props.agentName?.trim() || text('选择 Agent', 'Choose Agent')
  // 专家入口的文案：选中的专家名，未选时用「专家」这个词本身当占位。
  const selectedExpert = props.experts?.find(expert => expert.id === props.expertId)
  const expertLabel = selectedExpert?.name?.trim() || t('admin.ai_expert')

  // 状态行的用量片段：只有真跑过回答（有 usage）才出现，避免新会话里挂一串 0。
  const sessionUsage = props.sessionUsage
  const showSessionUsage = Boolean(sessionUsage && sessionUsage.turns > 0)
  const cacheHitLabel = !sessionUsage || sessionUsage.cacheHitRate === null
    ? '—'
    : `${Math.round(sessionUsage.cacheHitRate * 100)}%`
  const speedLabel = !sessionUsage || sessionUsage.tokensPerSecond === null
    ? '—'
    : sessionUsage.tokensPerSecond.toFixed(1)
  // 明细放 title：状态行只放得下三个数，输入 / 输出 / 缓存 / 耗时的拆分留给悬停。
  const sessionUsageTitle = showSessionUsage && sessionUsage
    ? [
      text(`本会话 ${sessionUsage.turns} 轮`, `${sessionUsage.turns} turns`),
      `${text('输入', 'in')} ${formatTokenCount(sessionUsage.inputTokens)}`,
      `${text('输出', 'out')} ${formatTokenCount(sessionUsage.outputTokens)}`,
      `${text('缓存读取', 'cache read')} ${formatTokenCount(sessionUsage.cacheReadTokens)}`,
      `${text('生成耗时', 'duration')} ${formatGenerationDuration(sessionUsage.durationMs)}`,
      `${text('平均输出', 'avg output')} ${speedLabel} token/s`,
    ].join(' · ')
    : undefined
  return (
    <div className="assistant-composer-wrap shrink-0 px-3 pb-2 pt-2 sm:px-6 sm:pb-3">
      <div ref={rootRef} className="assistant-composer relative mx-auto w-full max-w-[48rem]" data-dragging={dragging || undefined}
        onDragOver={event => {
          if (!props.onFiles || !event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          event.dataTransfer.dropEffect = locked ? 'none' : 'copy'
          if (!locked) setDragging(true)
        }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
        onDrop={event => {
          if (!props.onFiles || !event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          setDragging(false)
          if (!locked) props.onFiles(Array.from(event.dataTransfer.files))
        }}>
        {/* 隐藏的文件选择器只能是原生 input：Nova 的 Input 是文本输入，没有 type="file" 的等价物。 */}
        {props.onFiles && <input ref={fileRef} type="file" className="hidden" multiple disabled={locked}
          accept={imageMode ? 'image/jpeg,image/png,image/webp' : 'image/jpeg,image/png,image/webp,image/gif,image/avif'}
          onChange={event => {
            const files = Array.from(event.target.files || [])
            event.target.value = ''
            if (!locked) props.onFiles?.(files)
            focusInput()
          }} />}

        {/* 候选列表是 combobox 的 listbox 选项（输入框用 aria-activedescendant 指着它们），
            键盘由输入框统一接管；Nova Button 渲染的仍是原生 <button>，role="option" 与
            「焦点留在输入框」这套模型都不受影响，因此选项也走 Button。 */}
        {mentionVisible && (
          <div id={`${id}-mentions`} role="listbox" aria-label={text('可提及的内容', 'Mentionable items')} className="assistant-composer-mentions">
            {props.mentionCandidates.length === 0 ? <p className="p-3 text-xs">{text('没有匹配的内容', 'Nothing matches')}</p> : props.mentionCandidates.map((candidate, index) => (
              <Button key={`${candidate.kind}:${candidate.id}`} id={`${id}-option-${index}`} type="button" variant="ghost" size="xs" role="option"
                aria-selected={index === mentionIndex} className="assistant-composer-mention block h-auto w-full justify-start whitespace-normal text-left"
                onPointerDown={event => event.preventDefault()} onClick={() => props.onMentionSelect(candidate)}>
                <span className="flex min-w-0 items-center gap-2"><span className="truncate font-medium">{candidate.label}</span><span className="ml-auto truncate font-mono text-xs">{candidate.token}</span></span>
                <span className="mt-1 block truncate text-xs text-muted-foreground">{candidate.description}</span>
              </Button>
            ))}
          </div>
        )}

        {commandsVisible && (
          <div id={`${id}-commands`} role="listbox" aria-label={text('可用命令', 'Available commands')} className="assistant-composer-commands">
            {commandList.map((command, index) => (
              <Button key={command.id} id={`${id}-command-${index}`} type="button" variant="ghost" size="xs" role="option"
                aria-selected={index === commandIndex} className="assistant-composer-mention block h-auto w-full justify-start whitespace-normal text-left"
                onPointerDown={event => event.preventDefault()} onClick={() => props.onCommandSelect?.(command)}>
                <span className="block truncate font-mono text-xs font-medium">{command.text.trim()}</span>
                <span className="mt-1 block truncate text-xs text-muted-foreground">{command.description}</span>
              </Button>
            ))}
          </div>
        )}

        {props.recovery}
        {props.context && <div className="mb-2 flex min-w-0 items-center gap-2 px-1 text-ui-sm text-muted-foreground">{props.context}</div>}
        <div className="assistant-composer-card">
          {(props.quote !== undefined || props.images.length > 0) && (
            <div className="space-y-2 px-3 pt-3 sm:px-4">
              {props.quote !== undefined && <div className="assistant-composer-quote flex items-start gap-2 rounded-lg px-3 py-2">
                <Quote size={15} className="mt-1 shrink-0" aria-hidden="true" />
                <p className="line-clamp-2 min-w-0 flex-1 break-words text-xs leading-5">{props.quote}</p>
                <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground" disabled={props.busy} aria-label={text('移除引用', 'Remove quote')} onClick={() => { props.onRemoveQuote(); focusInput() }}><X /></Button>
              </div>}
              {props.images.length > 0 && <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto" aria-label={text('图片附件', 'Image attachments')}>
                {props.images.map((image, index) => <div key={image.id} className="assistant-composer-attachment relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border">
                  {image.status === 'ready' && image.url ? <img src={image.url} alt={`${text('附件', 'Attachment')} ${index + 1}`} className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center" role="status" aria-label={text('正在读取图片', 'Reading image')}><Loader2 size={18} className="animate-spin" /></div>}
                  <Button type="button" variant="secondary" size="icon-xs" className="absolute right-0.5 top-0.5 z-10 rounded-full" disabled={props.busy}
                    aria-label={`${text('移除附件', 'Remove attachment')} ${index + 1}`} onClick={() => props.onRemoveImage(image.id)}><X /></Button>
                </div>)}
              </div>}
              {/* 采访式成文的收束口：带图且还没打字时给一枚「生成成文」快捷 chip，把收束语
                  插进输入区（走与粘贴同一条 insertPlainText 管线），用户直接发送即可成文。 */}
              {props.images.length > 0 && !imageMode && !locked && !(props.input ?? '').trim() && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-auto gap-1.5 rounded-full px-2.5 py-1 text-caption font-normal text-muted-foreground"
                    onClick={() => {
                      const root = editableRef.current
                      if (!root) return
                      insertPlainText(root, text('信息已经够了，请根据这些照片直接成文。', 'That is all I have — please write the essay from these photos now.'))
                      emitChange()
                      focusInput()
                    }}
                  >
                    <Sparkles className="size-3" />
                    {text('生成成文', 'Write the essay')}
                  </Button>
                </div>
              )}
            </div>
          )}

          <div className="relative px-4 pb-2 pt-3">
            <div ref={editableRef} contentEditable={textLocked ? false : 'plaintext-only'} suppressContentEditableWarning
              onInput={emitChange}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.keyCode === 229) return
                // Shift+Enter 换行交给浏览器：`plaintext-only` 下 Chromium 写的是文本节点里
                // 真正的 `\n`，自己插 `<br>` 反而会和「读出来的那串字」对不上。
                if (handleCommandKeyDown(event)) return
                if (props.sending && event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); return }
                props.onKeyDown(event)
              }}
              onPaste={event => {
                const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
                if (files.length && props.onFiles) {
                  event.preventDefault()
                  if (!locked) props.onFiles(files)
                  return
                }
                props.onPaste(event)
                if (event.defaultPrevented) return
                // 输入区是纯文本语义：粘进来的富文本一律降级成 text/plain。
                const pasted = event.clipboardData.getData('text/plain')
                event.preventDefault()
                const root = editableRef.current
                if (!root || !pasted) return
                insertPlainText(root, pasted)
                emitChange()
              }}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={() => { composingRef.current = false; emitChange() }}
              onFocus={() => setPanel(null)} onSelect={emitSelect}
              aria-label={text('消息或图片描述', 'Message or image prompt')}
              aria-disabled={textLocked}
              aria-multiline="true"
              role="combobox" aria-haspopup="listbox" aria-expanded={mentionVisible || commandsVisible} aria-autocomplete="list"
              aria-controls={mentionVisible ? `${id}-mentions` : commandsVisible ? `${id}-commands` : undefined}
              aria-activedescendant={mentionVisible && props.mentionCandidates.length
                ? `${id}-option-${mentionIndex}`
                : commandsVisible ? `${id}-command-${commandIndex}` : undefined}
              aria-describedby={`${id}-status`}
              className="assistant-composer-input block w-full bg-transparent text-body-sm leading-6" />
          </div>

          {/* 底栏分三段：左边是「这一轮怎么发」（模式、附件、专家），中间留白，
              右边是「用哪个模型/档位」贴住发送按钮 —— 后两者是发送前的最后一步微调，
              放在动作旁边比夹在中间更顺。 */}
          <div className="flex items-end gap-2 px-3 pb-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {props.onModeChange && <ToggleGroup type="single" value={imageMode ? 'image' : 'chat'} disabled={locked}
                aria-label={text('创作模式', 'Creation mode')} className="shrink-0 rounded-lg bg-accent p-0.5"
                onValueChange={value => { if (!value) return; props.onModeChange?.(value === 'image'); focusInput() }}>
                {/* 图标不配文字：这条底栏一行要放下多组控件，两个模式名各占一行字，
                    把仅剩的余量吃干净。两个图标（对话气泡 / 图片）本身已经说明了模式，
                    文字收进 aria-label 与 title。 */}
                {(['chat', 'image'] as const).map(mode => (
                  <ToggleGroupItem key={mode} value={mode} size="sm" className="px-2 data-[state=on]:bg-popover"
                    aria-label={mode === 'image' ? text('生图', 'Image') : text('聊天', 'Chat')}
                    title={mode === 'image' ? text('生图', 'Image') : text('聊天', 'Chat')}>
                    {mode === 'image' ? <ImageIcon /> : <MessageSquare />}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>}
              {props.onFiles && <Button type="button" variant="ghost" size="icon" className="text-muted-foreground" disabled={locked || props.images.length >= MAX_ATTACHED_IMAGES}
                aria-label={t('admin.ai_attach_image')} title={`${t('admin.ai_attach_image')} · ${MAX_ATTACHED_IMAGES} ${text('张', 'max')} · ${MAX_IMAGE_SIZE / 1024 / 1024} MB`}
                onClick={() => { setPanel(null); dismissMentionRef.current(); fileRef.current?.click() }}><Paperclip /></Button>}

              {/* 专家入口紧接附件：它和「加什么素材」同属发送前的内容组装，
                  又不像 Agent 那样锁定，选起来没有后果。宿主不传 onExpertSelect 时
                  （浮窗 / 纸刊）整个入口不出现。 */}
              {props.onExpertSelect && (
              <Button ref={expertButtonRef} type="button" variant="ghost" size="sm" disabled={locked}
                className="h-8 min-w-0 max-w-[12rem] shrink-0 justify-start gap-1.5 rounded-lg px-2 text-xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground aria-expanded:text-foreground"
                aria-label={`${t('admin.ai_expert')}: ${expertLabel}`} aria-haspopup="dialog"
                aria-expanded={panel === 'expert' && !locked} aria-controls={panel === 'expert' && !locked ? `${id}-expert` : undefined}
                title={text('选择专家：决定以什么身份和方法回答，随时可换', 'Choose an expert — how the assistant thinks. Switch any time.')}
                onClick={() => openPanel('expert')}>
                <UserRound className="size-3.5 shrink-0" />
                <span className="truncate">{expertLabel}</span>
                <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
              </Button>
              )}
            </div>

            {/* 右侧：模型与思考强度贴住发送按钮。 */}
            <div className="flex shrink-0 items-center gap-1.5">
              {/* 模型按钮是这一行唯一该「随内容变长」的控件（模型名有信息量），
                  但 17rem 的上限在 48rem 的输入框里占掉了近四成。收到 11rem：足够放下
                  绝大多数模型名，放不下的由 truncate 省略、全名在浮层里看。 */}
              <Button ref={modelButtonRef} type="button" variant="outline" size="sm" disabled={locked}
                className="min-w-0 max-w-[11rem] shrink justify-start gap-1.5 text-xs"
                aria-label={text('模型设置', 'Model settings')} aria-haspopup="dialog" aria-expanded={panel === 'model' && !locked} aria-controls={panel === 'model' && !locked ? `${id}-model-settings` : undefined} title={`${route}: ${props.modelLabel || text('未配置', 'Not configured')}`}
                onClick={() => openPanel('model')}>
                <Sparkles className="shrink-0" /><span className="truncate">{props.modelLabel || text('选择模型', 'Choose model')}</span><ChevronDown className="size-3 shrink-0" />
              </Button>
              {/* 思考强度：按钮显示当前档位（默认 / 低 / 中 / 高）。原先写死的「设置」
                  既不对题（它开的是思考强度浮层，不是设置页），也看不出现在是哪一档。 */}
              {!imageMode && props.onReasoningChange && <Button ref={reasoningButtonRef} type="button" variant="outline" size="sm" disabled={locked}
                className="shrink-0 justify-start gap-1.5 text-xs"
                aria-label={`${text('思考强度', 'Reasoning effort')}: ${reasoningChipLabel}`} aria-haspopup="dialog" aria-expanded={panel === 'reasoning' && !locked} aria-controls={panel === 'reasoning' && !locked ? `${id}-reasoning` : undefined}
                title={`${text('思考强度', 'Reasoning effort')}: ${reasoningLabel}`}
                onClick={() => openPanel('reasoning')}>
                <Brain className="shrink-0" /><span className="truncate">{reasoningChipLabel}</span><ChevronDown className="size-3 shrink-0" />
              </Button>}
              {imageMode && <Button ref={parameterButtonRef} type="button" variant="ghost" size="sm" disabled={locked}
                className="shrink-0 gap-1.5 text-xs"
                aria-haspopup="dialog" aria-expanded={panel === 'parameters' && !locked} aria-controls={panel === 'parameters' && !locked ? `${id}-parameters` : undefined}
                title={text('生成参数', 'Generation options')} onClick={() => openPanel('parameters')}>
                <Settings2 />{text('参数', 'Options')}
              </Button>}
            </div>
            {props.sending ? <Button type="button" size="icon" className="size-9 shrink-0 rounded-xl" aria-label={t('admin.ai_stop')} title={t('admin.ai_stop')} onClick={props.onStop}><Square fill="currentColor" /></Button>
              : <Button type="button" size="icon" className="size-9 shrink-0 rounded-xl" disabled={!props.canSend} aria-label={text('发送消息', 'Send message')} title={text('发送消息', 'Send message')} onClick={props.onSend}><ArrowUp /></Button>}
          </div>
        </div>
        {/* 状态行：Agent 入口从底栏搬到这里的行首 —— 底栏是「怎么发这条消息」的控制区，
            而 Agent 是「这一轮谁来答」，和会话用量、模型来源一样属于状态信息。
            间距：卡片与状态行之间留 2px（原来是 0，文字贴着圆角边框），状态行到容器
            底部靠 wrap 的 pb 收口 —— 上下两边的呼吸感因此对称。 */}
        <div id={`${id}-status`} className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 px-1 pt-2 text-[11px] text-muted-foreground" role="status" aria-live="polite">
          {/* Agent 入口固定在行首：它是这一行唯一可交互的控件，位置稳定才好按。
              发过言之后退化成只读展示（同一对话只用一位 Agent）。 */}
          {!imageMode && (props.agentLocked
            ? <span
              className="inline-flex min-w-0 max-w-[11rem] shrink items-center gap-1"
              aria-label={`${text('Agent 角色', 'Agent identity')}: ${agentLabel}${text('（本对话已锁定）', ' (locked for this conversation)')}`}
              title={text(
                `本对话已使用「${agentLabel}」，换 Agent 请开新对话`,
                `This conversation is bound to "${agentLabel}". Start a new one to switch.`,
              )}
            >
              <Lock className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{agentLabel}</span>
            </span>
            : <Button ref={agentButtonRef} type="button" variant="ghost" size="xs" disabled={locked}
              className="h-5 min-w-0 max-w-[11rem] shrink-0 justify-start gap-1 rounded px-1 text-[11px] font-normal text-muted-foreground hover:bg-transparent hover:text-foreground aria-expanded:text-foreground"
              aria-label={`${text('Agent 角色', 'Agent identity')}: ${agentLabel}`} aria-haspopup="dialog"
              aria-expanded={panel === 'agent' && !locked} aria-controls={panel === 'agent' && !locked ? `${id}-agent` : undefined}
              title={text('切换 Agent · 本对话发出第一条消息后不可再换', 'Switch Agent · locked once this conversation has a message')}
              onClick={() => openPanel('agent')}>
              <Bot className="size-3 shrink-0" />
              <span className="truncate">{agentLabel}</span>
              <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
            </Button>)}
          {props.loadingConversation ? <span>{text('正在加载会话…', 'Loading conversation…')}</span>
            : props.loadingImages ? <span>{text('正在读取图片，可移除待处理附件…', 'Reading images; pending attachments can be removed…')}</span>
              : props.attachmentError ? <span>{props.attachmentError}</span>
                : !props.modelId ? <span>{text('请配置路由所需的有效模型。', 'Configure valid models for this route.')} <Button type="button" variant="link" size="xs" className="h-auto px-0 underline underline-offset-2" onClick={() => { setSettingsTab('ai'); navigate('/settings') }}>{text('前往设置', 'Open settings')}</Button></span> : null}
          {props.modelOverride && <span className="shrink-0">{text('手动覆盖模型', 'Model overridden')}</span>}
          {sessionUsage && sessionUsage.turns > 0 && (
            <span
              className="hidden shrink-0 items-center gap-1.5 tabular-nums sm:flex"
              title={sessionUsageTitle}
              aria-label={sessionUsageTitle}
            >
              <span>{text('本会话', 'Session')} {formatCompactTokenCount(sessionUsage.totalTokens)} tokens</span>
              <span aria-hidden="true">·</span>
              <span>{text('缓存', 'cache')} {cacheHitLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{speedLabel} tok/s</span>
            </span>
          )}
          {props.sending && <span>{text('正在回复 · 可编辑下一条草稿', 'Replying · You can draft the next message')}</span>}
          {!props.busy && !props.loadingImages && props.modelId && !props.attachmentError && <span className="ml-auto hidden sm:inline">{text('Enter 发送 · Shift + Enter 换行', 'Enter to send · Shift + Enter for a new line')}</span>}
        </div>
        {panel === 'agent' && !locked && <AgentPopover id={`${id}-agent`} anchorRef={agentButtonRef}
          agents={props.agents} agentId={props.agentId} onSelect={props.onAgentSelect} onClose={closeAgent}
        />}
        {panel === 'expert' && !locked && props.onExpertSelect && <ExpertPopover id={`${id}-expert`} anchorRef={expertButtonRef}
          experts={props.experts ?? []} expertId={props.expertId ?? ''}
          onSelect={props.onExpertSelect} onClose={closeExpert} onOpenPlaza={openAgentPlaza} />}
        {panel === 'model' && !locked && <ModelSettingsPopover id={`${id}-model-settings`} anchorRef={modelButtonRef}
          imageMode={imageMode} models={props.models} modelId={props.modelId} modelLabel={props.modelLabel}
          modelLabelFull={props.modelLabelFull}
          modelOverride={props.modelOverride} onResetRoute={props.onResetRoute}
          onModelSelect={props.onModelSelect} onClose={closeModel} />}
        {panel === 'reasoning' && !locked && !imageMode && props.onReasoningChange && <ReasoningPopover id={`${id}-reasoning`} anchorRef={reasoningButtonRef}
          reasoning={props.reasoning ?? 'default'} onChange={props.onReasoningChange} onClose={closeReasoning} />}
        {panel === 'parameters' && !locked && imageMode && <ParametersPopover id={`${id}-parameters`} anchorRef={parameterButtonRef}
          imageSize={props.imageSize} onImageSizeChange={props.onImageSizeChange}
          skills={props.skills} skillId={props.skillId} onSkillChange={props.onSkillChange} onClose={closeParameters} />}
        <AgentPlazaDialog open={plazaOpen} onClose={() => { setPlazaOpen(false); agentButtonRef.current?.focus({ preventScroll: true }) }} />
      </div>
    </div>
  )
}
