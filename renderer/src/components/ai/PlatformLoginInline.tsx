import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Loader2, X, XCircle } from 'lucide-react'
import {
  HideAllPlatformWebViews,
  ListOpsPlatforms,
  PlacePlatformLoginWindow,
} from '@/../bindings/mo-gallery-desktop/app'
import { Button } from '@/components/ui/button'
import { PlatformMark } from '@/components/ui/PlatformMark'
import { PlatformAccountFormFields } from '@/components/platform-login/PlatformAccountDialog'
import { usePlatformLogin } from '@/store/platform-login'
import {
  cancelPlatformLoginCard,
  confirmPlatformLoginCard,
  dismissPlatformLoginCard,
  usePlatformLoginCardsForConversation,
  usePlatformLoginCardsForMessage,
  type PlatformLoginCard,
} from '@/lib/ai-assistant/chat/platform-login-card'
import './PlatformLoginInline.css'

/**
 * AI 对话里的「登录卡片」（社媒账号 social_login_account 工具的承载体），作为消息流的一部分
 * 内联在对话里（与成文落稿卡 ArticleDraftInline 同一个挂载套路）：
 *
 *   - 内建模型循环：卡片挂在发起它的那条助手消息下面（messageId）；外部 CLI 桥没有消息锚点，
 *     由宿主挂在消息流末尾（conversationId）。切走对话再回来，卡片还在原地继续显示登录结果；
 *   - 卡片里嵌的是**真的平台登录页**（扫二维码 / 验证码 / 密码都在网页里完成）：和账号页的
 *     登录弹窗完全同一套 —— Go 侧 platformweb 承载在独立原生表面上，卡片中间留一块「洞」，
 *     这里把洞的矩形报给 `PlacePlatformLoginWindow`（Electron 下走 preload 的
 *     `platformLogin.place`，由主进程按卡片位置 setBounds），原生网页就被精确摆进卡片里；
 *   - 登录状态机是 `usePlatformLogin` 那一套（owner = ai-card，全局弹窗让位不抢着弹），
 *     识别到账号后进入 confirming，卡片整块换成账号确认表单（与账号弹窗同一套字段：
 *     头像 + 昵称 + 账号 ID 只读，自定义名称 / 分组 / 备注可选），点「确认创建」才落库；
 *   - 卡片一直等用户操作：扫码 → 登录结果 → 确认创建；收尾（成功 / 失败 / 取消 / 超时）后
 *     不消失，收成一行结果记录，用户点关闭才移除。
 */

/** 与 PlatformLoginDialog 同一套兜底文案：有 Go 侧 message 时优先用它（按平台下发）。 */
const FALLBACK_STATE_TEXT: Record<string, string> = {
  pending: '正在打开登录页…',
  scanning: '请在登录页里完成登录',
  confirming: '请确认账号信息',
  success: '登录成功',
  failed: '登录失败',
  canceled: '已取消',
  timeout: '登录超时',
}

type ElectronLoginPlaceBridge = {
  place?: (payload: {
    sessionId: string
    x: number
    y: number
    w: number
    h: number
    hidden?: boolean
  }) => void
}

function electronPlaceBridge(): ElectronLoginPlaceBridge | null {
  const bridge = (window as unknown as { __EMULSION__?: { platformLogin?: ElectronLoginPlaceBridge } }).__EMULSION__
  return bridge?.platformLogin?.place ? bridge.platformLogin : null
}

export function PlatformLoginInline({ conversationId, messageId }: {
  /** 宿主级挂载点：显示没有归属消息的卡（外部 CLI 桥发起）。 */
  conversationId?: string | null
  /** 消息级挂载点：只显示这条助手消息自己的登录卡。 */
  messageId?: string
}) {
  const byMessage = usePlatformLoginCardsForMessage(messageId)
  const byConversation = usePlatformLoginCardsForConversation(messageId ? null : conversationId ?? null)
  const cards = messageId ? byMessage : byConversation
  if (cards.length === 0) return null
  return (
    <div className="ai-platform-login space-y-2">
      {cards.map(card => <PlatformLoginCardView key={card.id} card={card} />)}
    </div>
  )
}

