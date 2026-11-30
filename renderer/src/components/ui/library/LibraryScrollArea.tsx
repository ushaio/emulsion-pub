import { ScrollArea, type ScrollAreaProps } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import './library-scroll-area.css'

export function LibraryScrollArea({ className, ...props }: ScrollAreaProps) {
  return (
    <ScrollArea
      {...props}
      // 资源库浏览区是唯一常显滚动条的地方：它要一直能拖，不参与全局的「滚动才出现」。
      scrollbarAlwaysVisible
      className={cn('library-scroll-area min-h-0 flex-1', className)}
    />
  )
}
