'use client'

import type { MediaDialogFrameProps } from '@mo-gallery/milkdown'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import './media-dialog.css'

/**
 * Desktop 的媒体弹窗外壳：换成应用统一的 Radix 弹窗，遮罩从自绘窗口栏下方开始
 * （DialogOverlay 自带的 desktop-modal-scrim），窗口按钮保持可见可点。
 *
 * 共享包默认用原生 modal dialog：它会把整窗压暗，并让窗口栏进入 inert，连关闭按钮都点不到。
 * 内容尺寸与两栏布局仍由共享包的 `.milkdown-media-dialog` 负责，这里只收掉 DialogContent
 * 自带的 padding / grid / max-width。
 */
export function MediaDialogFrame({ children, title, onClose }: MediaDialogFrameProps) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="milkdown-media-dialog media-dialog"
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  )
}
