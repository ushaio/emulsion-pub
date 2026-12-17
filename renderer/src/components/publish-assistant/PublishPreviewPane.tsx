'use client'

import { ScrollArea } from '@/components/ui/scroll-area'
import { useState } from 'react'

import { Eye, FilePenLine, History, Info, MoreHorizontal, RotateCw, Send, Undo2 } from 'lucide-react'

import { plainWechatBody, replaceWechatImages } from '@/lib/article-sync/wechat-publication'
import { WechatPreviewBody } from '@/components/wechat-preview/WechatPreviewBody'
import {
  XHS_BODY_LIMIT,
  XHS_IMAGE_LIMIT,
  XHS_TITLE_LIMIT,
  XhsNotePreview,
  type XhsPreviewView,
} from '@/components/xhs-preview/XhsNotePreview'
import { SegmentedTabs, type SegmentedTabOption } from '@/components/ui/SegmentedTabs'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { MOUNT_STATUS_TEXT, canUndoManualPublished, type MountPlatform, type PlatformMount, type PublishRecord } from '@/lib/article-sync/platform-mounts'
import { draftPhotosOf, formatSavedAt, type DraftPublishSnapshot } from '@/lib/article-sync/publish-draft'
import { publishContentOf } from '@/lib/article-sync/platform-content'
import { cn } from '@/lib/utils'

/** 小红书预览的两种视图：点进去的样子（笔记预览）/ 在发现页被刷到的样子（封面预览）。 */
const XHS_VIEW_OPTIONS: SegmentedTabOption<XhsPreviewView>[] = [
  { value: 'note', label: '笔记预览' },
  { value: 'cover', label: '封面预览' },
]

