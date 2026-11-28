import type { PolishDialogFrameProps } from '@mo-gallery/milkdown'
import { useRef } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import './editor-ai-diff.css'

export function EditorAiDiffFrame({ children, title, onReject }: PolishDialogFrameProps) {
  const openerRef = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null)
  return (
    <Dialog open onOpenChange={open => { if (!open) onReject() }}>
      <DialogContent
        layerZ={200}
        overlayClassName="editor-ai-diff-scrim z-[199]"
        showCloseButton={false}
        aria-describedby={undefined}
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (openerRef.current?.isConnected) openerRef.current.focus({ preventScroll: true })
        }}
        className="milkdown-polish-dialog editor-ai-diff-dialog"
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  )
}
