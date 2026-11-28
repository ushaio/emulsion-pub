'use client'

import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, Layers, Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'

import { Events } from '@wailsio/runtime'
import { loadPublishAccounts, type PublishAccountOption } from '@/lib/social/accounts'
import { Button } from '@/components/ui/button'
import { PlatformMark } from '@/components/ui/PlatformMark'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { getDraftRecord, saveDraftRecord } from '@/lib/db/client-db'
import {
  MOUNT_PLATFORMS,
  MOUNT_PLATFORM_LABEL,
  hasMount,
  mountKey,
  platformMountsOf,
  updateDraftMounts,
  upsertMount,
  withoutMount,
  type MountPlatform,
  type PlatformMount,
} from '@/lib/article-sync/platform-mounts'
import { isSilentLoginFailure, usePlatformLogin } from '@/store/platform-login'
import { cn } from '@/lib/utils'

/**
 * 「挂载到平台」面板（文章创作里唯一的发布相关入口）。
 *
 * 与旧「发布矩阵」的区别：**这里只做挂载，不发任何东西**。
 * 挂载 = 把文章指派到某个平台的某个账号下，落草稿 JSON 的 `platformMounts`；
 * 真正的发布在「发布助手」页（每个平台有自己的发布设置，例如公众号封面）。
 *
 * 这样拆开的原因：发布流程因平台而异（公众号要封面 + 扫码确认，小红书要图文与话题），
 * 把它们塞进文章创作的一个弹窗里，既挤掉了「选哪篇发到哪」这件事本身，
 * 也无法表达「先挂好、稍后统一发」。
 */

type AccountOption = PublishAccountOption

