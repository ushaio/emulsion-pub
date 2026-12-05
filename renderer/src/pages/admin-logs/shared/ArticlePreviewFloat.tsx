import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * 文章预览浮窗：压在素材库区域上方，不铺遮罩；点浮窗以外的任何地方或按 Escape 关闭。
 * 预览内容自己负责滚动，外壳只负责定位、层级与关闭入口。
 */
export function ArticlePreviewFloat({ title, variant, onClose, t, children }: {
  title: string
  /** 公众号按手机宽度，Web 端按网页宽度。 */
  variant: 'wechat' | 'web'
  onClose: () => void
  t: (key: string) => string
  children: ReactNode
}) {
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true })
    const handlePointerDown = (event: PointerEvent) => {
      if (panelRef.current?.contains(event.target as Node)) return
      onClose()
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [onClose])

  return <div
    ref={panelRef}
    role="dialog"
    aria-modal={false}
    aria-label={title}
    tabIndex={-1}
    className={cn(
      'absolute inset-y-3 right-3 z-40 flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-[0_24px_60px_-20px_rgba(0,0,0,0.45)]',
      variant === 'web' ? 'w-[min(820px,calc(100%-24px))]' : 'w-[min(430px,calc(100%-24px))]',
    )}
  >
    <header className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-3">
      <span className="truncate text-xs font-medium">{title}</span>
      <Button variant="ghost" size="icon-xs" className="shrink-0 text-muted-foreground" onClick={onClose} aria-label={t('common.close')}>
        <X />
      </Button>
    </header>
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
  </div>
}
