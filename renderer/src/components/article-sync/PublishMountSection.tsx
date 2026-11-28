'use client'

import { useCallback, useEffect, useState } from 'react'
import { Check, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Events } from '@wailsio/runtime'

import { PlatformMark } from '@/components/ui/PlatformMark'
import { getDraftRecord, saveDraftRecord } from '@/lib/db/client-db'
import { loadPublishAccounts, type PublishAccountOption } from '@/lib/social/accounts'
import {
  MOUNT_PLATFORMS,
  MOUNT_PLATFORM_LABEL,
  hasMount,
  mountKey,
  platformMountsOf,
  updateDraftMounts,
  upsertMount,
  withoutMount,
  type PlatformMount,
} from '@/lib/article-sync/platform-mounts'
import { cn } from '@/lib/utils'

/**
 * 发布面板里的「挂载到平台账号」：点哪几个账号，这篇就挂到哪几个账号下。
 *
 * 只记发布意图（草稿 JSON 的 `platformMounts`），不发任何东西 —— 真正的发布仍在
 * 「发布助手」页（每个平台有自己的流程，例如公众号封面与扫码确认）。一次点击只改
 * 一个账号的挂载状态，因此可以连着点多个账号，逐个累加。
 *
 * 账号清单来自 `loadPublishAccounts()`，与发布助手同一口径；已经挂载过的账号即使
 * 当前会话失效也要列出来，否则那条挂载就再也取消不掉。
 */
export function PublishMountSection({
  draftKey,
  disabled = false,
  t,
}: {
  draftKey: string | null
  disabled?: boolean
  t: (key: string) => string
}) {
  const [accounts, setAccounts] = useState<PublishAccountOption[]>([])
  const [mounts, setMounts] = useState<PlatformMount[]>([])
  const [loading, setLoading] = useState(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const reload = useCallback(async () => {
    if (!draftKey) return
    setLoading(true)
    try {
      const [nextAccounts, record] = await Promise.all([
        loadPublishAccounts().catch(() => [] as PublishAccountOption[]),
        getDraftRecord(draftKey).catch(() => undefined),
      ])
      setAccounts(nextAccounts)
      setMounts(platformMountsOf(record))
    } finally {
      setLoading(false)
    }
  }, [draftKey])

  useEffect(() => {
    if (!draftKey) {
      setAccounts([])
      setMounts([])
      return
    }
    void reload()
    const off = Events.On('ops:accounts-changed', () => void reload())
    return () => off()
  }, [draftKey, reload])

  async function toggle(account: PublishAccountOption) {
    if (!draftKey || disabled) return
    const key = mountKey(account)
    const mounted = hasMount(mounts, account.platform, account.accountHandle)
    setBusyKey(key)
    try {
      const now = Date.now()
      const next = await updateDraftMounts(
        draftKey,
        getDraftRecord,
        saveDraftRecord,
        (current) => (mounted
          ? withoutMount(current, account.platform, account.accountHandle)
          : upsertMount(current, {
            platform: account.platform,
            accountHandle: account.accountHandle,
            accountName: account.name,
            status: 'mounted',
            mountedAt: now,
            updatedAt: now,
          })),
      )
      setMounts(next)
      toast.success(
        mounted
          ? t('admin.articleSync.mount_toast_off').replace('{name}', account.name)
          : t('admin.articleSync.mount_toast_on').replace('{name}', account.name),
      )
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyKey(null)
    }
  }

  const visible = accounts.filter((account) => account.ready
    || hasMount(mounts, account.platform, account.accountHandle))

  const mountedCount = new Set(visible.filter((account) => hasMount(mounts, account.platform, account.accountHandle)).map(mountKey)).size

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-label-sm font-bold uppercase tracking-widest text-muted-foreground">
          {t('admin.articleSync.mount_title')}
        </span>
        {mountedCount > 0 ? (
          <span className="text-label-sm text-muted-foreground">{mountedCount}</span>
        ) : null}
      </div>
      <p className="text-label-sm leading-4 text-muted-foreground">{t('admin.articleSync.mount_hint')}</p>

      {loading && visible.length === 0 ? (
        <span className="flex items-center gap-2 px-1 py-1 text-xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" />
          …
        </span>
      ) : visible.length === 0 ? (
        <p className="rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
          {t('admin.articleSync.mount_none')}
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {MOUNT_PLATFORMS.map((platform) => {
            const group = visible.filter((account) => account.platform === platform)
            if (group.length === 0) return null
            return (
              <div key={platform} className="flex flex-col gap-1.5">
                <span className="text-label-sm text-muted-foreground">{MOUNT_PLATFORM_LABEL[platform]}</span>
                <div className="flex flex-wrap gap-1.5">
                  {group.map((account) => {
                    const key = mountKey(account)
                    const mounted = hasMount(mounts, account.platform, account.accountHandle)
                    const busy = busyKey === key
                    return (
                      <button
                        key={`${account.platform}#${account.accountId}`}
                        type="button"
                        disabled={disabled || busy}
                        aria-pressed={mounted}
                        onClick={() => void toggle(account)}
                        className={cn(
                          'flex max-w-56 items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors',
                          mounted
                            ? 'border-primary bg-primary/10 text-foreground'
                            : 'border-border text-muted-foreground hover:bg-muted/50',
                          (disabled || busy) && 'cursor-not-allowed opacity-60',
                        )}
                      >
                        <PlatformMark platform={account.platform} size={12} />
                        <span className="min-w-0 truncate">{account.name}</span>
                        {busy ? (
                          <Loader2 className="size-3 shrink-0 animate-spin" />
                        ) : mounted ? (
                          <Check className="size-3 shrink-0 text-primary" />
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