export function PlatformMountDialog({
  open,
  onOpenChange,
  drafts,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  drafts: { key: string; title: string }[]
}) {
  const [accounts, setAccounts] = useState<AccountOption[]>([])
  const [mountsByKey, setMountsByKey] = useState<Record<string, PlatformMount[]>>({})
  const [loading, setLoading] = useState(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const refreshAccounts = useCallback(async () => {
    setAccounts(await loadPublishAccounts())
  }, [])

  const refreshMounts = useCallback(async () => {
    setLoading(true)
    try {
      const entries = await Promise.all(
        drafts.map(async (draft) => {
          try {
            const record = await getDraftRecord(draft.key)
            return [draft.key, platformMountsOf(record)] as const
          } catch {
            return [draft.key, [] as PlatformMount[]] as const
          }
        }),
      )
      setMountsByKey(Object.fromEntries(entries))
    } finally {
      setLoading(false)
    }
  }, [drafts])

  useEffect(() => {
    if (!open) return
    void refreshAccounts()
    void refreshMounts()
    const off = Events.On('ops:accounts-changed', () => void refreshAccounts())
    return () => off()
  }, [open, refreshAccounts, refreshMounts])

  const accountsByPlatform = useMemo(() => {
    const map: Record<MountPlatform, AccountOption[]> = { wechat_mp: [], xiaohongshu: [] }
    for (const account of accounts) map[account.platform].push(account)
    return map
  }, [accounts])

  async function toggleMount(draft: { key: string; title: string }, account: AccountOption) {
    const mounted = hasMount(mountsByKey[draft.key] ?? [], account.platform, account.accountHandle)
    setBusyKey(`${draft.key}|${mountKey(account)}`)
    try {
      const now = Date.now()
      const next = await updateDraftMounts(
        draft.key,
        getDraftRecord,
        saveDraftRecord,
        (mounts) =>
          mounted
            ? withoutMount(mounts, account.platform, account.accountHandle)
            : upsertMount(mounts, {
                platform: account.platform,
                accountHandle: account.accountHandle,
                accountName: account.name,
                status: 'mounted',
                mountedAt: now,
                updatedAt: now,
              }),
      )
      setMountsByKey((prev) => ({ ...prev, [draft.key]: next }))
      toast.success(
        mounted
          ? `已取消挂载：${draft.title || '未命名'}`
          : `已挂载到 ${account.name}，到「发布助手」发布`,
      )
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyKey(null)
    }
  }

  async function addAccount(platform: MountPlatform) {
    try {
      await usePlatformLogin.getState().start(platform)
      await refreshAccounts()
    } catch (cause) {
      if (!isSilentLoginFailure(cause)) {
        toast.error(cause instanceof Error ? cause.message : String(cause))
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Layers className="size-4 text-muted-foreground" aria-hidden />
            挂载到平台
          </DialogTitle>
        </DialogHeader>

        {/* 账号条：只负责「有哪些账号可挂」与「加一个账号」 */}
        <div className="flex flex-wrap gap-2 rounded-lg border border-border bg-muted/30 p-2.5">
          {MOUNT_PLATFORMS.map((platform) => (
            <div key={platform} className="flex items-center gap-2">
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <PlatformMark platform={platform} size={14} />
                {MOUNT_PLATFORM_LABEL[platform]}
              </span>
              {accountsByPlatform[platform].map((account) => (
                <span
                  key={account.accountId}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs',
                    account.ready
                      ? 'border-border bg-background'
                      : 'border-dashed border-border/70 text-muted-foreground',
                  )}
                >
                  <span
                    className={cn(
                      'size-1.5 rounded-full',
                      account.ready ? 'bg-emerald-500' : 'bg-muted-foreground/40',
                    )}
                    aria-hidden
                  />
                  <span className="max-w-40 truncate">{account.name}</span>
                </span>
              ))}
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="gap-1 text-muted-foreground"
                onClick={() => void addAccount(platform)}
              >
                <Plus className="size-3" />
                添加账号
              </Button>
            </div>
          ))}
          {accounts.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              还没有可挂载的账号，先点上面的「添加账号」登录一个。
            </span>
          ) : null}
        </div>

        {/* 挂载矩阵：一行一篇文章，列是各账号 */}
        <ScrollArea className="max-h-[52vh] rounded-lg border border-border" orientation="both">
          {drafts.length === 0 ? (
            <p className="px-3 py-10 text-center text-xs text-muted-foreground">
              本地还没有可发布的文章（叙事编辑稿 / 博客草稿）。
            </p>
          ) : (
            <table className="w-full border-collapse text-sm">
              <thead className="sticky top-0 z-10 bg-background">
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">文章</th>
                  {accounts.map((account) => (
                    <th
                      key={`${account.platform}#${account.accountId}`}
                      className="max-w-36 truncate px-3 py-2 text-center font-medium"
                      title={`${MOUNT_PLATFORM_LABEL[account.platform]} · ${account.name}`}
                    >
                      <span className="inline-flex items-center gap-1">
                        <PlatformMark platform={account.platform} size={12} />
                        {account.name}
                      </span>
                    </th>
                  ))}
                  {accounts.length === 0 ? (
                    <th className="px-3 py-2 text-center font-medium">平台</th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {drafts.map((draft) => {
                  const mounts = mountsByKey[draft.key] ?? []
                  return (
                    <tr key={draft.key} className="border-b border-border/60 last:border-0">
                      <td className="max-w-0 truncate px-3 py-2" title={draft.title}>
                        {draft.title || '未命名'}
                      </td>
                      {accounts.map((account) => {
                        const key = `${draft.key}|${mountKey(account)}`
                        const mounted = hasMount(mounts, account.platform, account.accountHandle)
                        return (
                          <td key={`${account.platform}#${account.accountId}`} className="px-3 py-2 text-center">
                            <Button
                              type="button"
                              size="xs"
                              variant={mounted ? 'secondary' : 'ghost'}
                              className={cn('gap-1', !mounted && 'text-muted-foreground')}
                              disabled={busyKey === key || !account.accountHandle}
                              title={!account.accountHandle ? '未获取到平台账号，请完成登录后再挂载' : undefined}
                              onClick={() => void toggleMount(draft, account)}
                            >
                              {busyKey === key ? (
                                <Loader2 className="size-3 animate-spin" />
                              ) : mounted ? (
                                <Check className="size-3" />
                              ) : (
                                <Plus className="size-3" />
                              )}
                              {mounted ? '已挂载' : '挂载'}
                            </Button>
                          </td>
                        )
                      })}
                      {accounts.length === 0 ? (
                        <td className="px-3 py-2 text-center text-xs text-muted-foreground">—</td>
                      ) : null}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
          {loading ? (
            <p className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
              <Loader2 className="size-3 animate-spin" /> 正在读取挂载状态…
            </p>
          ) : null}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  )
}
