import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { Plus, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { HoverTip } from '@/components/ui/HoverTip'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/** 标签候选。本地库会带上颜色，云端只有名字。 */
export interface LibraryTagSearchOption {
  name: string
  color?: string
}

/** 下拉里的一行：已有标签，或「按原样当作标签」的兜底行。 */
type TagEntry =
  | { kind: 'option'; option: LibraryTagSearchOption }
  | { kind: 'custom'; name: string }

interface LibraryTagSearchInputProps {
  /** 自由输入的关键词部分（不含标签）。 */
  value: string
  onChange: (value: string) => void
  /** 已选标签名。与左侧栏共用同一份状态。 */
  tagNames: string[]
  onTagNamesChange: (tagNames: string[]) => void
  tagOptions: LibraryTagSearchOption[]
  placeholder: string
  /** 已选中标签后输入框的占位符（提示还能做什么），缺省沿用 placeholder。 */
  tagPlaceholder?: string
  clearLabel?: string
  /** 胶囊上删除按钮的无障碍标签，会拼上标签名。 */
  removeTagLabel?: string
  /** 下拉面板标题。 */
  tagSectionLabel?: string
  /** 没有候选时的说明。 */
  tagEmptyLabel?: string
  /** 输入的名字已经在筛选里时的说明。 */
  tagAlreadyLabel?: string
  /** 库中不存在该标签时的胶囊提示。 */
  unknownTagLabel?: string
  /**
   * 右端动作槽：渲染在「清空」按钮左侧的图标按钮（本地库的语义搜索开关走这里）。
   * 与清空按钮一样钉在滚动流之外，标签胶囊滚得很远时它仍然在。
   */
  action?: ReactNode
  className?: string
}

/** 一次最多列几个候选，标签很多时不至于把面板撑成一堵墙。 */
const OPTION_LIMIT = 12

/**
 * 带 `#` 标签补全的搜索框。
 *
 * 结构上是一个「容器里有胶囊 + 一个行内输入框」，而不是单个 input：已选标签必须以胶囊
 * 形式留在框内（能单独摘掉），关键词才继续走文本输入。
 *
 * `#` 只在**光标左侧的尾部 token** 上生效，所以 `日落 #风` 里的 `#风` 会被识别，
 * 正文中出现的 `#` 不会误触发。提交时把这枚 token 从文本里摘掉、换成标签胶囊，
 * 于是可以接着敲下一个标签。
 *
 * 库中不存在的标签名也允许提交（回车走兜底行）：它照样参与「并且」过滤，只是查不到
 * 任何条目。这类胶囊画成虚线并给出提示，免得用户对着空网格猜是不是筛选坏了。
 */
export function LibraryTagSearchInput({
  value,
  onChange,
  tagNames,
  onTagNamesChange,
  tagOptions,
  placeholder,
  tagPlaceholder,
  clearLabel,
  removeTagLabel,
  tagSectionLabel,
  tagEmptyLabel,
  tagAlreadyLabel,
  unknownTagLabel,
  action,
  className,
}: LibraryTagSearchInputProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [caret, setCaret] = useState(value.length)
  const [activeIndex, setActiveIndex] = useState(0)
  const [dismissed, setDismissed] = useState(false)

  const caretInValue = Math.min(caret, value.length)
  // 光标左侧结尾处的 `#token`。before 是 value 的前缀，所以 match.index 落在 value 上。
  const token = /#([^\s#]*)$/.exec(value.slice(0, caretInValue))
  const query = token ? token[1] : null
  const menuOpen = token !== null && !dismissed

  const chosenKeys = useMemo(() => new Set(tagNames.map((name) => name.toLowerCase())), [tagNames])

  /** 可选行：先是匹配到的已有标签，最后才是「按原样当作标签」的兜底行。 */
  const entries = useMemo<TagEntry[]>(() => {
    const pool = tagOptions.filter((option) => !chosenKeys.has(option.name.toLowerCase()))
    const keyword = (query ?? '').trim()
    if (!keyword) return pool.slice(0, OPTION_LIMIT).map((option) => ({ kind: 'option' as const, option }))
    const lower = keyword.toLowerCase()
    if (chosenKeys.has(lower)) return []
    const starts: TagEntry[] = []
    const contains: TagEntry[] = []
    for (const option of pool) {
      const name = option.name.toLowerCase()
      if (name.startsWith(lower)) starts.push({ kind: 'option', option })
      else if (name.includes(lower)) contains.push({ kind: 'option', option })
    }
    // 已经有同名标签时就不必再给一个「一样的」兜底行。
    const custom: TagEntry[] = tagOptions.some((option) => option.name.toLowerCase() === lower)
      ? []
      : [{ kind: 'custom', name: keyword }]
    return [...starts, ...contains].slice(0, OPTION_LIMIT).concat(custom)
  }, [chosenKeys, query, tagOptions])

  const active = entries.length === 0 ? -1 : Math.min(activeIndex, entries.length - 1)
  const keyword = (query ?? '').trim()
  const alreadyChosen = keyword.length > 0 && chosenKeys.has(keyword.toLowerCase())

  // 只有「完全没候选」才显示空态。因为兜底行几乎总在，所以它基本只在刚敲下 `#`、
  // 而库里一个标签都还没有的时候出现。
  const emptyLabel = alreadyChosen ? tagAlreadyLabel : tagEmptyLabel

  // 点击外部只收面板，不动输入框本身。
  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setDismissed(true)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [menuOpen])

  const commit = (name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    if (!chosenKeys.has(trimmed.toLowerCase())) onTagNamesChange([...tagNames, trimmed])
    // 把正在输入的 `#token` 从文本里摘掉，光标落回原位，可以接着敲下一个标签。
    // 顺带把摘除留下的连续空格收成一个 —— `sunset #lan word` 会留下两个空格。
    const rest = (token
      ? (value.slice(0, token.index) + value.slice(caretInValue)).replace(/\s+/g, ' ')
      : value).trim()
    if (rest !== value) onChange(rest)
    setCaret(token ? token.index : rest.length)
    setActiveIndex(0)
    setDismissed(false)
    inputRef.current?.focus()
  }

  const removeTag = (name: string) => {
    onTagNamesChange(tagNames.filter((item) => item !== name))
    setActiveIndex(0)
    inputRef.current?.focus()
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    // 中文输入法组字期间的 Enter 是「选字」，不能当成提交标签。
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      setDismissed(true)
      return
    }
    if (menuOpen && entries.length > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActiveIndex((current) => (Math.min(current, entries.length - 1) + step + entries.length) % entries.length)
      return
    }
    if (event.key === 'Enter') {
      // 面板开着就选中当前行（含兜底行）；没开则让文本搜索自己走防抖查询。
      if (!menuOpen || active < 0) return
      event.preventDefault()
      const entry = entries[active]
      commit(entry.kind === 'option' ? entry.option.name : entry.name)
      return
    }
    if (event.key === 'Backspace' && event.currentTarget.value === '' && tagNames.length > 0) {
      event.preventDefault()
      removeTag(tagNames[tagNames.length - 1])
    }
  }

  const hasContent = value.length > 0 || tagNames.length > 0
  // 右端留白必须精准容纳钉在框里的按钮，且为文字/胶囊留出舒适的呼吸空隙。
  // 按钮统一规格 size-6 (24px)，距右侧 6px (right-1.5)。
  // 单按钮：24px + 6px + 呼吸 6px = 36px => pr-9；
  // 双按钮：24px + gap-1(4px) + 24px + 6px + 呼吸 6px = 64px => pr-16；
  // 无按钮：pr-2.5，与左侧 pl-2.5 对称。
  const trailingCount = (action ? 1 : 0) + (hasContent ? 1 : 0)
  const rightPadding = trailingCount === 0 ? 'pr-2.5' : trailingCount === 1 ? 'pr-9' : 'pr-16'

  return (
    // 外层只管定位：下拉面板与「清空」按钮都必须留在**滚动条之外** ——
    // 内层为了横向滚动设了 overflow-x:auto，按 CSS 规则另一轴的 visible 会被算成 auto，
    // 于是任何画在盒子外面的东西（下拉面板就在正下方）都会被它裁掉。
    <div ref={containerRef} className={cn('relative min-w-0 flex-1', className)}>
      <div
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) inputRef.current?.focus()
        }}
        // 固定 h-8 且不换行：搜索框的高度与工具栏其它控件一致，加标签不会把工具栏撑高。
        // 标签多到放不下时横向滚动（scrollbar-hide 藏起滚动条），而不是换行、也不是把胶囊压成省略号。
        className={cn(
          'flex h-8 min-w-0 items-center gap-1.5 overflow-x-auto scrollbar-hide rounded-lg border border-input bg-input/40 pl-2.5 text-xs transition-colors',
          'focus-within:border-ring focus-within:bg-background',
          'dark:bg-input/30 dark:focus-within:bg-background',
          rightPadding
        )}
      >
        <Search className="size-3.5 shrink-0 text-muted-foreground/70" />
        {tagNames.map((name) => {
          const option = tagOptions.find((item) => item.name.toLowerCase() === name.toLowerCase())
          const unknown = !option
          // 胶囊底色用不透明混色（而不是透明色）：悬停浮出的删除按钮要拿同一个颜色盖住底下的
          // 文字，透明底色会让字透出来。未知标签没有底色，退回输入框自身的底色。
          const pillBackground = unknown ? 'var(--input)' : 'color-mix(in srgb, var(--primary) 12%, var(--input))'
          return (
            <span
              key={name}
              title={unknown ? unknownTagLabel : name}
              className="group/pill relative flex h-5 max-w-[10rem] shrink-0 items-center gap-1 rounded-full border px-1.5 text-[10px]"
              style={{
                borderStyle: unknown ? 'dashed' : 'solid',
                borderColor: unknown ? 'var(--border)' : 'var(--primary)',
                backgroundColor: unknown ? undefined : pillBackground,
                color: unknown ? 'var(--muted-foreground)' : 'var(--foreground)',
              }}
            >
              {!unknown && (
                <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: option.color || 'var(--muted-foreground)' }} />
              )}
              <span className="min-w-0 truncate">{name}</span>
              {/* 删除按钮绝对定位 ⇒ 不参与布局，胶囊宽度只由标签名决定；悬停这一枚才浮到上层。
                  用 opacity + pointer-events 而不是 hidden：与详情面板的 chip 一致（淡入），
                  且 pointer-events 必须一起关掉 —— 否则那 16px 是看不见却点得中的删除热区。 */}
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => removeTag(name)}
                aria-label={removeTagLabel ? `${removeTagLabel}: ${name}` : name}
                className="pointer-events-none absolute inset-y-0 right-0 z-10 flex h-auto w-4 items-center justify-center rounded-r-full p-0 opacity-0 transition-opacity group-hover/pill:pointer-events-auto group-hover/pill:opacity-100"
                style={{ backgroundColor: pillBackground }}
              >
                <X size={9} />
              </Button>
            </span>
          )
        })}
        <Input
          ref={inputRef}
          type="text"
          aria-label={placeholder}
          value={value}
          placeholder={tagNames.length > 0 ? (tagPlaceholder ?? placeholder) : placeholder}
          onChange={(event) => {
            onChange(event.target.value)
            setCaret(event.target.selectionStart ?? event.target.value.length)
            setActiveIndex(0)
            setDismissed(false)
          }}
          onKeyDown={handleKeyDown}
          onKeyUp={(event) => setCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
          className="h-6 min-w-[6rem] flex-1 border-0 bg-transparent px-0 text-xs shadow-none outline-none focus-visible:ring-0 focus-visible:border-0 md:text-xs dark:bg-transparent placeholder:text-foreground/65 select-text"
        />
      </div>
      {/* 右端按钮组钉在滚动流之外：滚得很远时它们仍然在。内层按按钮枚数留白（见 rightPadding）。
          按下时不让按钮抢走焦点（与下面标签下拉的兜底行同一手法）：点语义开关的人多半正在
          敲搜索词，焦点一跳走，光标与输入法组字状态就都没了。 */}
      {(action || hasContent) && (
        <div
          onMouseDown={(event) => event.preventDefault()}
          className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-1"
        >
          {action}
          {hasContent && (
            <HoverTip content={clearLabel ?? '清空搜索'} side="bottom" align="center">
              <Button
                type="button"
                variant="ghost"
                size="none"
                onClick={() => {
                  onChange('')
                  onTagNamesChange([])
                  setCaret(0)
                  inputRef.current?.focus()
                }}
                aria-label={clearLabel}
                className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground/80 transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
              >
                <X className="size-3.5" />
              </Button>
            </HoverTip>
          )}
        </div>
      )}
      {menuOpen && (
        <ScrollArea
          role="listbox"
          aria-label={tagSectionLabel}
          className="absolute left-0 right-0 top-[calc(100%+4px)] z-40 max-h-56 rounded-lg border border-border bg-popover text-popover-foreground shadow-xl" contentClassName="p-1" orientation="both"
        >
          {tagSectionLabel && <div className="px-2 py-1 text-[10px] font-medium text-muted-foreground">{tagSectionLabel}</div>}
          {entries.map((entry, index) => (
            <Button
              key={entry.kind === 'option' ? entry.option.name : `custom:${entry.name}`}
              type="button"
              variant="ghost"
              size="sm"
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => commit(entry.kind === 'option' ? entry.option.name : entry.name)}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted',
                index === active && 'bg-accent text-accent-foreground'
              )}
            >
              {entry.kind === 'option' ? (
                <>
                  <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: entry.option.color || 'var(--muted-foreground)' }} />
                  <span className="min-w-0 flex-1 truncate">{entry.option.name}</span>
                </>
              ) : (
                <>
                  <Plus className="size-3 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">#{entry.name}</span>
                </>
              )}
            </Button>
          ))}
          {entries.length === 0 && (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">{emptyLabel}</div>
          )}
        </ScrollArea>
      )}
    </div>
  )
}
