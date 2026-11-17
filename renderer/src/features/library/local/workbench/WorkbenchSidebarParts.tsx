import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import {
  Eye, EyeOff, FolderInput, FolderPen, FolderPlus, FolderSearch2, Info, Settings2, Trash2,
} from 'lucide-react'

import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuLabel, ContextMenuSeparator, ContextMenuTrigger,
} from '@/components/ui/ContextMenu'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import type { FolderTarget } from './workbench-shared'

export function FolderContextTarget({ target, copy, children, onCreate, onOpenInFileManager, onRename, onMove, onProperties, onDelete, onToggleExclude }: {
  target: FolderTarget
  copy: LocalLibraryCopy
  children: ReactElement
  onCreate: (target: FolderTarget) => void
  onOpenInFileManager: (target: FolderTarget) => void
  onRename: (target: FolderTarget) => void
  onMove: (target: FolderTarget) => void
  onProperties: (target: FolderTarget) => void
  onDelete: (target: FolderTarget) => void
  onToggleExclude: (target: FolderTarget) => void
}) {
  // 选「重命名」时，焦点要交给行上就地出现的输入框，而不是被菜单收走还给文件夹行。
  const keepFocusRef = useRef(false)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent
        onCloseAutoFocus={(event) => {
          if (!keepFocusRef.current) return
          keepFocusRef.current = false
          event.preventDefault()
        }}
      >
        <ContextMenuLabel className="max-w-56 truncate">{target.name}</ContextMenuLabel>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => onOpenInFileManager(target)}><FolderSearch2 size={14} />{copy.openInFileManager}</ContextMenuItem>
        <ContextMenuItem onSelect={() => onCreate(target)}><FolderPlus size={14} />{copy.newFolder}</ContextMenuItem>
        {!target.isRoot ? <>
          <ContextMenuItem onSelect={() => { keepFocusRef.current = true; onRename(target) }}><FolderPen size={14} />{copy.renameFolder}</ContextMenuItem>
          <ContextMenuItem onSelect={() => onMove(target)}><FolderInput size={14} />{copy.moveFolder}</ContextMenuItem>
          <ContextMenuItem onSelect={() => onToggleExclude(target)}>
            {target.excluded ? <Eye size={14} /> : <EyeOff size={14} />}
            {target.excluded ? copy.unexcludeFolder : copy.excludeFolder}
          </ContextMenuItem>
        </> : null}
        <ContextMenuItem onSelect={() => onProperties(target)}><Info size={14} />{copy.folderProperties}</ContextMenuItem>
        {!target.isRoot ? (
          <><ContextMenuSeparator /><ContextMenuItem variant="destructive" onSelect={() => onDelete(target)}><Trash2 size={14} />{copy.deleteFolder}</ContextMenuItem></>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  )
}

/**
 * 「所有资源」导航项的右键菜单：管理左侧栏的扩展选项（Live Photo / 人物）。
 * 左键照旧切换视图，所以这里只挂菜单，不改它的点击行为。
 */
export function AllAssetsNavContextTarget({ copy, onManageSidebar, children }: {
  copy: LocalLibraryCopy
  onManageSidebar: () => void
  children: ReactElement
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onManageSidebar}><Settings2 size={14} />{copy.sidebarManage}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/**
 * 文件夹就地改名输入框：右键菜单选「重命名」后，输入框直接长在文件夹那一行上，不再弹对话框。
 * Enter / 失焦提交，Esc 取消；名字没变或清空都按取消处理。父目录不变，所以只是改名。
 * 尺寸按行内文字盒子对齐（见下方 className 注释）：开关输入框时行高与文字位置都不动。
 */
export function FolderRenameInput({ initialName, busy, ariaLabel, onSubmit, onCancel }: {
  initialName: string
  busy: boolean
  ariaLabel: string
  onSubmit: (name: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(initialName)
  const inputRef = useRef<HTMLInputElement>(null)
  // 提交会让输入框卸载并触发 blur：用标记保证只结算一次。
  const settledRef = useRef(false)
  // 菜单收起时 Radix 会顺手把焦点还给触发器：焦点确实落进来之前，失焦不算「用户离开」。
  const armedRef = useRef(false)

  useLayoutEffect(() => {
    const node = inputRef.current
    if (!node) return
    node.focus()
    node.select()
    const frame = window.requestAnimationFrame(() => {
      if (document.activeElement !== node) {
        node.focus()
        node.select()
      }
      armedRef.current = true
    })
    return () => window.cancelAnimationFrame(frame)
  }, [])

  const settle = (submit: boolean) => {
    if (settledRef.current) return
    settledRef.current = true
    const next = value.trim()
    if (!submit || !next || next === initialName) onCancel()
    else onSubmit(next)
  }

  return (
    <Input
      ref={inputRef}
      value={value}
      disabled={busy}
      aria-label={ariaLabel}
      spellCheck={false}
      autoComplete="off"
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => {
        if (!armedRef.current) {
          inputRef.current?.focus()
          return
        }
        settle(true)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') { event.preventDefault(); settle(true) }
        else if (event.key === 'Escape') { event.preventDefault(); settle(false) }
      }}
      // 行本身是拖拽源、也是右键菜单触发器：在输入框上停掉这些手势，免得打字时误拖 / 误弹菜单。
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      // 尺寸完全对齐行内文字盒子：高 22px 的框（比 16px 的文字盒子上下各多 3px，当作内边距），
      // 用上下 -3px 的负外边距把布局占位拉回 16px，行高不动；左边 -7px 抵掉 1px 边框 + 6px 内边距，
      // 文字左边缘与纯文本时严丝合缝。text-xs 的 1rem 行高 + leading-4 保证基线也一致。
      // Nova Input 自带 h-8 / 圆角 / text-base（md 断点上是 text-sm），统一在这里压回行内尺寸。
      className="-my-[3px] -ml-[7px] h-[22px] flex-1 rounded-sm border-border/60 bg-input px-1.5 py-0 text-xs leading-4 md:text-xs disabled:opacity-60"
    />
  )
}

export function StatButton({
  active,
  value,
  label,
  onClick,
}: {
  active: boolean
  value: number
  label: string
  onClick: () => void
}) {
  return (
    <Button
      variant="ghost"
      onClick={onClick}
      title={label}
      className={`group h-auto flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1.5 transition-all duration-150 ${
        active
          ? 'bg-background shadow-xs text-foreground font-medium dark:bg-card/90'
          : 'text-muted-foreground/80 hover:bg-background/50 hover:text-foreground'
      }`}
    >
      <span
        className={`font-mono text-xs tabular-nums leading-tight transition-colors ${
          active ? 'font-semibold text-primary' : 'text-foreground/90 group-hover:text-foreground'
        }`}
      >
        {value.toLocaleString()}
      </span>
      <span className="truncate max-w-full text-[10px] leading-tight opacity-75">
        {label}
      </span>
    </Button>
  )
}
