import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, CheckCircle2, Loader2, LogIn, PencilLine, UserPlus, X } from 'lucide-react'
import { ListOpsPlatforms, SaveOpsAccount } from '@/../bindings/mo-gallery-desktop/app'
import type { OpsPlatformDescriptor } from '@/types/service-models'
import { OpsPlatformAccount } from '@/types/service-models'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PlatformMark } from '@/components/ui/PlatformMark'
import { addBlockedReason, platformSupportsLogin } from '@/lib/social/platform-capabilities'
import {
  hasPlatformLoginSurface,
  isPlatformLoginActive,
  requestPlatformLogin,
} from '@/lib/ai-assistant/chat/platform-login-card'
import {
  backToAccountConnectPlatforms,
  chooseAccountConnectManual,
  chooseAccountConnectPlatform,
  completeAccountConnectCard,
  dismissAccountConnectCard,
  useAccountConnectCardsForConversation,
  useAccountConnectCardsForMessage,
  type AccountConnectCard,
} from '@/lib/ai-assistant/chat/account-connect'
import './AccountConnectInline.css'

/**
 * AI 对话里的「添加社媒账号」卡片：把「社媒平台」页面里 选平台 → 添加账号 → 登录接入 / 手动登记
 * 的交互搬进 AI 回复的消息流（与登录卡片 PlatformLoginInline 同一个内联挂载套路）。
 *
 * 它不是 `ask_user_question` 那种“模型提问、等用户回答”：工具把卡片打开后立刻返回（回复到此
 * 结束），卡片一直留在对话里等用户操作，**没有超时**：
 *
 *   1. 选平台：平台瓦片（与社媒平台页同一套平台标记；暂不开放新增的平台置灰并给出原因）；
 *   2. 录入方式：登录接入 / 手动登记（与页面「添加账号」一致；不支持登录的平台直接提示只能手动登记）；
 *   3. 登录接入 → 转给登录卡片（PlatformLoginInline，同一套 Go 登录会话：扫码 / 验证码 →
 *      确认账号表单 → 确认创建）；手动登记 → 卡片内联表单（与页面「添加账号」同一套字段）→ 保存；
 *   4. 完成后卡片收成一行结果记录，点关闭才移除。
 *
 * 卡片和登录卡片挂在同一个宿主位置（消息流末尾 / 助手消息下），点「登录接入」时本卡立即移除、
 * 登录卡片原地出现，视觉上就是同一张卡换到了登录这一步。
 */
export function AccountConnectInline({ conversationId, messageId }: {
  /** 宿主级挂载点：显示没有归属消息的卡（外部 CLI 桥发起）。 */
  conversationId?: string | null
  /** 消息级挂载点：只显示这条助手消息自己的账号接入卡。 */
  messageId?: string
}) {
  const byMessage = useAccountConnectCardsForMessage(messageId)
  const byConversation = useAccountConnectCardsForConversation(messageId ? null : conversationId ?? null)
  const cards = messageId ? byMessage : byConversation
  if (cards.length === 0) return null
  return (
    <div className="ai-account-connect space-y-2">
      {cards.map(card => <AccountConnectCardView key={card.id} card={card} />)}
    </div>
  )
}

type ManualForm = {
  displayName: string
  handle: string
  profileUrl: string
  avatarUrl: string
  group: string
  note: string
}

const EMPTY_MANUAL_FORM: ManualForm = {
  displayName: '',
  handle: '',
  profileUrl: '',
  avatarUrl: '',
  group: '',
  note: '',
}

