'use client'

import {
  Check,
  CircleAlert,
  Clock,
  ExternalLink,
  Image as ImageIcon,
  MoreHorizontal,
  RotateCw,
  Send,
  Trash2,
  Undo2,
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
  onSelect: () => void
  onPublish: () => void
  /** 重新把当前内容发送到平台草稿（可重复；公众号走只建草稿、小红书重填编辑页）。 */
  onResendDraft: () => void
  /** 小红书「一键发布」：在创作页点发布（卡片内会先弹确认）。 */
  onPublishNow: () => void
  /** 小红书「接口直连自检」：探测签名/接口是否可用。 */
  onProbeApi: () => void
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
  onSelect,
  onPublish,
  onResendDraft,
  onPublishNow,
  onProbeApi,
  onMarkPublished,
  onUndoPublished,
  onCopyText,
  onOpenBackend,
  onUnmount,
}: PublishDraftCardProps) {
  const isWechat = platform === 'wechat_mp'
  const status = mount.status
  const thumbnail = snapshot.images[0]?.displayUrl
  const awaiting = status === 'draft' || status === 'awaiting_confirm' || status === 'manual'
  const needsPush = status === 'mounted' || status === 'failed'

  // 两个平台的主操作都是「把这篇交到平台侧」，只是落地方式不同：公众号走接口建草稿后
  // 由 Go 侧点发表并弹二维码；小红书走 CDP 把图片 / 标题 / 正文填进图文编辑页。
  const pushLabel =
    status === 'failed' ? (isWechat ? '重试' : '重试保存草稿') : '保存草稿'
  const PushIcon = status === 'failed' ? RotateCw : Send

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
              {mount.remoteId ? (
                <>
                  <span aria-hidden>·</span>
                  <span className="truncate">远程 ID {mount.remoteId}</span>
                </>
              ) : null}
            </span>
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
          {needsPush ? (
            <Button
              size="sm"
              variant={isWechat ? 'default' : 'outline'}
              className="gap-1.5"
              disabled={busy || (isWechat && !accountReady)}
              aria-busy={busy}
              title={isWechat && !accountReady ? '该公众号账号还没登录' : undefined}
              onClick={onResendDraft}
            >
              {busy ? <Spinner className="motion-reduce:animate-none" aria-label="处理中" /> : <PushIcon key="idle" aria-hidden />}
              {busy ? '处理中…' : pushLabel}
            </Button>
          ) : null}

          {awaiting ? (
            <>
              {isWechat ? (
                <Button size="sm" variant="default" className="gap-1.5" disabled={busy} onClick={onPublishNow}>
                  <Send aria-hidden />
                  发布（扫码）
                </Button>
              ) : null}
              <Button size="sm" variant="outline" className="gap-1.5" disabled={busy} onClick={onMarkPublished}>
                <Check aria-hidden />
                已发表
              </Button>
              <Button size="sm" variant="ghost" className="gap-1.5" onClick={onOpenBackend}>
                <ExternalLink aria-hidden />
                {isWechat ? '去后台确认' : '去创作页'}
              </Button>
            </>
          ) : null}

          {/* 草稿已建 / 待确认 / 已发表后，仍允许把当前内容**再次发送到草稿**（可重复）。 */}
          {awaiting || status === 'published' ? (
            <Button
              size="sm"
              variant="ghost"
              className="gap-1.5"
              disabled={busy}
              title={isWechat ? '重新建一份草稿（可重复）' : '重新把当前内容填进创作页草稿（可重复）'}
              onClick={onResendDraft}
            >
              <RotateCw aria-hidden />
              {isWechat ? '重新发送到草稿' : '再次存草稿'}
            </Button>
          ) : null}

          {canUndoManualPublished(mount) ? (
            <Button size="sm" variant="outline" className="gap-1.5" disabled={busy}
              title="撤销本地已发表标记，恢复之前的工作流状态；不撤回平台内容"
              onClick={onUndoPublished}>
              <Undo2 aria-hidden />
              撤销已发表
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
                <AlertDialogHeader>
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
            <DropdownMenuContent align="end" className="min-w-44">
              <DropdownMenuItem onSelect={onSelect}>在右侧预览这篇</DropdownMenuItem>
              <DropdownMenuItem onSelect={onCopyText}>复制标题与正文</DropdownMenuItem>
              <DropdownMenuItem onSelect={onOpenBackend}>
                打开该账号后台（{MOUNT_PLATFORM_LABEL[platform]}）
              </DropdownMenuItem>
              {isWechat && !needsPush ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onPublish}>重新保存草稿</DropdownMenuItem>
                </>
              ) : null}
              {!isWechat ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onProbeApi}>接口直连自检</DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>

          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                size="icon-sm"
                variant="ghost"
                className="text-muted-foreground"
                aria-label="取消挂载"
                title="取消挂载"
              >
                <Trash2 aria-hidden />
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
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