function formatPublishTime(ms: number): string {
  if (!ms) return ''
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 发布助手的右侧预览：点左边哪一篇，这里就显示它**发出去的样子**。
 *
 * 两个平台各有一份「平台渲染」，都不走应用自己的样式系统：
 *   - 公众号 `WechatArticlePreview`：与编辑器里「公众号效果预览」弹窗**同一份**渲染
 *     （`.wechat-*` 排版逐条实测微信 CSS 得来，不能再写一遍）；
 *   - 小红书 `XhsNotePreview`：两种视图，由表头的分段控件切换 —— **笔记预览**（点进去
 *     之后的样子：3:4 图片轮播 + 纯文本正文 + 话题高亮 + 底栏互动条）与 **封面预览**
 *     （在发现页被刷到的样子：封面 3:4 裁切、标题压在封面上最多两行、图下作者行）。
 *     它**不是**编辑器富文本的预览 —— 小红书收的就是纯文本，粘过去加粗/标题/引用全丢，
 *     拿富文本给预览会让人以为排好了。
 *
 * 平台差异也收在这一列：公众号的封面属于「发布设置」，放在表头的 Popover 里；小红书的
 * 封面就是第一张图（「封面预览」直接给卡片形态），提示平台上限（标题 20 / 正文 1000 /
 * 18 张图）与「填入草稿」实际做了什么 —— 图片、标题与正文填进图文编辑页，发表由用户点。
 */
export interface PublishPreviewPaneProps {
  draft: {
    title: string
    record: Record<string, unknown>
    snapshot: DraftPublishSnapshot
    mount: PlatformMount
  } | null
  platform: MountPlatform
  /** 当前账号的昵称与头像：预览里显示的就是这个号发出去的样子。 */
  accountName: string
  accountAvatarUrl?: string
  accountReady: boolean
  /** 这篇文章发出去过的记录（历史 + 当前挂载）。 */
  publishRecords?: readonly PublishRecord[]
  busy: boolean
  onPublish: () => void
  /** 公众号发表时是否打开微信「群发通知」开关。 */
  onGroupSendChange?: (value: boolean) => void
  /** 公众号：打开微信扫码预览。 */
  onPreview: () => void
  onResendDraft: () => void
  /** 公众号已发布后的「重新发布」：新建草稿并继续发表。 */
  onPublishNow?: () => void
  onUndoPublished: () => void
  onEditWechat: () => void
  /** 小红书：打开发布资料（话题 / 地点 / 合集 / 活动）。 */
  onEditXhs?: () => void
}

export function PublishPreviewPane({
  draft,
  platform,
  accountReady,
  busy,
  onPublish,
  onGroupSendChange,
  onPreview,
  onResendDraft,
  onPublishNow,
  onUndoPublished,
  accountName,
  accountAvatarUrl,
  publishRecords = [],
  onEditWechat,
  onEditXhs,
}: PublishPreviewPaneProps) {
  // 小红书用哪种视图（笔记预览 / 封面预览）属于「这一列怎么看」，与选中哪一篇无关：
  // 放在组件内、不落 URL，换文章时保持当前视图。钩子必须在 !draft 的早返回之前。
  const [xhsView, setXhsView] = useState<XhsPreviewView>('note')
  const [historyOpen, setHistoryOpen] = useState(false)

  if (!draft) {
    return (
      <aside className="flex w-[420px] shrink-0 flex-col border-l border-border">
        <Empty className="m-auto">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Send aria-hidden />
            </EmptyMedia>
            <EmptyTitle>没有选中文章</EmptyTitle>
            <EmptyDescription>点左边任意一篇，这里会显示它发出去的样子。</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </aside>
    )
  }

  const { title, record, snapshot, mount } = draft
  const isWechat = platform === 'wechat_mp'
  const fields = mount.wechatFields
  const xhsFields = mount.xhsFields
  // 正文按平台分别转化，和「复制正文」、真正的发布取同一份结果
  const content = publishContentOf(platform, record, title)
  // 封面预览是「手机外壳」，要撑满整列；笔记预览与公众号文章按内容滚动
  const fillsHeight = !isWechat && xhsView === 'cover'
  const status = mount.status
  const tiptapContent = typeof record.tiptapContent === 'string' ? record.tiptapContent : ''
  const milkContent = typeof record.milkContent === 'string' ? record.milkContent : ''
  const needsPush = status === 'mounted' || status === 'failed'
  const awaiting = status === 'draft' || status === 'awaiting_confirm' || status === 'manual'
  const PushIcon = status === 'failed' ? RotateCw : Send

  // 小红书的平台上限：复制粘贴流里超限只能在创作页被截断，提前看到才好回头精简。
  const titleChars = (xhsFields?.title?.trim() || title).trim().length
  const bodyChars = (xhsFields?.body?.trim() || content.body).replace(/\s/g, '').length
  const overLimit =
    !isWechat &&
    (titleChars > XHS_TITLE_LIMIT || bodyChars > XHS_BODY_LIMIT || snapshot.images.length > XHS_IMAGE_LIMIT)

  return (
    <aside className="flex w-[420px] shrink-0 flex-col border-l border-border">
      {/* 表头与中间列那条工具行统一 min-h-12：没有主操作按钮的状态（已发布）不会缩成
          一窄条，两列分隔线才对得上。右侧固定 420px —— 公众号正文在其中约 388px，
          接近实测的手机视口 390px，预览才不会横向撑开走样。 */}
      <div className="flex min-h-12 items-center gap-2 border-b border-border px-4 py-2">
        {/* 公众号只有一种样子（文章页），留一个「预览」标签；小红书有两种（点进去 /
            被刷到），标签位置直接放视图切换 —— 再叠一个「预览」就重复了。 */}
        {isWechat ? (
          <span className="text-label text-muted-foreground">预览</span>
        ) : (
          <SegmentedTabs
            size="sm"
            fill={false}
            value={xhsView}
            options={XHS_VIEW_OPTIONS}
            onChange={setXhsView}
            ariaLabel="切换预览视图"
          />
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {isWechat && (needsPush || awaiting) && onGroupSendChange ? (
            <label
              className="flex cursor-pointer items-center gap-1.5 text-label text-muted-foreground"
              title="开启后发表会推送给关注者并占用公众号群发次数；关闭只生成文章链接"
            >
              <Switch
                size="sm"
                checked={fields?.groupSend === true}
                disabled={busy}
                onCheckedChange={value => onGroupSendChange(value === true)}
                aria-label="群发通知"
              />
              群发通知
            </label>
          ) : null}
          {!isWechat && needsPush ? (
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              disabled={busy}
              aria-busy={busy}
              title="把图片、标题与正文填进该账号的图文编辑页"
              onClick={onPublish}
            >
              {busy ? <Spinner className="motion-reduce:animate-none" aria-label="处理中" /> : <PushIcon key="idle" aria-hidden />}
              {busy ? '处理中…' : status === 'failed' ? '重试填入' : '填入草稿'}
            </Button>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost"
            className="text-muted-foreground"
            aria-label="发布记录"
            title="发布记录"
            onClick={() => setHistoryOpen(true)}
          >
            <History aria-hidden />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon-sm"
                variant="ghost"
                className="text-muted-foreground"
                aria-label="更多操作"
                title="更多操作"
              >
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              {isWechat && (needsPush || awaiting) ? (
                <DropdownMenuItem disabled={!accountReady} onSelect={onPreview}>
                  <Eye aria-hidden />
                  预览
                </DropdownMenuItem>
              ) : null}
              {isWechat ? (
                <DropdownMenuItem onSelect={onEditWechat}>
                  <FilePenLine aria-hidden />
                  发布资料
                </DropdownMenuItem>
              ) : onEditXhs ? (
                <DropdownMenuItem onSelect={onEditXhs}>
                  <FilePenLine aria-hidden />
                  发布资料（话题 / 地点 / 合集 / 活动）
                </DropdownMenuItem>
              ) : null}
              {isWechat && status === 'published' && onPublishNow ? (
                <DropdownMenuItem onSelect={onPublishNow}>
                  <RotateCw aria-hidden />
                  重新发布（新建草稿）
                </DropdownMenuItem>
              ) : null}
              {isWechat && (needsPush || awaiting || status === 'published') ? (
                <DropdownMenuItem onSelect={onResendDraft}>
                  {status === 'failed'
                    ? '重试推送草稿'
                    : status === 'published'
                      ? '重新推送草稿'
                      : awaiting
                        ? '重新保存草稿'
                        : '保存草稿'}
                </DropdownMenuItem>
              ) : null}
              {!isWechat && (awaiting || status === 'published') ? (
                <DropdownMenuItem onSelect={onResendDraft}>重新发送到草稿</DropdownMenuItem>
              ) : null}
              {canUndoManualPublished(mount) ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onUndoPublished}>
                    <Undo2 aria-hidden />
                    撤销已发布
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* 预览本体：两个平台垫同一层浅底，让它像一张独立卡片 —— 公众号是文章页，
          小红书是笔记详情页。 */}
      {isWechat ? (
        <WechatPreviewBody
          title={fields?.title ?? title}
          authorName={fields?.author ?? ''}
          accountName={accountName}
          accountAvatarUrl={accountAvatarUrl}
          editorType={fields?.bodyText ? 'tiptap' : content.editorType}
          tiptapContent={fields?.bodyText ? plainWechatBody(fields.bodyText) : replaceWechatImages(tiptapContent, fields?.imageUrls)}
          imageUrls={fields?.imageUrls}
          milkContent={milkContent}
          photos={draftPhotosOf(record)}
          publishedAt={snapshot.savedAt || undefined}
        />
      ) : (
        <ScrollArea className="min-h-0 flex-1 bg-muted/40" contentClassName="p-4 flex flex-col" scrollable={!fillsHeight}>
          <XhsNotePreview
            className={fillsHeight ? 'h-full' : undefined}
            title={xhsFields?.title?.trim() || title}
            view={xhsView}
            body={xhsFields?.body?.trim() || content.body}
            images={snapshot.images.map((image) => image.displayUrl)}
            accountName={accountName}
            accountAvatarUrl={accountAvatarUrl}
            metaLabel={snapshot.savedAt ? formatSavedAt(snapshot.savedAt) : undefined}
            topics={mount.xhsFields?.topics}
            location={mount.xhsFields?.location?.name}
            collection={mount.xhsFields?.collection?.name}
            activity={mount.xhsFields?.activity?.activityName}
          />
        </ScrollArea>
      )}

      {/* 公众号封面已收进表头的「封面」入口（Popover）；小红书没有开放接口，留下的
          是上限提示 + 一句怎么发。 */}
      {isWechat ? null : (
        <div className="flex flex-col gap-2 border-t border-border px-4 py-3">
          <p className={cn('text-label-sm', overLimit ? 'text-destructive' : 'text-muted-foreground')}>
            标题 {titleChars}/{XHS_TITLE_LIMIT} 字 · 正文 {bodyChars}/{XHS_BODY_LIMIT} 字 ·{' '}
            {snapshot.images.length}/{XHS_IMAGE_LIMIT} 张图
            {overLimit ? '：超出的部分填入时会按上限截断，建议先精简' : ''}
          </p>
          <p className="text-label-sm text-muted-foreground">
            话题 {mount.xhsFields?.topics?.length ?? 0} 个
            {mount.xhsFields?.location?.name ? ` · 地点 ${mount.xhsFields.location.name}` : ''}
            {mount.xhsFields?.collection?.name ? ` · 合集 ${mount.xhsFields.collection.name}` : ''}
            {mount.xhsFields?.activity?.activityName ? ` · 活动 ${mount.xhsFields.activity.activityName}` : ''}
            {onEditXhs ? (
              <Button type="button" size="sm" variant="link" className="ml-1 h-auto p-0 text-label-sm" onClick={onEditXhs}>
                编辑发布资料
              </Button>
            ) : null}
          </p>
          <div className="flex gap-2 rounded-md bg-muted/50 px-2.5 py-2 text-label-sm leading-relaxed text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0 opacity-70" aria-hidden />
            <span>
              小红书没有开放发布接口：点「填入草稿」会把图片、标题、正文与发布资料（话题 / 地点 / 合集 / 活动）填进该账号的创作页（应用内网页），
              你再手动点「发布」；完成后回来点「已发布」。想再存一次，随时点「重新发送到草稿」。
            </span>
          </div>
        </div>
      )}
      <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>发布记录</DialogTitle>
            <DialogDescription className="break-words">{title}</DialogDescription>
          </DialogHeader>
          <div className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto">
            <div className="rounded-md border border-border p-3">
              <div className="flex items-center justify-between gap-2 text-label">
                <span className="font-medium">当前挂载</span>
                <span className="text-muted-foreground">{MOUNT_STATUS_TEXT[status]}</span>
              </div>
              <p className="mt-1 text-label-sm text-muted-foreground">
                {accountName}
                {mount.remoteId ? ` · 草稿 ${mount.remoteId}` : ''}
                {mount.publishedAt ? ` · ${formatPublishTime(mount.publishedAt)}` : ''}
              </p>
            </div>
            {publishRecords.length === 0 ? (
              <p className="px-1 py-4 text-center text-label text-muted-foreground">
                还没有发布记录。通过 Emulsion 发布成功，或在发布助手里点「已发布」后会记在这里。
              </p>
            ) : (
              [...publishRecords]
                .sort((a, b) => b.publishedAt - a.publishedAt)
                .map((record) => (
                  <div key={record.id} className="rounded-md border border-border p-3">
                    <div className="flex items-center justify-between gap-2 text-label">
                      <span className="font-medium">
                        {record.source === 'platform' ? '平台回执' : '手动确认'}
                      </span>
                      <span className="text-muted-foreground">{formatPublishTime(record.publishedAt)}</span>
                    </div>
                    <p className="mt-1 truncate text-label-sm text-muted-foreground">
                      {record.accountName || record.accountHandle}
                      {record.title ? ` · ${record.title}` : ''}
                      {record.draftId ? ` · 草稿 ${record.draftId}` : ''}
                    </p>
                    {record.link ? (
                      <Button asChild size="sm" variant="outline" className="mt-2">
                        <a href={record.link} target="_blank" rel="noreferrer">打开文章</a>
                      </Button>
                    ) : null}
                  </div>
                ))
            )}
          </div>
        </DialogContent>
      </Dialog>
    </aside>
  )
}
