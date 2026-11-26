'use client'

/**
 * 微信公众号效果预览弹窗。
 *
 * 这里只剩**外壳**：整屏遮罩 + 关闭按钮 + 居中的公众号文章卡片。文章本体的排版、
 * 复制为公众号文章、底栏互动条都由 `components/wechat-preview/WechatArticlePreview.tsx`
 * 提供 —— 发布助手的右列复用同一份实现，避免把逐条实测出来的 `.wechat-*` 排版
 * 维护两份（取证来源与 D1-D6 偏差登记都在那个文件里）。
 *
 * 外壳为什么用 Dialog（Radix）：以前手写的 `fixed inset-0` 遮罩 + motion 淡入已删除，
 * 现在 DialogContent 自身铺满视口承担遮罩职责（深色底 + 点击空白处关闭），Escape 关闭、
 * 焦点陷阱与滚动锁定都由 Radix 提供。
 */
import { X } from 'lucide-react'

import { WechatArticlePreview } from '@/components/wechat-preview/WechatArticlePreview'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import type { EditorType, PhotoDto } from '@/lib/api/types'
import type { PendingImage } from '@/lib/editor/pending-import'

/** 预览视口宽度：取证参考页的实测视口（iPhone 逻辑宽度 390px） */
const WECHAT_VIEWPORT_WIDTH = 390

interface WechatPreviewModalProps {
  title: string
  editorType: EditorType
  tiptapContent: string
  milkContent?: string | null
  photos?: PhotoDto[]
  /**
   * 待上传素材：正文里的占位卡（kind='upload'）按 uploadId 现取本地预览图，
   * 否则公众号预览会把「待上传，保存时会一并上传」的文字占位当成最终排版。
   */
  pendingPhotos?: PendingImage[]
  /** 文章作者名（meta 行灰色文字项；默认取站点标题 site_title） */
  authorName?: string
  /** 发布时间（毫秒时间戳）；按微信规则渲染为「YYYY年M月D日 HH:MM」 */
  publishedAt?: number
  /** 发布时间标签；直接显示（优先于 publishedAt） */
  dateLabel?: string
  cdnDomain?: string
  /** 复制结果提示（toast）；未传时仅显示按钮内的瞬时状态 */
  notify?: (message: string, type?: 'success' | 'error' | 'info') => void
  t: (key: string) => string
  onClose: () => void
}

export function WechatPreviewModal({
  title,
  editorType,
  tiptapContent,
  milkContent,
  photos,
  pendingPhotos,
  authorName,
  publishedAt,
  dateLabel,
  cdnDomain,
  notify,
  t,
  onClose,
}: WechatPreviewModalProps) {
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        aria-label={title || t('story.untitled')}
        className="z-[100] flex h-screen w-screen items-center justify-center overflow-hidden rounded-none bg-zinc-950/75 p-4 ring-0 border-0 shadow-none sm:max-w-none md:p-10"
        // 遮罩即内容本体：只有点在深色空白处（不是卡片内）才关闭，等价于原先的整层 onClick
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose()
        }}
      >
        <Button
          variant="ghost"
          size="icon"
          onClick={onClose}
          aria-label={t('common.close')}
          className="fixed top-6 right-6 z-[110] bg-background/80 backdrop-blur-sm"
        >
          <X className="h-5 w-5" />
        </Button>

        {/* 卡片宽度取参考页实测视口 390px；其上还挂一层 DialogTitle 供读屏使用 */}
        <DialogTitle className="sr-only">{title || t('story.untitled')}</DialogTitle>
        <WechatArticlePreview
          title={title}
          editorType={editorType}
          tiptapContent={tiptapContent}
          milkContent={milkContent}
          photos={photos}
          pendingPhotos={pendingPhotos}
          authorName={authorName}
          publishedAt={publishedAt}
          dateLabel={dateLabel}
          cdnDomain={cdnDomain}
          notify={notify}
          variant="shell"
          width={WECHAT_VIEWPORT_WIDTH}
        />
      </DialogContent>
    </Dialog>
  )
}
