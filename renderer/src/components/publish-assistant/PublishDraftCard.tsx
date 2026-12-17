'use client'

import { useState } from 'react'

import { Unlink } from 'lucide-react'

import {
  Check,
  CircleAlert,
  Clock,
  Eye,
  FilePenLine,
  Image as ImageIcon,
  MoreHorizontal,
  RotateCw,
  Send,
  Trash2,
} from 'lucide-react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  MOUNT_PLATFORM_LABEL,
  MOUNT_STATUS_TEXT,
  canUndoManualPublished,
  type MountPlatform,
  type MountStatus,
  type PlatformMount,
} from '@/lib/article-sync/platform-mounts'
import { formatSavedAt, type DraftPublishSnapshot } from '@/lib/article-sync/publish-draft'
import { cn } from '@/lib/utils'

/**
 * 发布助手里的一行「文章 × 账号」。
 *
 * 为什么每种状态都要有明确出口：发布不是一次调用就完事的动作 —— 公众号只建草稿，
 * 真正群发要在后台点「发表」并扫码；小红书没有开放接口，主操作是把内容填进它的图文
 * 编辑页（`app_xhs_draft.go`），发表那一下同样在网页里。这两步都在浏览器里完成，所以
 * 卡片必须能让用户回来「确认已发表」，否则会一直挂在「待扫码确认 / 草稿已建」。
 *
 * 结构上只有两个可点区域：左侧一整块是**选中**（点一下右侧看这篇的发布预览），
 * 右侧一排是**动作**。上一版把预览展开在行内，列表被撑成高低不齐的一串，也没法
 * 「一列挑、一列看」。
 */
export interface PublishDraftCardProps {
  title: string
  snapshot: DraftPublishSnapshot
  mount: PlatformMount
  platform: MountPlatform
  /** 该账号当前是否持有可发布会话（公众号未登录时不该允许推送）。 */
  accountReady: boolean
  busy: boolean
  /** 是否正在右侧预览这一篇。 */
  selected: boolean
  /** 这篇文章在该账号下已经成功发出去过的次数（平台回执），用于提示「这是重发」。 */
  publishedCount?: number
  onSelect: () => void
  onPublish: () => void
  /** 重新把当前内容发送到平台草稿（可重复；公众号走只建草稿、小红书重填编辑页）。 */
  onResendDraft: () => void
  /** 小红书「一键发布」：在创作页点发布（卡片内会先弹确认）。 */
  onPublishNow: () => void
  /** 小红书「接口直连自检」：探测签名/接口是否可用。 */
  onProbeApi: () => void
  /** 小红书「发布资料」：话题 / 地点 / 合集 / 活动。 */
  onEditXhs: () => void
  /** 公众号：打开微信扫码预览。 */
  onPreview: () => void
  onMarkPublished: () => void
  onUndoPublished: () => void
  onCopyText: () => void
  onOpenBackend: () => void
  onUnmount: () => void
}

