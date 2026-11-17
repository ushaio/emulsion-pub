// 系统设置 · 资源库 · 浏览器扩展
//
// 这里只做三件事：开关本地桥、展示配对码、管理已配对的浏览器。
//
// 为什么是「配对码」而不是让扩展自动发现：扩展读不了本地文件（descriptor
// 方案失效），Native Messaging 又要给三个浏览器分别往系统目录装 host manifest。
// 配对码把「证明你是这台机器的主人」压缩成一次粘贴，代价最小。
//
// 配对码 5 分钟过期、每窗口最多 5 次失败、用过即失效 —— 这三条都是为了让它
// 不能被穷举。窗口关掉后码仍会留在界面上直到过期，所以这里带倒计时。

import { useCallback, useEffect, useRef, useState } from 'react'
import { Chrome, Copy, Loader2, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import {
  GetBrowserBridgeStatus,
  RotateBrowserBridgePairCode,
  RevokeBrowserBridgePairing,
  SetBrowserBridgeEnabled,
} from '@/../bindings/mo-gallery-desktop/app'
import { BrowserBridgeStatus } from '@/../bindings/mo-gallery-desktop/models'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Badge, btnOutline, btnPrimary, Section, SettingRow } from './shared'

export function BrowserExtensionTab() {
  const [status, setStatus] = useState<BrowserBridgeStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [remaining, setRemaining] = useState(0)
  const expiryRef = useRef<number>(0)

  const apply = useCallback((next: BrowserBridgeStatus | null) => {
    setStatus(next ?? new BrowserBridgeStatus())
    expiryRef.current = next?.pairExpiresAt ? new Date(next.pairExpiresAt).getTime() : 0
  }, [])

  const refresh = useCallback(async () => {
    try {
      apply(await GetBrowserBridgeStatus())
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取状态失败')
    }
  }, [apply])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // 配对码倒计时。到 0 自动重新拉状态，让界面上的码跟着后端一起失效，
  // 而不是留一个看起来还能用、实际已被拒绝的数字。
  useEffect(() => {
    if (!status?.pairCode) {
      setRemaining(0)
      return
    }
    const tick = () => {
      const left = Math.max(0, Math.round((expiryRef.current - Date.now()) / 1000))
      setRemaining(left)
      if (left === 0) void refresh()
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [status?.pairCode, status?.pairExpiresAt, refresh])

  const run = useCallback(
    async (action: () => Promise<BrowserBridgeStatus>, fallback: string) => {
      setBusy(true)
      setError(null)
      try {
        apply(await action())
      } catch (err) {
        setError(err instanceof Error ? err.message : fallback)
        await refresh()
      } finally {
        setBusy(false)
      }
    },
    [apply, refresh],
  )

  async function copyCode() {
    if (!status?.pairCode) return
    try {
      await navigator.clipboard.writeText(status.pairCode)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      // 剪贴板不可用（权限被拒）时用户仍能手动选中复制，不额外报错
    }
  }

  if (!status) {
    return (
      <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--muted-foreground)' }}>
        <Loader2 size={14} className="animate-spin" />
        正在读取状态…
      </div>
    )
  }

  const showPairing = status.enabled && status.running
  const codeUsable = Boolean(status.pairCode) && remaining > 0

  return (
    <div className="space-y-5">
      <Section
        title="浏览器扩展集成"
        description="让 Chrome / Edge / Firefox 扩展把网页图片直接投递进本地资源库。只在回环地址上监听，不采集任何浏览数据。"
        action={
          <Switch
            aria-label="启用浏览器扩展集成"
            checked={status.enabled}
            disabled={busy}
            onCheckedChange={(v) => void run(() => SetBrowserBridgeEnabled(v), '切换失败')}
          />
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {status.enabled ? (
              status.running ? (
                <>
                  <Badge tone="green">运行中</Badge>
                  <span className="font-mono" style={{ color: 'var(--muted-foreground)' }}>
                    {status.baseUrl}
                  </span>
                </>
              ) : (
                <>
                  <Badge tone="red">未启动</Badge>
                  <span style={{ color: 'var(--muted-foreground)' }}>
                    端口 43617–43626 全部被占用，请释放后重试
                  </span>
                </>
              )
            ) : (
              <>
                <Badge>已关闭</Badge>
                <span style={{ color: 'var(--muted-foreground)' }}>未监听任何端口</span>
              </>
            )}
          </div>

          {error && (
            <p className="text-[11px]" style={{ color: 'var(--destructive)' }}>
              {error}
            </p>
          )}

          <div
            className="flex gap-2.5 rounded-lg border px-3.5 py-2.5 text-[11px] leading-5"
            style={{
              borderColor: 'color-mix(in srgb, var(--border) 60%, transparent)',
              backgroundColor: 'var(--secondary)',
              color: 'var(--muted-foreground)',
            }}
          >
            <Chrome size={14} className="mt-0.5 shrink-0" />
            <p>
              开启后在扩展里选「桌面端配对」，把下面生成的 6 位配对码粘进去即可。
              关闭集成不会解除已配对记录，下次打开仍然有效。
            </p>
          </div>
        </div>
      </Section>

      {showPairing && (
        <Section
          title="配对码"
          description="一次性使用，5 分钟内有效。生成新的会让旧的立即失效。"
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={btnOutline}
              disabled={busy}
              onClick={() => void run(RotateBrowserBridgePairCode, '生成配对码失败')}
            >
              <RefreshCw size={13} className={busy ? 'animate-spin' : ''} />
              {codeUsable ? '重新生成' : '生成配对码'}
            </Button>
          }
        >
          {codeUsable ? (
            <div className="flex flex-wrap items-center gap-3">
              <div
                className="flex items-center gap-3 rounded-lg border px-4 py-2.5"
                style={{
                  borderColor: 'var(--border)',
                  backgroundColor: 'var(--background)',
                }}
              >
                <span className="font-mono text-xl font-semibold tracking-[0.35em]">
                  {status.pairCode}
                </span>
              </div>
              <Button type="button" variant="outline" size="sm" className={btnOutline} onClick={() => void copyCode()}>
                <Copy size={13} />
                {copied ? '已复制' : '复制'}
              </Button>
              <span className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                {remaining} 秒后过期
              </span>
            </div>
          ) : (
            <p className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
              当前没有有效配对码。点右上角「生成配对码」创建一个。
            </p>
          )}
        </Section>
      )}

      {showPairing && (
        <Section
          title="已配对的浏览器"
          description="解除后该浏览器需要重新配对才能投递。"
          action={<Badge>{status.pairings.length}</Badge>}
        >
          {status.pairings.length === 0 ? (
            <p className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
              还没有浏览器完成配对。
            </p>
          ) : (
            <div className="space-y-2">
              {status.pairings.map((p) => (
                <SettingRow
                  key={p.origin || p.extensionId}
                  title={
                    <span className="flex items-center gap-1.5">
                      <ShieldCheck size={12} style={{ color: 'var(--muted-foreground)' }} />
                      <span className="font-mono text-[11px]">
                        {p.origin || '(未知来源)'}
                      </span>
                    </span>
                  }
                  description={`${p.extensionId ? `扩展 ID ${p.extensionId} · ` : ''}配对于 ${formatTime(p.pairedAt)}`}
                  action={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className={btnOutline}
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () => RevokeBrowserBridgePairing(p.origin),
                          '解除配对失败',
                        )
                      }
                    >
                      <Trash2 size={12} />
                      解除
                    </Button>
                  }
                />
              ))}

              {status.pairings.length > 1 && (
                <div className="pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={btnOutline}
                    disabled={busy}
                    onClick={() =>
                      void run(() => RevokeBrowserBridgePairing(''), '解除全部配对失败')
                    }
                  >
                    <Trash2 size={12} />
                    全部解除
                  </Button>
                </div>
              )}
            </div>
          )}
        </Section>
      )}

      {!status.enabled && (
        <div className="pt-1">
          <Button
            type="button"
            size="sm"
            className={btnPrimary}
            disabled={busy}
            onClick={() => void run(() => SetBrowserBridgeEnabled(true), '启用失败')}
          >
            <Chrome size={13} />
            启用集成
          </Button>
        </div>
      )}
    </div>
  )
}

function formatTime(iso: string): string {
  if (!iso) return '未知时间'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString()
}

