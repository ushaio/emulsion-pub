import type { LucideIcon } from 'lucide-react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface LibrarySelectionButtonProps {
  icon: LucideIcon
  label: string
  title: string
  onClick: () => void
  disabled?: boolean
  busy?: boolean
  active?: boolean
  intent?: 'default' | 'destructive'
}

/**
 * 资源库通用浮动选中栏按钮。busy 显示 spinner 并禁用；禁用态外观（`pointer-events-none`
 * + 半透明）由 Nova `Button` 基类统一提供，不再逐个按钮手写。
 * i18n 无关：label/title 由调用方传入。
 */
export function LibrarySelectionButton({
  icon: Icon,
  label,
  title,
  onClick,
  disabled = false,
  busy = false,
  active = false,
  intent = 'default',
}: LibrarySelectionButtonProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      disabled={disabled || busy}
      onClick={onClick}
      title={title}
      aria-label={label}
      className="rounded-md p-1.5 transition-colors hover:opacity-80"
      style={{
        color: intent === 'destructive' ? 'var(--destructive)' : 'var(--muted-foreground)',
        backgroundColor: active ? 'var(--accent)' : undefined,
      }}
    >
      {busy ? <Loader2 size={15} className="animate-spin" /> : <Icon size={15} />}
    </Button>
  )
}