function PlatformLoginCardView({ card }: { card: PlatformLoginCard }) {
  const live = usePlatformLogin((state) => state.session)
  const owner = usePlatformLogin((state) => state.owner)
  const sync = usePlatformLogin((state) => state.sync)

  const holeRef = useRef<HTMLDivElement | null>(null)
  const [platformNames, setPlatformNames] = useState<Record<string, string>>({})

  // 平台中文名走 Go 侧平台目录，不在前端再抄一份平台知识。
  useEffect(() => {
    let alive = true
    void ListOpsPlatforms()
      .then((list) => {
        if (!alive) return
        const map: Record<string, string> = {}
        for (const item of list ?? []) map[item.slug] = item.name
        setPlatformNames(map)
      })
      .catch(() => undefined)
    return () => { alive = false }
  }, [])
  const platformTitle = useMemo(() => platformNames[card.platform] || card.platform, [platformNames, card.platform])

  const activePhase = card.phase === 'active'
  // 只认本卡自己的会话：owner 必须是 ai-card、平台对得上；上一轮残留的终态快照不算。
  const session = activePhase && owner === 'ai-card' && live && live.platform === card.platform ? live : null
  const confirming = session?.state === 'confirming'
  const showLoginWeb = Boolean(session) && (session?.state === 'pending' || session?.state === 'scanning')

  // 兜底轮询：事件漏收时一秒半内也能纠正；本地 IPC，代价可忽略。
  useEffect(() => {
    if (!activePhase) return
    const timer = window.setInterval(() => void sync(), 1500)
    return () => window.clearInterval(timer)
  }, [activePhase, sync])

  // 内嵌网页是原生子窗口，会盖住卡片：登录页展示期间先让其他平台网页让位（与弹窗同一做法）。
  useEffect(() => {
    if (!showLoginWeb) return
    HideAllPlatformWebViews()
  }, [showLoginWeb])

  // 把原生登录网页摆进卡片的「洞」里：洞的位置 / 尺寸一变就重摆（滚动、窗口缩放、卡片布局）。
  const sessionId = session?.sessionId
  const place = useCallback(() => {
    const element = holeRef.current
    if (!element || !sessionId) return
    const rect = element.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return
    const x = Math.round(rect.left)
    const y = Math.round(rect.top)
    const w = Math.round(rect.width)
    const h = Math.round(rect.height)
    const electron = electronPlaceBridge()
    if (electron?.place) {
      // Electron：卡片内联在消息流里，主进程按这个显式矩形 setBounds（不再用弹窗的居中几何）。
      electron.place({ sessionId, x, y, w, h })
      return
    }
    void PlacePlatformLoginWindow(sessionId, x, y, w, h, window.devicePixelRatio || 1).catch(() => undefined)
  }, [sessionId])

  useEffect(() => {
    if (!showLoginWeb) return
    let raf = 0
    const schedule = () => {
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(place)
    }
    const observer = new ResizeObserver(schedule)
    if (holeRef.current) observer.observe(holeRef.current)
    window.addEventListener('resize', schedule)
    // 卡片在消息流里：消息列表（ScrollArea）滚动会让「洞」移动，捕获阶段监听兜住所有滚动容器。
    document.addEventListener('scroll', schedule, true)
    // 列表上方消息高度变化不一定触发 resize / scroll（例如上方在流式输出），低频重摆兜底。
    const timer = window.setInterval(schedule, 400)
    schedule()
    return () => {
      if (raf) cancelAnimationFrame(raf)
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('scroll', schedule, true)
      window.clearInterval(timer)
      // 卡片被卸载（切走对话等）而登录还没结束时，Electron 下先把原生登录网页挪出窗口，
      // 别让它停在旧位置盖住别的内容；回到对话后卡片重新挂载会把它摆回来。
      if (sessionId) electronPlaceBridge()?.place?.({ sessionId, x: 0, y: 0, w: 0, h: 0, hidden: true })
    }
  }, [showLoginWeb, place, sessionId])

  const status = session
    ? (session.message || FALLBACK_STATE_TEXT[session.state] || '')
    : FALLBACK_STATE_TEXT.pending

  // 收尾态：收成一行结果留在对话里，用户点关闭才移除。
  if (!activePhase) {
    const ended = card.phase !== 'success'
    const summary = card.phase === 'success'
      ? `${platformTitle} · 已创建账号${card.name ? `：${card.name}` : ''}${card.handle ? `（${card.handle}）` : ''}`
      : card.phase === 'canceled'
        ? `${platformTitle} · 已取消登录`
        : card.phase === 'timeout'
          ? `${platformTitle} · 登录超时`
          : `${platformTitle} · 登录失败${card.reason ? `：${card.reason}` : ''}`
    return (
      <div className={`ai-platform-login__card ai-platform-login__card--done${ended ? ' ai-platform-login__card--ended' : ''}`}>
        <div className="flex items-center gap-2 px-3 py-2.5">
          {ended
            ? <XCircle size={15} className="shrink-0" style={{ color: 'var(--muted-foreground)' }} />
            : <CheckCircle2 size={15} className="shrink-0" style={{ color: 'var(--primary)' }} />}
          <PlatformMark platform={card.platform} size={15} className="shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1 truncate text-xs font-medium" title={card.reason || summary}>
            {summary}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => dismissPlatformLoginCard(card.id)}
            className="size-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
            title="关闭"
            aria-label="关闭"
          >
            <X />
          </Button>
        </div>
      </div>
    )
  }

  if (confirming && session) {
    return (
      <div className="ai-platform-login__card">
        <header className="flex items-center gap-2 border-b px-3 py-2">
          <PlatformMark platform={card.platform} size={16} className="shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1 truncate text-xs font-medium">
            {platformTitle ? `${platformTitle} · 确认账号` : '确认创建账号'}
          </div>
          {status ? (
            <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">{status}</span>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => cancelPlatformLoginCard(card.id)}
            className="size-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
            aria-label="取消登录"
            title="取消登录"
          >
            <X />
          </Button>
        </header>
        <PlatformAccountFormFields
          platform={session.platform}
          mode="confirm"
          formKey={session.sessionId}
          avatarUrl={session.avatar}
          name={session.name}
          handle={session.handle}
          onCancel={() => cancelPlatformLoginCard(card.id)}
          onSubmit={async (values) => {
            await confirmPlatformLoginCard(card.id, values)
          }}
        />
      </div>
    )
  }

  const working = !session || session.state === 'pending' || session.state === 'scanning'
  return (
    <div className="ai-platform-login__card">
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <PlatformMark platform={card.platform} size={16} className="shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 truncate text-xs font-medium">
          {platformTitle ? `${platformTitle} · 登录` : '登录平台账号'}
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          {working ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
          {status}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={() => cancelPlatformLoginCard(card.id)}
          className="size-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
          aria-label="取消登录"
          title="取消登录"
        >
          <X />
        </Button>
      </header>

      {/* 这块空白由原生登录网页覆盖（扫码 / 验证码 / 密码都在网页里完成），见文件头说明。 */}
      {showLoginWeb ? (
        <div ref={holeRef} className="ai-platform-login__hole bg-white" />
      ) : (
        <div className="flex h-32 items-center justify-center gap-2 text-[11px] text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          {status}
        </div>
      )}

      <footer className="flex items-center gap-2 border-t px-3 py-2 text-[11px] text-muted-foreground">
        <span className="min-w-0 flex-1">在登录页里完成扫码 / 登录；识别到账号后会在这里确认，点「确认创建」才会创建账号。</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={() => cancelPlatformLoginCard(card.id)}
        >
          取消
        </Button>
      </footer>
    </div>
  )
}