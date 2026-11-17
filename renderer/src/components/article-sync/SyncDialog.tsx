'use client'

import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

/**
 * article-sync 三个弹窗共用的外壳：遮罩 + 居中卡片 + 标题栏 + 关闭。
 * 只在本目录内使用（不改进设置页共享组件 —— 见 component-guidelines）。
 *
 * 外壳由 Nova 的 Dialog 族承载：portal、遮罩、焦点陷阱、滚动锁定、Escape 关闭
 * 都由 Radix 提供，手写的 createPortal / 遮罩 <button> / role="dialog" 已删除；
 * Escape 与点击遮罩都会走 onOpenChange(false) → onClose，语义与改版前一致。
 */

/* DialogContent 的默认宽度是 `sm:max-w-sm`，而调用方传的是普通 max-w-* 类名：
   两者在 sm 断点上并存时默认值会赢，所以这里把调用方的档位换算成内联 max-width——
   内联样式优先级高于任意工具类，断点切换不会再被默认值吃掉。 */
const MAX_WIDTH_REM = {
  'max-w-sm': '24rem',
  'max-w-md': '28rem',
  'max-w-lg': '32rem',
  'max-w-xl': '36rem',
  'max-w-2xl': '42rem',
  'max-w-3xl': '48rem',
  'max-w-4xl': '56rem',
  'max-w-5xl': '64rem',
} as const

export function SyncDialog({
  isOpen,
  title,
  onClose,
  closeLabel,
  children,
  footer,
  maxWidth = 'max-w-lg',
}: {
  isOpen: boolean
  title: string
  onClose: () => void
  closeLabel: string
  children: ReactNode
  footer?: ReactNode
  maxWidth?: keyof typeof MAX_WIDTH_REM
}) {
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      {/* 遮罩由 DialogOverlay 提供，**只压暗、不挂 backdrop-filter**（15% 暗压）。
          这条取舍在本文件已经来回过一次，别再改回去：改版前这里刻意不挂模糊，因为
          发布 / 差异这两个弹窗底下正是文章编辑器（Milkdown、ProseMirror 的一大片 DOM
          加图片），满视口模糊会让栅格预算挤不下，表现为「整窗闪一下」。Nova 全站迁移时
          曾判断「4px 模糊 + 10% 暗压、代价远小于从前」而把 blur 接了回来，但实测仍是
          首次打开闪一帧：400 万物理像素的离屏面在核显上建一次就超预算，之后因离屏层被
          缓存才不闪 —— 正是「先闪一下、后面就正常」的那个症状。现已从 DialogOverlay
          基元里摘掉（见 components/ui/dialog.tsx 同名处），81 个弹窗一并生效。 */}
      <DialogContent
        showCloseButton={false}
        style={{ maxWidth: `min(${MAX_WIDTH_REM[maxWidth]}, calc(100vw - 2rem))` }}
        className="z-[130] flex max-h-[85vh] flex-col gap-0 p-0 sm:max-w-none"
      >
        <DialogHeader className="flex shrink-0 flex-row items-center justify-between gap-4 space-y-0 border-b px-5 py-3.5">
          <DialogTitle className="font-serif text-base font-light tracking-tight">
            {title}
          </DialogTitle>
          <DialogClose asChild>
            <Button variant="ghost" size="icon-sm" title={closeLabel} aria-label={closeLabel}>
              <X />
            </Button>
          </DialogClose>
        </DialogHeader>
        <DialogDescription className="sr-only">{title}</DialogDescription>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer ? (
          <DialogFooter className="mx-0 mb-0 flex shrink-0 flex-wrap justify-end gap-2 rounded-b-xl border-t bg-transparent p-4 px-5 py-3.5 sm:flex-row">
            {footer}
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
