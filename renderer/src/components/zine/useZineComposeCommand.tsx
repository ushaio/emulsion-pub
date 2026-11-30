import { useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import type { ZineComposeResult, ZineComposeTurn } from '@mo-gallery/ai-agent'
import { appendLocalEditorAiMessage, finishLocalEditorAiMessage } from '@/lib/api/editor-ai-local'
import type { EditorAiMessageDto } from '@/lib/api/types'
import { requestZineCompose } from '@/lib/zine/ai/compose-agent'
import { COMPOSE_MESSAGE_MAX_BYTES, createComposeLease, persistComposeMessage, readComposeMessage, type ComposeMessage } from '@/lib/zine/ai/compose-message'
import { buildAgentLayoutPlan, getUnusedZineAssets, type QuickLayoutPlan } from '@/lib/zine/ai/quick-create'
import type { ZineProject } from '@/lib/zine/types'
import { useZineStore } from '@/store/zine'
import { ZineComposeMessageCard } from './ZineComposeMessageCard'
import { ProcessTimeline } from '@/components/ai/message/ProcessTimeline'
import { advanceProcess, settleProcess, type ProcessStatus, type ProcessStep } from '@/lib/ai-assistant/chat/process'

export interface UseZineComposeCommandInput {
  project: ZineProject | null
  conversationId: string | null
  language: 'zh' | 'en'
  modelId: string
  messages: EditorAiMessageDto[]
  setMessages: Dispatch<SetStateAction<EditorAiMessageDto[]>>
  instruction: string
  onInstructionChange: (value: string) => void
  disabled: boolean
  onConversationUsed: (prompt: string) => void
}
export interface ZineComposeCommand {
  active: boolean
  busy: boolean
  activity: string
  error: string
  start: (brief: string) => Promise<void>
  send: (feedback: string) => Promise<void>
  cancel: () => void
  end: () => void
  renderMessage: (message: EditorAiMessageDto) => ReactNode
  renderProcess: () => ReactNode
}
interface Session {
  source: ZineProject
  conversationId: string
  lease: ReturnType<typeof createComposeLease<ZineProject | null>>
  assetIds: string[]
  brief: string
  latestId: string | null
  result?: ZineComposeResult
  history: ZineComposeTurn[]
  proposalId?: string
  plan?: QuickLayoutPlan
  checked: boolean
  applied: boolean
  pendingReview?: string
}
const fingerprint = (project: ZineProject | null) => JSON.stringify(project?.assets ?? [])
const stale = () => new DOMException('Command expired', 'AbortError')

/** Memory-only edit capabilities; persisted cards are never reactivated. */
export function useZineComposeCommand(input: UseZineComposeCommandInput): ZineComposeCommand {
  const current = useRef(input)
  current.current = input
  const session = useRef<Session | null>(null)
  const mounted = useRef(true)
  const generation = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const locked = useRef(false)
  const handoff = useRef(false)
  const [active, setActive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [activity, setActivity] = useState('')
  const [error, setError] = useState('')
  const [, redraw] = useState(0)
  const [processView, setProcessView] = useState<{ token: number; conversationId: string; steps: ProcessStep[]; status: ProcessStatus } | null>(null)
  const t = (zh: string, en: string) => current.current.language === 'zh' ? zh : en
  const refresh = () => { if (mounted.current) redraw(value => value + 1) }
  const valid = (s: Session) => mounted.current && session.current === s
    && s.lease.check(useZineStore.getState().project, current.current.conversationId, fingerprint(useZineStore.getState().project))
  const cancel = () => {
    generation.current += 1
    controller.current?.abort()
    controller.current = null
    locked.current = false
    if (mounted.current) setProcessView(previous => previous?.status === 'running' ? { ...previous, status: 'stopped', steps: settleProcess(previous.steps, 'stopped') } : previous)
    if (mounted.current) { setBusy(false); setActivity('') }
  }
  const end = () => {
    session.current?.lease.revoke()
    session.current = null
    cancel()
    if (mounted.current) { setActive(false); setError('') }
  }

  // Check during render too: even a changed project subsequently undone must not revive a card.
  const s = session.current
  const live = !!s && s.lease.check(input.project, input.conversationId, fingerprint(input.project))
  useEffect(() => {
    if (session.current && !valid(session.current)) end()
  })
  useEffect(() => {
    mounted.current = true
    const unsubscribe = useZineStore.subscribe(() => {
      if (!handoff.current && session.current && !valid(session.current)) end()
    })
    return () => {
      mounted.current = false
      session.current?.lease.revoke()
      session.current = null
      generation.current += 1
      controller.current?.abort()
      unsubscribe()
    }
    // The subscription deliberately reads refs, not a captured conversation/project.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function run(s: Session, label: string, work: (check: () => void, signal: AbortSignal) => Promise<void>) {
    if (locked.current || current.current.disabled || !valid(s)) return
    const token = ++generation.current
    const abort = new AbortController()
    controller.current = abort
    locked.current = true
    setBusy(true); setActivity(label); setError('')
    setProcessView({ token, conversationId: s.conversationId, steps: advanceProcess([], 'start', label), status: 'running' })
    const check = () => { if (token !== generation.current || abort.signal.aborted || !valid(s)) throw stale() }
    try {
      await work(check, abort.signal); check()
      setProcessView(previous => previous?.token === token ? { ...previous, status: 'completed', steps: settleProcess(previous.steps, 'completed') } : previous)
    }
    catch (cause) {
      if (token === generation.current && valid(s) && !abort.signal.aborted) {
        setProcessView(previous => previous?.token === token ? { ...previous, status: 'failed', steps: settleProcess(previous.steps, 'failed') } : previous)
        const detail = cause instanceof Error ? cause.message : String(cause)
        setError(s.applied
          ? t(`内页已追加，但会话记录保存失败：${detail}`, `Pages were appended, but saving the conversation failed: ${detail}`)
          : t(`未改动作品：${detail}`, `Nothing was changed: ${detail}`))
      }
    } finally {
      if (token === generation.current && mounted.current) {
        locked.current = false; controller.current = null; setBusy(false); setActivity(''); refresh()
      }
    }
  }

  function data(s: Session, stage: ComposeMessage['stage']): ComposeMessage {
    return { type: 'design_assistant_command', command: 'quick-compose', version: 1, projectId: s.source.id, stage,
      assetIds: [...s.assetIds], brief: s.brief,
      ...(stage === 'materials' ? {} : { result: s.result }),
      ...(['preview', 'applied', 'undone'].includes(stage) ? { proposalId: s.proposalId } : {}),
    }
  }
  async function append(s: Session, check: () => void, role: 'user' | 'assistant', content: string, metadata?: ComposeMessage) {
    check()
    const persisted = metadata ? persistComposeMessage(metadata) : undefined
    if (new TextEncoder().encode(JSON.stringify({ content, metadata: persisted })).length > COMPOSE_MESSAGE_MAX_BYTES) {
      throw new Error(t('成刊消息超过 256 KiB，请减少素材或缩短主题。', 'The composition message exceeds 256 KiB. Reduce the materials or shorten the brief.'))
    }
    const message = await appendLocalEditorAiMessage(s.conversationId, { role, content, status: role === 'assistant' ? 'pending' : 'completed' })
    check()
    const finished = role === 'assistant'
      ? await finishLocalEditorAiMessage(message.id, { status: 'completed', content, ...(persisted ? { metadata: persisted } : {}) })
      : message
    check()
    current.current.setMessages(previous => {
      try { check() } catch { return previous }
      return previous.some(item => item.id === finished.id) ? previous.map(item => item.id === finished.id ? finished : item) : [...previous, finished]
    })
    return finished.id
  }
  const materialText = () => t('先确认本次照片。审阅会向已配置的看图模型发送压缩预览，不会修改原稿；您可以在对话中补充主题、顺序或取舍偏好，再点击“审阅所选照片”。', 'First, confirm the photos. Review sends compressed previews to your configured vision model and does not edit your work. Add your theme, sequencing or inclusion preferences in this conversation, then choose “Review selected photos”.')
  async function materials(s: Session, check: () => void) {
    const id = await append(s, check, 'assistant', materialText(), data(s, 'materials'))
    check(); s.latestId = id; s.pendingReview = undefined
  }
  async function start(brief: string) {
    if (current.current.disabled) return
    end()
    const { project, conversationId } = current.current
    if (!project || !conversationId) { setError(t('请先打开作品并等待当前会话就绪，然后重试。', 'Open a project and wait for the current conversation, then retry.')); return }
    if (brief.length > 6000) { setError(t('主题不能超过 6000 字符。', 'The brief must not exceed 6000 characters.')); return }
    const next: Session = { source: project, conversationId,
      lease: createComposeLease<ZineProject | null>(project, conversationId, fingerprint(project)),
      assetIds: getUnusedZineAssets(project).map(asset => asset.id), brief: brief.trim(), latestId: null,
      history: [], checked: false, applied: false }
    session.current = next
    setActive(true)
    await run(next, t('确认素材', 'Confirming materials'), async check => {
      const command = `${t('/快速成刊', '/quick-compose')}${next.brief ? ` ${next.brief}` : ''}`
      await append(next, check, 'user', command)
      check(); current.current.onConversationUsed(command); current.current.onInstructionChange('')
      await materials(next, check); check()
    })
  }
  async function review(s: Session, check: () => void, signal: AbortSignal, feedback: string) {
    if (!s.assetIds.length || s.assetIds.length > 40) throw new Error(t('请选择 1–40 张照片，不会自动截断。', 'Select 1–40 photos; the selection is never truncated.'))
    // Previous preview loses confirmation immediately, including when review fails or is cancelled.
    s.plan = undefined; s.checked = false; s.pendingReview = feedback; refresh()
    const history = s.result ? [...s.history, { feedback, result: s.result, selectedProposalId: s.proposalId }].slice(-8) : s.history
    const token = generation.current
    const result = await requestZineCompose({ assets: s.source.assets.filter(asset => s.assetIds.includes(asset.id)),
      brief: s.brief, language: current.current.language, modelId: current.current.modelId, history, selectedProposalId: s.proposalId, signal,
      onProgress: (stage, detail) => {
        if (signal.aborted || token !== generation.current || !valid(s)) return
        const label = {
          context: t('读取模型配置', 'Reading model configuration'),
          previews: t('准备照片预览', 'Preparing photo previews'),
          model: t('审阅照片并生成方案', 'Reviewing photos and composing'),
          validation: t('校验方案与素材引用', 'Validating proposals and references'),
        }[stage]
        setActivity(label)
        setProcessView(previous => previous?.token === token ? { ...previous,
          steps: advanceProcess(previous.steps.map(step => stage === 'validation' && step.kind === 'reasoning' && step.status === 'running' ? { ...step, status: 'completed' } : step), stage, label, detail),
        } : previous)
      },
      onEvent: event => {
        if (signal.aborted || token !== generation.current || !valid(s) || event.type !== 'reasoning-delta') return
        setProcessView(previous => {
          if (previous?.token !== token) return previous
          const id = `reasoning:${event.id}`
          const existing = previous.steps.find(step => step.id === id)
          const step: ProcessStep = { id, kind: 'reasoning', label: t('思考摘要', 'Reasoning summary'), status: 'running', detail: `${existing?.detail ?? ''}${event.text}`.slice(-12000) }
          return { ...previous, steps: existing ? previous.steps.map(item => item.id === id ? step : item) : [...previous.steps, step].slice(-100) }
        })
      },
    })
    check()
    const nextData: ComposeMessage = { ...data(s, 'result'), result }
    // 正文只留一段总述：limitations / nextQuestions 已由成刊卡的「说明」「待你确认」块承载，
    // 再把它们拼成裸段落只会在窄栏里堆成一堵墙。
    const body = result.summary
    const id = await append(s, check, 'assistant', body, nextData)
    check()
    s.result = result; s.history = history; s.proposalId = undefined; s.latestId = id; s.pendingReview = undefined
  }
  async function send(feedback: string) {
    const s = session.current
    if (!s || s.applied || !feedback.trim()) return
    await run(s, t('讨论成刊方向', 'Discussing composition'), async (check, signal) => {
      if (feedback.length > 4000 || (!s.result && s.brief.length + feedback.length + 2 > 6000)) throw new Error(t('反馈过长，请缩短后重试。', 'Feedback is too long. Shorten it and retry.'))
      await append(s, check, 'user', feedback.trim())
      check(); current.current.onConversationUsed(feedback); current.current.onInstructionChange('')
      if (!s.result) {
        s.brief = [s.brief, feedback.trim()].filter(Boolean).join('\n\n')
        await materials(s, check); check()
      } else { await review(s, check, signal, feedback.trim()); check() }
    })
  }
  async function select(s: Session, proposalId: string) {
    await run(s, t('准备排版预览', 'Preparing layout preview'), async check => {
      if (s.pendingReview !== undefined) return
      const proposal = s.result?.proposals.find(item => item.id === proposalId)
      if (!proposal) throw new Error(t('方案已失效，请重新讨论。', 'This proposal expired. Discuss a new direction.'))
      let plan: QuickLayoutPlan
      // Unknown, already placed or duplicated references mean the card is stale. Say so in prose
      // rather than leaking the planner's internal raw asset id into the reader-facing error.
      try { plan = buildAgentLayoutPlan(s.source, proposal) }
      catch { throw new Error(t('这些照片已排入内页或已不在作品中，请重新讨论成刊方向。', 'These photos are already placed or no longer in the project. Discuss the composition again.')) }
      const id = await append(s, check, 'assistant', t('这是仅追加内页的预览，尚未改稿。请核对顺序及排除项，或继续发送反馈。', 'This previews appended inner pages only. Nothing has changed. Check order and exclusions, or continue the discussion.'), { ...data(s, 'preview'), proposalId })
      check(); s.proposalId = proposalId; s.plan = plan; s.checked = false; s.latestId = id
    })
  }
  async function apply(s: Session) {
    await run(s, t('追加内页', 'Appending pages'), async check => {
      check()
      if (!s.checked || !s.plan || s.applied || current.current.instruction.trim()) return
      const metadata = data(s, 'applied')
      persistComposeMessage(metadata) // Validate before making any document changes.
      handoff.current = true
      let applied = false
      try { applied = useZineStore.getState().applyQuickLayout(s.plan) } finally { handoff.current = false }
      if (!applied) throw new Error(t('作品或编辑状态已变化，请重新开始。', 'The project or editor state changed. Start again.'))
      s.source = useZineStore.getState().project!
      s.lease.revoke()
      s.lease = createComposeLease<ZineProject | null>(s.source, s.conversationId, fingerprint(s.source))
      s.applied = true; s.checked = false; s.latestId = null
      setActive(false)
      const id = await append(s, check, 'assistant', t(`已追加 ${s.plan.addedSpreadCount} 个内页跨页，原稿与原图保留。`, `Appended ${s.plan.addedSpreadCount} inner spreads; existing work and originals were preserved.`), metadata)
      check(); s.latestId = id
    })
  }
  async function undo(s: Session) {
    await run(s, t('撤销本次成刊', 'Undoing composition'), async check => {
      check()
      const store = useZineStore.getState()
      if (!s.applied || store.project !== s.source || store.aiTaskId || store.editingSlotId) return
      const before = store.project
      handoff.current = true
      try { store.undo() } finally { handoff.current = false }
      // The undo history is memory-only: after a reload there is nothing to undo, and claiming
      // success would tell the user pages were removed when they were not.
      if (useZineStore.getState().project === before) throw new Error(t('撤销记录已失效（应用已重启），请手动删除追加的内页。', 'The undo history expired when the app restarted. Remove the appended pages manually.'))
      s.source = useZineStore.getState().project!
      s.lease.revoke()
      s.lease = createComposeLease<ZineProject | null>(s.source, s.conversationId, fingerprint(s.source))
      s.applied = false; s.latestId = null
      await append(s, check, 'assistant', t('已撤销本次追加的内页。', 'The appended inner pages were undone.'), data(s, 'undone'))
      check()
    })
  }

  function renderMessage(message: EditorAiMessageDto): ReactNode {
    if (message.role !== 'assistant') return null
    const metadata = readComposeMessage(message.metadata)
    if (!metadata) {
      const raw = message.metadata
      const isCommand = raw && typeof raw === 'object'
        && Object.getOwnPropertyDescriptor(raw, 'type')?.value === 'design_assistant_command'
        && Object.getOwnPropertyDescriptor(raw, 'command')?.value === 'quick-compose'
      return isCommand
        ? <p className="text-xs text-muted-foreground">{t('成刊记录无效，无法显示。请重新输入 /快速成刊。', 'Invalid composition record. Enter /quick-compose again.')}</p> : null
    }
    const s = session.current
    const editable = !!s && live && valid(s) && message.id === s.latestId && message.conversationId === s.conversationId && message.status === 'completed'
    /** A finished card (undone, or pages already appended) has nothing left to re-open. */
    const canRevive = () => {
      if (metadata.stage === 'undone' || metadata.stage === 'applied') return false
      if (!input.conversationId || input.project?.id !== metadata.projectId || message.conversationId !== input.conversationId) return false
      if (metadata.stage === 'result' || metadata.stage === 'materials') return true
      const proposalId = metadata.proposalId
      return Boolean(proposalId && metadata.result?.proposals.some(item => item.id === proposalId))
    }
    const reopenable = !editable && canRevive()
    /**
     * Re-open an inert card instead of leaving it dead. The session is rebuilt from the card's own
     * already-validated metadata plus the CURRENT project, so a reload, a hot update or a newer card
     * never permanently disables a quick-compose card. Nothing is trusted from the history: the
     * planner re-validates every photo reference, and the store re-validates the plan against the
     * project object before any page is appended.
     */
    const revive = (): Session | null => {
      if (!canRevive()) return null
      const conversationId = current.current.conversationId
      const project = useZineStore.getState().project
      if (!conversationId || !project || project.id !== metadata.projectId || message.conversationId !== conversationId) return null
      const proposalId = metadata.stage === 'result' || metadata.stage === 'materials' ? undefined : metadata.proposalId
      const proposal = proposalId ? metadata.result?.proposals.find(item => item.id === proposalId) : undefined
      if (metadata.stage !== 'result' && metadata.stage !== 'materials' && !proposal) return null
      const next: Session = { source: project, conversationId,
        lease: createComposeLease<ZineProject | null>(project, conversationId, fingerprint(project)),
        assetIds: [...metadata.assetIds], brief: metadata.brief, latestId: message.id, result: metadata.result,
        history: [], proposalId, checked: false, applied: false }
      // A preview card owns the plan it previews; rebuild it from the current project so the
      // confirmation appends exactly what the card shows.
      if (proposal) next.plan = buildAgentLayoutPlan(project, proposal)
      return next
    }
    const act = (action: (s: Session) => void) => {
      if (s && editable && valid(s) && s.latestId === message.id) {
        if (!locked.current && !current.current.disabled) action(s)
        return
      }
      if (locked.current || current.current.disabled) return
      let next: Session | null
      try { next = revive() }
      catch {
        setError(t('这张卡片的照片已排入内页或已不在作品中，请重新讨论成刊方向。', 'This card’s photos are already placed or no longer in the project. Discuss the composition again.'))
        return
      }
      if (!next) return
      // The user asked for this card, so it takes over as the single live capability.
      end()
      session.current = next
      setActive(true)
      action(next)
    }
    const cardProject = input.project?.id === metadata.projectId ? input.project : null
    return <ZineComposeMessageCard data={metadata} language={input.language} project={cardProject}
      readOnly={!editable} disabled={input.disabled || busy} reopenable={reopenable}
      selected={editable && s ? s.assetIds : undefined}
      assets={metadata.stage === 'materials' && cardProject ? getUnusedZineAssets(editable && s ? s.source : cardProject) : undefined}
      plan={editable && s ? s.plan : undefined} checked={!!editable && !!s && s.checked} draft={!!input.instruction.trim()}
      retry={!!editable && !!s && s.pendingReview !== undefined}
      onRetry={() => act(s => { if (!current.current.instruction.trim()) void run(s, t('重新审阅', 'Retrying review'), (check, signal) => review(s, check, signal, s.pendingReview ?? '')) })}
      onToggle={id => act(s => { s.assetIds = s.assetIds.includes(id) ? s.assetIds.filter(item => item !== id) : [...s.assetIds, id]; refresh() })}
      onReview={() => act(s => { void run(s, t('审阅照片并讨论方向', 'Reviewing photos and planning'), async (check, signal) => {
        const feedback = current.current.instruction.trim()
        if (feedback) {
          if (feedback.length + s.brief.length + 2 > 6000) throw new Error(t('主题过长，请缩短。', 'The brief is too long.'))
          await append(s, check, 'user', feedback); check()
          s.brief = [s.brief, feedback].filter(Boolean).join('\n\n'); current.current.onInstructionChange('')
        }
        await review(s, check, signal, feedback); check()
      }) })}
      onSelect={id => act(s => { void select(s, id) })}
      onCheck={value => act(s => { if (s.pendingReview === undefined && !current.current.instruction.trim()) { s.checked = value; refresh() } })}
      onApply={() => act(s => { void apply(s) })} onUndo={() => act(s => { void undo(s) })} />
  }
  const renderProcess = () => processView && processView.conversationId === input.conversationId
    ? <ProcessTimeline key={processView.token} steps={processView.steps} status={processView.status} language={input.language} /> : null
  return { active: active && live, busy, activity, error, start, send, cancel, end, renderMessage, renderProcess }
}