export function MountStatusBadge({ status, platform, message }: {
  status: MountStatus
  platform: MountPlatform
  message?: string
}) {
  const pending = status === 'awaiting_confirm' || status === 'manual' || status === 'draft'
  const variant = status === 'failed' ? 'destructive' : pending ? 'secondary' : 'outline'
  const Icon = status === 'failed' ? CircleAlert : status === 'published' ? Check : pending ? Clock : null
  const label = status === 'awaiting_confirm' && platform === 'xiaohongshu' ? '待确认' : MOUNT_STATUS_TEXT[status]
  const className = cn('gap-1', status === 'published' && 'text-primary', status === 'mounted' && 'text-muted-foreground')
  const content = <>{Icon && <Icon aria-hidden />}{label}</>
  if (!message?.trim()) return <Badge variant={variant} className={className}>{content}</Badge>

  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge asChild variant={variant} className={cn(className, 'relative cursor-help pointer-events-auto')}>
            <button type="button" aria-label={`${label}：查看详情`}>{content}</button>
          </Badge>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6} className="max-w-sm whitespace-pre-wrap break-words text-label leading-relaxed">
          {message}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export function PublishDraftCard({
  title,
  snapshot,
  mount,
  platform,
  accountReady,
  busy,
  selected,
  publishedCount = 0,
  onSelect,
  onResendDraft,
  onPublishNow,
  onProbeApi,
  onEditXhs,
  onPreview,
  onMarkPublished,
  onUndoPublished,
  onCopyText,
  onOpenBackend,
  onUnmount,
}: PublishDraftCardProps) {
  const [unmountOpen, setUnmountOpen] = useState(false)
  const isWechat = platform === 'wechat_mp'
  const status = mount.status
  const thumbnail = snapshot.images[0]?.displayUrl
  const awaiting = status === 'draft' || status === 'awaiting_confirm' || status === 'manual'
  const needsPush = status === 'mounted' || status === 'failed'

  // 两个平台的主操作都是「把这篇交到平台侧」，只是落地方式不同：公众号走接口建草稿后
  // 由 Go 侧点发表并弹二维码；小红书走 CDP 把图片 / 标题 / 正文填进图文编辑页。
  // 行内只保留一个主操作 + 一个关键确认，其余动作收进「更多」：列表不再被按钮撑乱。
  const draftLabel =
    status === 'failed' ? (isWechat ? '重试保存草稿' : '重试填入') : isWechat ? '保存草稿' : '填入草稿'
  const publishLabel =
    status === 'failed' ? '重试发布' : status === 'awaiting_confirm' ? '继续发布' : '发布'
  const PushIcon = status === 'failed' ? RotateCw : Send
  const PublishIcon = status === 'failed' ? RotateCw : Send

  return (
    <li
      className={cn(
        'overflow-hidden rounded-lg border bg-card transition-colors',
        // 焦点指示画在**整条卡片**上：Tab 进来时真正被聚焦的是左侧「选中」按钮，但它只覆盖
        // 文字块那一小块，框住半条卡片看起来像聚焦了另一个元素。用 `has-[:focus-visible]` 把环
        // 提到 <li>（只在键盘焦点时点亮，鼠标点击不点亮），里面的动作按钮仍各自带自己的焦点环。
        'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
        selected ? 'border-primary/60 bg-muted/40' : 'border-border',
      )}
    >
      <div className="flex items-start gap-2 p-2.5">
        <div className="relative flex min-w-0 flex-1 items-start gap-3 rounded-md p-1 text-left">
          {/* 选择文章的按钮与角标按钮互为兄弟，避免在 button 里嵌套可聚焦控件。 */}
          <Button
            type="button"
            variant="unstyled"
            size="none"
            onClick={onSelect}
            aria-label={`预览：${title}`}
            aria-current={selected ? 'true' : undefined}
            className="absolute inset-0 rounded-md hover:bg-muted/60"
          />
          <span className="pointer-events-none relative size-12 shrink-0 overflow-hidden rounded-md border border-border bg-muted">
            {thumbnail ? (
              <img src={thumbnail} alt="" className="size-full object-cover" loading="lazy" />
            ) : (
              <span className="flex size-full items-center justify-center text-muted-foreground">
                <ImageIcon size={18} aria-hidden />
              </span>
            )}
          </span>

          <span className="pointer-events-none relative min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-ui font-medium" title={title}>
                {title}
              </span>
              <MountStatusBadge status={status} platform={platform} message={mount.message} />
            </span>
            <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-label-sm text-muted-foreground">
              <span>{formatSavedAt(snapshot.savedAt)}更新</span>
              <span aria-hidden>·</span>
              <span>{snapshot.characters} 字</span>
              <span aria-hidden>·</span>
              <span>{snapshot.images.length} 图</span>
              {!isWechat && mount.xhsFields ? (
                <>
                  {(mount.xhsFields.topics?.length ?? 0) > 0 ? (
                    <>
                      <span aria-hidden>·</span>
                      <span>话题 {mount.xhsFields.topics?.length}</span>
                    </>
                  ) : null}
                  {mount.xhsFields.location?.name ? (
                    <>
                      <span aria-hidden>·</span>
                      <span className="truncate">地点 {mount.xhsFields.location.name}</span>
                    </>
                  ) : null}
                  {mount.xhsFields.collection?.name ? (
                    <>
                      <span aria-hidden>·</span>
                      <span className="truncate">合集 {mount.xhsFields.collection.name}</span>
                    </>
                  ) : null}
                  {mount.xhsFields.activity?.activityName ? (
                    <>
                      <span aria-hidden>·</span>
                      <span className="truncate">活动 {mount.xhsFields.activity.activityName}</span>
                    </>
                  ) : null}
                </>
              ) : null}
              {publishedCount > 0 ? (
                <>
                  <span aria-hidden>·</span>
                  <span>已发布过 {publishedCount} 次</span>
                </>
              ) : null}
              {mount.remoteId ? (
                <>
                  <span aria-hidden>·</span>
                  <span className="truncate">远程 ID {mount.remoteId}</span>
                </>
              ) : null}
            </span>
          </span>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-1">
          {isWechat ? (
            needsPush || awaiting ? (
              <Button
                size="sm"
                className="gap-1.5"
                disabled={busy || !accountReady}
                aria-busy={busy}
                title={!accountReady ? '该公众号账号还没登录' : publishLabel}
                onClick={onPublishNow}
              >
                {busy ? <Spinner className="motion-reduce:animate-none" aria-label="处理中" /> : <PublishIcon aria-hidden />}
                {busy ? '处理中…' : publishLabel}
              </Button>
            ) : null
          ) : needsPush ? (
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              disabled={busy}
              aria-busy={busy}
              title="把图片、标题与正文填进该账号的图文编辑页"
              onClick={onResendDraft}
            >
              {busy ? <Spinner className="motion-reduce:animate-none" aria-label="处理中" /> : <PushIcon key="idle" aria-hidden />}
              {busy ? '处理中…' : draftLabel}
            </Button>
          ) : null}

          {!isWechat && awaiting ? (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  size="sm"
                  variant="default"
                  className="gap-1.5"
                  disabled={busy}
                  aria-busy={busy}
                  title="通过接口提交并发布这篇小红书笔记（不可撤销）"
                >
                  {busy ? <Spinner className="motion-reduce:animate-none" aria-label="处理中" /> : <Send key="idle" aria-hidden />}
                  {busy ? '处理中…' : '发布'}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader icon={Send}>
                  <AlertDialogTitle>发布这篇小红书笔记？</AlertDialogTitle>
                  <AlertDialogDescription>
                    会通过接口提交并发布这篇小红书笔记。发布不可撤销，确认后请勿重复点击。
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>取消</AlertDialogCancel>
                  <AlertDialogAction onClick={onPublishNow}>确认发布</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}

          {awaiting ? (
            <Button size="sm" variant="outline" className="gap-1.5" disabled={busy} onClick={onMarkPublished}>
              <Check aria-hidden />
              已发布
            </Button>
          ) : null}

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
              {!isWechat ? (
                <DropdownMenuItem onSelect={onEditXhs}>
                  <FilePenLine aria-hidden />
                  发布资料（话题 / 地点 / 合集 / 活动）
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onSelect={onCopyText}>复制标题与正文</DropdownMenuItem>
              <DropdownMenuItem onSelect={onOpenBackend}>
                {isWechat ? '去后台确认' : '去创作页'}（{MOUNT_PLATFORM_LABEL[platform]}）
              </DropdownMenuItem>
              {isWechat && status === 'published' ? (
                <DropdownMenuItem onSelect={onPublishNow}>
                  <RotateCw aria-hidden />
                  重新发布（新建草稿）
                </DropdownMenuItem>
              ) : null}
              {isWechat && (needsPush || awaiting || status === 'published') ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onResendDraft}>
                    {status === 'failed' ? '重试保存草稿' : status === 'published' ? '重新推送草稿' : awaiting ? '重新保存草稿' : '保存草稿'}
                  </DropdownMenuItem>
                </>
              ) : null}
              {!isWechat && (awaiting || status === 'published') ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onResendDraft}>再次存草稿</DropdownMenuItem>
                </>
              ) : null}
              {canUndoManualPublished(mount) ? (
                <DropdownMenuItem onSelect={onUndoPublished}>撤销已发布</DropdownMenuItem>
              ) : null}
              {!isWechat ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onProbeApi}>接口直连自检</DropdownMenuItem>
                </>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setUnmountOpen(true)}>
                <Trash2 aria-hidden />
                取消挂载
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <AlertDialog open={unmountOpen} onOpenChange={setUnmountOpen}>
            <AlertDialogContent>
              <AlertDialogHeader icon={Unlink}>
                <AlertDialogTitle>取消挂载「{title}」？</AlertDialogTitle>
                <AlertDialogDescription>
                  只解除「这篇要发到 {MOUNT_PLATFORM_LABEL[platform]} ·{' '}
                  {mount.accountName || '当前账号'}」的指派；本地文章与已经发出去的内容都不动。
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>保留挂载</AlertDialogCancel>
                <AlertDialogAction onClick={onUnmount}>取消挂载</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>
    </li>
  )
}