function AccountConnectCardView({ card }: { card: AccountConnectCard }) {
  const [platforms, setPlatforms] = useState<OpsPlatformDescriptor[]>([])
  const [form, setForm] = useState<ManualForm>(EMPTY_MANUAL_FORM)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    void ListOpsPlatforms()
      .then((list) => { if (alive) setPlatforms(list ?? []) })
      .catch(() => undefined)
    return () => { alive = false }
  }, [])

  // 换卡 / 换平台 / 进入手动登记表单时重置输入与报错。
  useEffect(() => {
    setForm(EMPTY_MANUAL_FORM)
    setBusy(false)
    setError('')
  }, [card.id, card.platform, card.step])

  const platform = useMemo(
    () => (card.platform ? platforms.find(entry => entry.slug === card.platform) ?? null : null),
    [platforms, card.platform],
  )
  const platformTitle = platform?.name ?? card.platform ?? ''
  const supportsLogin = platformSupportsLogin(card.platform)

  const closeButton = (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      onClick={() => dismissAccountConnectCard(card.id)}
      className="size-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
      title="关闭"
      aria-label="关闭"
    >
      <X />
    </Button>
  )

  // 完成态：收成一行结果记录留在对话里，点关闭才移除。
  if (card.step === 'done') {
    const outcome = card.outcome
    const summary = outcome?.kind === 'created'
      ? `${platformTitle ? `${platformTitle} · ` : ''}已添加账号：${outcome.name}${outcome.handle ? `（${outcome.handle}）` : ''}`
      : '已关闭'
    return (
      <div className="ai-account-connect__card ai-account-connect__card--ended">
        <div className="flex items-center gap-2 px-3 py-2.5">
          <CheckCircle2 size={15} className="shrink-0" style={{ color: 'var(--primary)' }} />
          {card.platform ? (
            <PlatformMark platform={card.platform} size={15} className="shrink-0 text-muted-foreground" />
          ) : null}
          <div className="min-w-0 flex-1 truncate text-xs font-medium" title={summary}>{summary}</div>
          {closeButton}
        </div>
      </div>
    )
  }

  const startLogin = () => {
    if (!card.platform) return
    if (isPlatformLoginActive()) {
      setError('当前应用里已有一个平台登录在进行中，请先完成或取消那个登录。')
      return
    }
    if (!hasPlatformLoginSurface()) {
      setError('当前界面没有挂载登录卡片，无法打开登录页。')
      return
    }
    void requestPlatformLogin({
      id: `${card.id}:login`,
      conversationId: card.conversationId,
      ...(card.anchorMessageId ? { anchorMessageId: card.anchorMessageId } : {}),
      platform: card.platform,
    })
    // 登录卡片与这张卡挂在同一个宿主位置：这张卡退场，登录卡片原地出现（视觉上是同一张卡）。
    dismissAccountConnectCard(card.id)
  }

  const saveManual = async () => {
    if (!card.platform || busy) return
    const displayName = form.displayName.trim()
    if (!displayName) {
      setError('请填写社媒账号名称。')
      return
    }
    setBusy(true)
    setError('')
    try {
      const saved = await SaveOpsAccount(OpsPlatformAccount.createFrom({
        id: '',
        platform: card.platform,
        displayName,
        handle: form.handle.trim(),
        profileUrl: form.profileUrl.trim(),
        avatarUrl: form.avatarUrl.trim(),
        group: form.group.trim(),
        note: form.note.trim(),
        bindMethod: 'manual',
      }))
      if (!saved) throw new Error('保存失败：后端没有返回账号记录。')
      completeAccountConnectCard(card.id, {
        kind: 'created',
        name: saved.displayName || displayName,
        ...(form.handle.trim() ? { handle: form.handle.trim() } : {}),
        platform: card.platform,
        ...(saved.id ? { accountId: saved.id } : {}),
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const setField = (key: keyof ManualForm, value: string) => {
    setForm(previous => ({ ...previous, [key]: value }))
    if (error) setError('')
  }

  const title = card.step === 'platform'
    ? '添加社媒账号'
    : card.step === 'manual'
      ? `${platformTitle} · 手动登记`
      : `${platformTitle} · 添加账号`

  return (
    <div className="ai-account-connect__card">
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <UserPlus size={15} className="shrink-0" style={{ color: 'var(--primary)' }} />
        {card.platform ? (
          <PlatformMark platform={card.platform} size={15} className="shrink-0 text-muted-foreground" />
        ) : null}
        <div className="min-w-0 flex-1 truncate text-xs font-medium">{title}</div>
        {card.step !== 'platform' ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => backToAccountConnectPlatforms(card.id)}
            className="size-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
            title="重新选择平台"
            aria-label="重新选择平台"
            disabled={busy}
          >
            <ArrowLeft />
          </Button>
        ) : null}
        {closeButton}
      </header>

      {card.step === 'platform' ? (
        <div className="px-3 py-3">
          <p className="mb-2 text-[11px] leading-relaxed text-muted-foreground">
            选择要登录 / 添加的社媒平台（与「社媒平台」页一致，暂不开放新增的平台置灰）。
          </p>
          {platforms.length === 0 ? (
            <p className="py-4 text-center text-[11px] text-muted-foreground">正在读取平台清单…</p>
          ) : (
            <div className="ai-account-connect__platforms">
              {platforms.map((entry) => {
                const blocked = addBlockedReason(entry.slug)
                return (
                  <button
                    key={entry.slug}
                    type="button"
                    disabled={Boolean(blocked)}
                    title={blocked || undefined}
                    onClick={() => chooseAccountConnectPlatform(card.id, entry.slug)}
                    className={`ai-account-connect__platform ${blocked ? 'cursor-not-allowed opacity-45' : ''}`}
                  >
                    <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted">
                      <PlatformMark platform={entry.slug} size={20} />
                    </span>
                    <span className="w-full truncate text-ui-sm font-medium">{entry.name}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      ) : null}

      {card.step === 'method' ? (
        <div className="px-3 py-3">
          {supportsLogin ? (
            <>
              <p className="mb-2 text-[11px] leading-relaxed text-muted-foreground">选择录入方式：</p>
              <div className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(220px,1fr))]">
                <button type="button" onClick={startLogin} className="ai-account-connect__method">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10" style={{ color: 'var(--primary)' }}>
                    <LogIn size={18} aria-hidden />
                  </span>
                  <span className="min-w-0 text-left">
                    <span className="block text-ui-sm font-medium">登录接入</span>
                    <span className="mt-0.5 block text-[11px] leading-relaxed text-muted-foreground">
                      通过应用内登录窗口登录，昵称 / ID / 头像自动获取，可使用信息更新与自动发布。
                    </span>
                  </span>
                </button>
                <button type="button" onClick={() => chooseAccountConnectManual(card.id)} className="ai-account-connect__method">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                    <PencilLine size={18} aria-hidden />
                  </span>
                  <span className="min-w-0 text-left">
                    <span className="block text-ui-sm font-medium">手动登记</span>
                    <span className="mt-0.5 block text-[11px] leading-relaxed text-muted-foreground">
                      手动登记仅保存资料，不建立登录态，无法使用信息更新 / 自动发布；需要这些能力请选「登录接入」。
                    </span>
                  </span>
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                该平台暂不支持应用内登录接入，只能手动登记（仅保存资料）。
              </p>
              <div className="mt-2 flex justify-end">
                <Button type="button" size="sm" onClick={() => chooseAccountConnectManual(card.id)}>
                  手动登记
                </Button>
              </div>
            </>
          )}
          {platform?.authHint && !supportsLogin ? (
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">{platform.authHint}</p>
          ) : null}
          {error ? <p role="alert" className="mt-2 text-[11px] text-destructive">{error}</p> : null}
        </div>
      ) : null}

      {card.step === 'manual' ? (
        <form
          className="flex flex-col gap-3 px-3 py-3"
          onSubmit={(event) => {
            event.preventDefault()
            void saveManual()
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={`account-connect-name-${card.id}`}>社媒账号名称</Label>
            <Input
              id={`account-connect-name-${card.id}`}
              value={form.displayName}
              onChange={(event) => setField('displayName', event.target.value)}
              disabled={busy}
              autoFocus
              placeholder="社媒平台上的账号名称"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={`account-connect-handle-${card.id}`}>账号 ID（可选）</Label>
              <Input
                id={`account-connect-handle-${card.id}`}
                value={form.handle}
                onChange={(event) => setField('handle', event.target.value)}
                disabled={busy}
                placeholder={platform?.idHint || '账号 ID'}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`account-connect-url-${card.id}`}>主页链接（可选）</Label>
              <Input
                id={`account-connect-url-${card.id}`}
                value={form.profileUrl}
                onChange={(event) => setField('profileUrl', event.target.value)}
                disabled={busy}
                placeholder={platform?.urlHint || 'https://'}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`account-connect-avatar-${card.id}`}>头像链接（可选）</Label>
            <Input
              id={`account-connect-avatar-${card.id}`}
              value={form.avatarUrl}
              onChange={(event) => setField('avatarUrl', event.target.value)}
              disabled={busy}
              placeholder="https://"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={`account-connect-group-${card.id}`}>分组（可选）</Label>
              <Input
                id={`account-connect-group-${card.id}`}
                value={form.group}
                onChange={(event) => setField('group', event.target.value)}
                disabled={busy}
                placeholder="如：品牌号 / 矩阵号"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`account-connect-note-${card.id}`}>备注（可选）</Label>
              <Input
                id={`account-connect-note-${card.id}`}
                value={form.note}
                onChange={(event) => setField('note', event.target.value)}
                disabled={busy}
                placeholder="定位、内容方向、负责人"
              />
            </div>
          </div>
          {error ? <p role="alert" className="text-[11px] text-destructive">{error}</p> : null}
          <div className="flex items-center justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" size="sm" onClick={() => dismissAccountConnectCard(card.id)} disabled={busy}>
              取消
            </Button>
            <Button type="submit" size="sm" disabled={busy || !form.displayName.trim()}>
              {busy ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null}
              保存
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  )
}