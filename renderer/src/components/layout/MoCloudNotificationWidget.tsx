import { useCallback, useEffect, useState } from 'react'
import { Bell, ChevronRight, ExternalLink, Gift, Loader2, Megaphone, X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { MarkdownView } from '@/components/ui/MarkdownView'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { claimCloudQuota, getCloudActivities, reportCloudActivityViewed, type CloudActivity } from '@/lib/official/cloud'
import { loadOfficialSession } from '@/lib/official/cloud-session'
import { topLayerZClass } from '@/lib/ui/overlay-layers'
import { useCloudService } from '@/store/cloud-service'
import { usePreferences } from '@/store/preferences'

const DISMISSED_KEY = 'mo-cloud-dismissed-notifications'

export interface MoCloudNotificationWidgetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * 标题栏「通知」入口（挂在最小化按钮左侧）：接收来自官网（MO云）的云活动消息，
 * 新用户空间领取、公告与功能推广等都从这里统一触达。
 *
 * 列表只出标题，点标题才打开详情弹窗——正文支持 Markdown（官网后台的「描述」
 * 字段按 GFM 渲染，裸 HTML 不生效）。数据来自官网 `/api/cloud/activities`。
 */
function activityIcon(kind: string) {
  return kind === 'quota' ? Gift : kind === 'announcement' ? Megaphone : Bell
}

function dismissedFor(username: string): string[] {
  try {
    const raw = localStorage.getItem(`${DISMISSED_KEY}:${username}`)
    const value = raw ? JSON.parse(raw) : []
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function MoCloudNotificationWidget({ open, onOpenChange }: MoCloudNotificationWidgetProps) {
  const language = usePreferences((state) => state.language)
  const service = useCloudService((state) => state.service)
  const { user: officialUser, isAuthenticated } = useOfficialAuth()
  const navigate = useNavigate()
  const [activities, setActivities] = useState<CloudActivity[]>([])
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [detailId, setDetailId] = useState<string | null>(null)

  const visible = service === 'mo' && isAuthenticated && Boolean(officialUser?.username)
  const username = officialUser?.username ?? ''
  const label = language === 'zh' ? '通知' : 'Notifications'

  const refresh = useCallback(async () => {
    if (!visible) return
    setLoading(true)
    try {
      const result = await getCloudActivities()
      const dismissed = dismissedFor(username)
      setActivities(result.items.filter((item) => item.action.type === 'claim-quota' || !dismissed.includes(item.id)))
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [username, visible])

  useEffect(() => {
    if (!visible) {
      // 退出 MO云 / 登出后清空，避免残留上一个账号的通知。
      setActivities([])
      setFailed(false)
      return
    }
    void refresh()
  }, [visible, refresh])

  // 每次展开都拉一次：通知是官网随时可能在变的，缓存住的未读会骗人。
  useEffect(() => {
    if (open && visible) void refresh()
  }, [open, visible, refresh])

  useEffect(() => {
    const handleQuotaChanged = () => { void refresh() }
    window.addEventListener('mo-cloud-quota-changed', handleQuotaChanged)
    return () => window.removeEventListener('mo-cloud-quota-changed', handleQuotaChanged)
  }, [refresh])

  // 标题栏入口不在 Sidebar 的互斥逻辑里；点外部收起与 Esc 收起原先在这里手写，
  // 改用 Radix Popover（portal 到 body，见下方层级注释）后交给它的 DismissableLayer。

  const handleAction = async (activity: CloudActivity) => {
    setBusyId(activity.id)
    try {
      if (activity.action.type === 'claim-quota') {
        const quota = await claimCloudQuota()
        window.dispatchEvent(new Event('mo-cloud-quota-changed'))
        toast.success(language === 'zh' ? `已领取 ${formatBytes(quota.quotaBytes)} 云存储空间` : `Claimed ${formatBytes(quota.quotaBytes)} of cloud storage`)
        await refresh()
      } else if (activity.action.type === 'open-cloud-library') {
        setDetailId(null)
        onOpenChange(false)
        navigate('/library')
      } else if (activity.action.type === 'open-official-site') {
        const session = await loadOfficialSession()
        if (session?.base_url) window.open(`${session.base_url.replace(/\/+$/, '')}${activity.action.path}`, '_blank', 'noopener,noreferrer')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : (language === 'zh' ? '操作失败，请稍后重试' : 'Action failed, please try again'))
    } finally {
      setBusyId(null)
    }
  }

  const dismiss = (activity: CloudActivity) => {
    if (!username || activity.action.type === 'claim-quota') return
    const next = [...new Set([...dismissedFor(username), activity.id])]
    localStorage.setItem(`${DISMISSED_KEY}:${username}`, JSON.stringify(next))
    setActivities((current) => current.filter((item) => item.id !== activity.id))
    setDetailId((current) => (current === activity.id ? null : current))
  }

  // 入口常驻：标题栏的通知按钮不因登录态消失（未连接 MO 云时弹层给出提示），
  // 侧面/位置稳定，未读角标仍只在真有活动时出现。
  const unread = activities.length
  const buttonLabel = unread > 0 ? `${label} (${unread})` : label
  const detail = detailId ? activities.find((activity) => activity.id === detailId) ?? null : null

  const openDetail = (activity: CloudActivity) => {
    onOpenChange(false)
    setDetailId(activity.id)
    // 阅读事件只在真正打开正文时上报（不再随铃铛展开批量记）。fire-and-forget：
    // 上报失败不该让弹窗打不开，静默 catch 即可。
    void reportCloudActivityViewed(activity.id).catch(() => {})
  }

  return (
    <>
      {/* 浮层本体 portal 到 body（Popover 自带 Portal），并取顶层档：它原先挂在标题栏
          （relative z-10 自成层叠上下文）里、只给 z-30，任何 z-50 起的弹窗与 z-[70]+ 的
          整页预览层都能把它盖住。开合、点外部收起、Esc 收起都交给 Popover。 */}
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            className="window-no-drag relative h-full w-10 rounded-none text-muted-foreground hover:bg-secondary hover:text-foreground"
            aria-label={buttonLabel}
            title={buttonLabel}
          >
            <Bell className="size-[15px]" />
            {unread > 0 && (
              <span
                aria-hidden
                className="absolute right-1.5 top-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-emerald-500 px-1 text-[9px] font-semibold leading-none text-white"
              >
                {unread > 9 ? '9+' : unread}
              </span>
            )}
          </Button>
        </PopoverTrigger>

        <PopoverContent
          side="bottom"
          align="end"
          sideOffset={4}
          className={`desktop-dialog-surface w-[300px] gap-0 rounded-xl border p-3 shadow-2xl ring-0 ${topLayerZClass}`}
          style={{ backgroundColor: 'var(--popover)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between gap-2 border-b pb-2" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground"><Bell size={14} /> {label}</div>
            <Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground" onClick={() => onOpenChange(false)} aria-label="Close"><X /></Button>
          </div>
          <div className="mt-2 flex max-h-[300px] flex-col gap-1 overflow-y-auto">
            {!visible ? <p className="px-1 py-3 text-xs text-muted-foreground">{language === 'zh' ? '连接 MO 云后可查看云活动通知' : 'Connect MO Cloud to see cloud notifications'}</p> : loading ? <div className="flex items-center gap-2 px-1 py-4 text-xs text-muted-foreground"><Loader2 size={13} className="animate-spin" /> {language === 'zh' ? '正在加载通知' : 'Loading notifications'}</div> : failed ? <p className="px-1 py-3 text-xs text-muted-foreground">{language === 'zh' ? '暂时无法获取通知' : 'Notifications are unavailable'}</p> : activities.length === 0 ? <p className="px-1 py-3 text-xs text-muted-foreground">{language === 'zh' ? '暂无通知' : 'No notifications'}</p> : activities.map((activity) => {
              const ActivityIcon = activityIcon(activity.kind)
              return (
                <Button
                  key={activity.id}
                  type="button"
                  variant="ghost"
                  onClick={() => openDetail(activity)}
                  className="h-auto w-full items-center justify-start gap-2 rounded-lg px-2 py-2 text-left text-xs font-normal hover:bg-secondary"
                  aria-label={activity.title}
                >
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full text-emerald-500" style={{ backgroundColor: 'var(--secondary)' }}><ActivityIcon size={13} /></span>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{activity.title}</span>
                  <ChevronRight size={13} className="shrink-0 text-muted-foreground" />
                </Button>
              )
            })}
          </div>
        </PopoverContent>
      </Popover>

      <NotificationDetailDialog
        activity={detail}
        language={language}
        busy={busyId != null && detail != null && busyId === detail.id}
        onClose={() => setDetailId(null)}
        onAction={handleAction}
        onDismiss={dismiss}
      />
    </>
  )
}

function NotificationDetailDialog({
  activity,
  language,
  busy,
  onClose,
  onAction,
  onDismiss,
}: {
  activity: CloudActivity | null
  language: 'zh' | 'en'
  busy: boolean
  onClose: () => void
  onAction: (activity: CloudActivity) => void | Promise<void>
  onDismiss: (activity: CloudActivity) => void
}) {
  // Escape 关闭、焦点陷阱、滚动锁定与 portal 都由 Nova Dialog（Radix）负责，
  // 原先手写的 window keydown 监听已删除；activity 为 null 时不渲染任何内容。
  if (typeof document === 'undefined' || !activity) return null

  const Icon = activityIcon(activity.kind)
  const action = activity.action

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
        className={`desktop-dialog-surface flex max-h-[80vh] w-full sm:max-w-lg flex-col gap-0 overflow-hidden rounded-xl border border-border bg-popover p-0 text-popover-foreground shadow-2xl ${topLayerZClass}`}
      >
        <DialogHeader className="flex flex-row items-start gap-2.5 border-b border-border px-5 py-3">
          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-secondary text-emerald-500"><Icon size={15} /></span>
          <DialogTitle className="min-w-0 flex-1 text-sm font-medium leading-7">{activity.title}</DialogTitle>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            className="shrink-0 text-muted-foreground"
            aria-label={language === 'zh' ? '关闭' : 'Close'}
          >
            <X className="size-[14px]" />
          </Button>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {activity.description.trim() ? (
            <MarkdownView className="text-[13px] leading-relaxed text-foreground [&_p]:whitespace-pre-wrap">
              {activity.description}
            </MarkdownView>
          ) : (
            <p className="text-xs text-muted-foreground">{language === 'zh' ? '暂无详细内容' : 'No further details'}</p>
          )}
        </div>

        {(action && action.type !== 'none') || activity.dismissible ? (
          <DialogFooter className="mx-0 mb-0 flex flex-row items-center justify-end gap-2 border-t border-border bg-transparent px-5 py-3 sm:justify-end">
            {activity.dismissible && action?.type !== 'claim-quota' && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onDismiss(activity)}
                className="text-xs font-medium text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                {language === 'zh' ? '不再提示' : 'Dismiss'}
              </Button>
            )}
            {action && action.type !== 'none' && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => void onAction(activity)}
                className="gap-1.5 text-xs font-medium"
              >
                {busy ? <Loader2 className="size-[13px] animate-spin" /> : action.type === 'open-official-site' ? <ExternalLink className="size-[13px]" /> : action.type === 'claim-quota' ? <Gift className="size-[13px]" /> : <Bell className="size-[13px]" />}
                {action.type === 'claim-quota'
                  ? (language === 'zh' ? '领取空间' : 'Claim space')
                  : action.type === 'open-cloud-library'
                    ? (language === 'zh' ? '打开图库' : 'Open library')
                    : (language === 'zh' ? '打开官网' : 'Open site')}
              </Button>
            )}
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function formatBytes(value: number) {
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GB`
  return `${Math.round(value / 1024 ** 2)} MB`
}
