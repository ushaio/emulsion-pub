import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import { WechatArticlePreview, type WechatArticlePreviewProps } from './WechatArticlePreview'

/**
 * 公众号文章预览正文：发布助手右列与编辑器预览浮窗共用。
 * 只保留文章本体（bare / fluid），标题与操作由外层容器提供。
 */
export function WechatPreviewBody({ className, ...props }: Omit<WechatArticlePreviewProps, 'variant' | 'width'>) {
  return <ScrollArea className={cn('min-h-0 flex-1 bg-muted/40', className)} contentClassName="p-4 flex flex-col">
    <WechatArticlePreview {...props} variant="bare" width="fluid" />
  </ScrollArea>
}
