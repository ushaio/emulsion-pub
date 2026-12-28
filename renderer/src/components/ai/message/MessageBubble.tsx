import { Aperture, Check, Copy, FolderOpen, GitBranch, Loader2, Quote, RotateCcw, Sparkles } from 'lucide-react'
import { readEditorAiAssistantTrace, type EditorAiTraceBlock } from '@mo-gallery/ai-agent'
import { agentBackendIcon } from '@/components/ai/agent-backend'
import type { AiAgentBackend } from '@/pages/settings/ai/config'
import type { AiImageMetadata, EditorAiMessageDto } from '@/lib/api/types'
import type { AgentSkill } from '@/lib/agent/extensions'
import { useLanguage } from '@/contexts/LanguageContext'
import { getMessageImages } from '@/lib/ai-assistant/chat/images'
import { stripArticleFences } from '@/lib/ai-assistant/draft/message-content'
import {
  formatCompactTokenCount,
  formatGenerationDuration,
  formatTokenCount,
  getGenerationDurationMs,
  getGenerationUsage,
  resolveContextWindow,
} from '@/lib/ai-assistant/chat/utils'
import { useAiConfigStore } from '@/store/ai-config'
import { ImagePreview } from '@/components/ai/image/ImagePreview'
import { ImageViewer } from '@/components/ai/image/ImageViewer'
import { MessageImage } from '@/components/ai/image/MessageImage'
import { AssistantTrace } from './AssistantTrace'
import { MessageContent } from './MessageContent'
import { LIBRARY_SEARCH_RESULT_KIND, pickLibrarySearchCardOutput, type LibrarySearchItem } from '@/lib/ai-assistant/tools/library-result'
import { ArticleDraftInline } from '@/components/ai/ArticleDraftInline'
import { PlatformLoginInline } from '@/components/ai/PlatformLoginInline'
import { UserQuestionInline } from '@/components/ai/UserQuestionInline'
import { AccountConnectInline } from '@/components/ai/AccountConnectInline'
import { LibrarySearchResults } from './LibrarySearchResults'
import { collectImageFileNames } from './remarkImageFileNames'
import { useState, useMemo, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { motion } from 'motion/react'
import { useRiseIn } from '@/lib/ui/motion-presets'
import { ZineTaskMessage } from '@/components/zine/ZineTaskMessage'

const toolFileNamesCache = new WeakMap<object, ReadonlySet<string>>()

function isAiImageMetadata(value: unknown): value is AiImageMetadata {
  return Boolean(value && typeof value === 'object' && (value as AiImageMetadata).type === 'image')
}

/**
 * 这一轮带上的图像生成技能（`.assistant-composer-skill` 那枚标签的落库版）。
 * 技能原文不写进气泡正文，只在 metadata 里留 id 与名字，回放时照样能看到用的是哪个。
 */
function readSkillChip(value: unknown): { id: string; name: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const skill = (value as { skill?: unknown }).skill
  if (!skill || typeof skill !== 'object' || Array.isArray(skill)) return null
  const { id, name } = skill as { id?: unknown; name?: unknown }
  if (typeof id !== 'string' || !id || typeof name !== 'string' || !name) return null
  return { id, name }
}

type ModelRoute = {
  mode: 'image' | 'vision' | 'primary'
  outputModel?: string
}

function readModelRoute(value: unknown): ModelRoute | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const metadata = value as { modelRoute?: unknown }
  if (!metadata.modelRoute || typeof metadata.modelRoute !== 'object' || Array.isArray(metadata.modelRoute)) return null
  const route = metadata.modelRoute as Record<string, unknown>
  if (route.mode !== 'image' && route.mode !== 'vision' && route.mode !== 'primary') return null
  return {
    mode: route.mode,
    ...(typeof route.outputModel === 'string' && route.outputModel ? { outputModel: route.outputModel } : {}),
  }
}

function ModelRouteSummary({ route, fallbackModel, t }: {
  route: ModelRoute | null
  fallbackModel?: string
  t: (key: string) => string
}) {
  const outputModel = route?.outputModel || fallbackModel
  if (!outputModel) return null
  const label = route?.mode === 'image'
    ? t('admin.ai_model_route_image')
    : route?.mode === 'vision'
      ? t('admin.ai_model_route_vision')
      : t('admin.ai_model_route_primary')

  // 路由信息是身份行的一部分：模型名留在行内（等宽、可截断），模式说明进 title。
  return (
    <span className="ai-message__route" title={`${label} · ${outputModel}`}>{outputModel}</span>
  )
}

export function DesktopMessageBubble({ message, persistedMessageId, trace, copiedId, onCopy, onQuote, onRetry, onBranch, onEdit, agent, userName, onUseLibraryItem, onStageLibraryItems, branching, skills, agentWorkspace, extras, messageAnchorId, footer, t }: {
  message: EditorAiMessageDto
  /** 落在根节点上的消息 id，供宿主按 id 定位（如 Fork 面包屑跳回分叉点）。 */
  messageAnchorId?: string
  persistedMessageId?: string
  trace?: EditorAiTraceBlock[]
  copiedId: string | null
  onCopy: (content: string, id: string) => void
  /** 引用 / 重试 / 分支是 AI 对话页的能力；窄栏宿主不传就不渲染对应按钮。 */
  onQuote?: (msg: EditorAiMessageDto) => void
  onRetry?: (msg: EditorAiMessageDto) => void
  onBranch?: (msg: EditorAiMessageDto) => void | Promise<void>
  /**
   * 「编辑并重发」：用户改掉自己这条消息后，宿主负责截断这条之后的消息并重新发出。
   * 只有支持截断的宿主（AI 对话页）才传；窄栏宿主不传就没有这支笔。
   */
  onEdit?: (msg: EditorAiMessageDto, content: string) => void | Promise<void>
  /**
   * 这一轮是谁答的：身份行左侧那枚小图标画它的后端标志（Mastra / Claude / Codex /
   * opencode），title 里带 Agent 名字。主对话页与浮窗共用会话身份解析。
   */
  agent?: { backend: AiAgentBackend; external_kind?: string | null; name?: string | null }
  /** 用户身份行的名字：Emulsion 账号名；没有账号名时显示「你」。 */
  userName?: string
  /**
   * 资源库检索网格里「用这张继续」：把这张照片的地址交回宿主，由宿主读成附件、让用户接着
   * 说下一步（修图、出图、做文章配图……）。只有能接附件的宿主（AI 对话页）才传。
   */
  onUseLibraryItem?: (item: LibrarySearchItem) => void | Promise<void>
  /**
   * 网格里勾选若干张后「加入暂存区」：交回宿主，由它收进右侧暂存区。
   * 不传就没有复选框与悬浮工具条（浮窗、纸刊这类没有暂存区）。
   */
  onStageLibraryItems?: (items: LibrarySearchItem[]) => void | Promise<void>
  branching?: boolean
  skills?: AgentSkill[]
  /**
   * 这一轮本地 CLI Agent 实际使用的工作目录（开发阶段反馈）。目录由后端按使用场景
   * 解析、设置里看不到，只有后端下发的 workspace 事件能告诉界面它落在哪；宿主不传
   * 就不渲染。
   */
  agentWorkspace?: string
  /** 宿主专属的消息追加内容（zine 的改动集卡 / 权限确认 / 成刊卡）。 */
  extras?: ReactNode
  /** 消息下方的宿主追加区（如 Fork 的「N 个分支」角标），渲染在正文容器尾部。 */
  footer?: ReactNode
  t: (key: string) => string
}) {
  const { locale } = useLanguage()
  const language = locale === 'zh' ? 'zh' : 'en'
  const isUser = message.role === 'user'
  const imageMetadata = isAiImageMetadata(message.metadata) ? message.metadata : null
  const messageImages = getMessageImages(message.metadata)
  // 本轮消息里的图片按顺序收集，点击任一张都能在同一个查看器里左右翻页。
  const viewerUrls = messageImages.map((image) => image.url)
  const [viewerIndex, setViewerIndex] = useState<number | null>(null)
  // 编辑并重发：`draft === null` 表示没在改。点笔之后这条用户气泡原地变成输入框，
  // 发送时把改后的整句交给宿主（截断 + 重发在宿主里做，本组件不管对话链）。
  const [draft, setDraft] = useState<string | null>(null)
  const [submittingEdit, setSubmittingEdit] = useState(false)
  const saveMessageId = persistedMessageId || message.id
  const traceBlocks = trace ?? readEditorAiAssistantTrace(message.metadata)
  const processTraceBlocks = traceBlocks.filter(block => block.type !== 'text')
  const hasTraceText = traceBlocks.some(block => block.type === 'text' && block.text.length > 0)
  // 回复里可能只写 P1130924 这种主干；从本轮工具结果里把完整文件名找出来，供悬浮预览认名。
  // 工具块按对象缓存：流式期间 reasoning 每来一段都会换一次 trace 数组，但工具块本身没变。
  const knownImageFileNames = useMemo(() => {
    const names = new Set<string>()
    for (const block of traceBlocks) {
      if (block.type !== 'tool') continue
      let cached = toolFileNamesCache.get(block)
      if (!cached) {
        cached = collectImageFileNames(block)
        toolFileNamesCache.set(block, cached)
      }
      for (const name of cached) names.add(name)
    }
    return names
  }, [traceBlocks])
  // 资源库检索的结果渲染成缩略图网格：工具输出的 `kind` 与工具名同字符串，所以直接按
  // trace block 认。历史消息的 trace 也存在 metadata 里，回放同样能画出来。
  // 一条消息里可能查了好几轮（先查一个读不到的库得空、再查另一个）：只画**最后一次有
  // 结果**的那一轮，空结果不再堆一张空卡（失败原因在时间线那一行里）。
  const librarySearchResult = pickLibrarySearchCardOutput(processTraceBlocks.flatMap(block =>
    block.type === 'tool' && block.name === LIBRARY_SEARCH_RESULT_KIND && block.output !== undefined
      ? [block.output]
      : [],
  ))
  const modelRoute = readModelRoute(message.metadata)
  const skillChip = readSkillChip(message.metadata)
  // 身份图标：这条对话绑定的 Agent 的后端标志；没有就用通用标记。
  const AgentGlyph = agent ? agentBackendIcon(agent.backend, agent.external_kind ?? undefined) : null
  const generationDurationMs = getGenerationDurationMs(message.metadata)
  // 消息首次挂载时淡入 + 上移 4px（原 CSS 的 ai-workspace-enter，240ms）。
  const rise = useRiseIn(0.22)
  const generationUsage = getGenerationUsage(message.metadata)
  const inputTokens = generationUsage?.inputTokens
  const cacheReadTokens = generationUsage?.cacheReadTokens
  // 分母来自设置里的 context_windows：消息只带模型名，按已保存配置反查这个模型的窗口。
  // 没配窗口时保持「上下文 N」的原样，不臆造一个上限。
  const aiConfig = useAiConfigStore(state => state.config)
  const contextWindow = resolveContextWindow(aiConfig, modelRoute?.outputModel ?? message.model)
  const createdAtLabel = message.createdAt
    ? new Date(message.createdAt).toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    : ''
  const showActions = !isUser && (Boolean(message.content) || message.status !== 'streaming')
  const showMeta = !isUser && (generationDurationMs !== null || inputTokens !== undefined || cacheReadTokens !== undefined || showActions)
  // 用户消息的编辑入口：双击气泡正文，不再另排一支笔。流式中的那条与没有 onEdit 的宿主不给进。
  const canEdit = Boolean(onEdit) && message.status !== 'streaming' && draft === null

  const submitEdit = async () => {
    const next = (draft ?? '').trim()
    if (!onEdit || !next || submittingEdit) return
    setSubmittingEdit(true)
    try {
      await onEdit(message, next)
      setDraft(null)
    } finally {
      setSubmittingEdit(false)
    }
  }

  return (
    <motion.article {...rise} data-ai-message-id={messageAnchorId} data-message-id={message.id} className={`ai-message ${isUser ? 'ai-message--user' : 'ai-message--assistant'}`}>
      <div className="ai-message__body">
        {/* 身份行：谁在说 + 用哪个模型 + 什么时候说的，一眼可扫，不再各占一行。 */}
        <div className="ai-message__identity">
          {!isUser && (
            <span className="ai-message__assistant-mark" aria-hidden="true" title={agent?.name || undefined}>
              {AgentGlyph
                ? <AgentGlyph size={14} strokeWidth={1.6} />
                : <Aperture size={14} strokeWidth={1.6} />}
            </span>
          )}
          <span className="ai-message__identity-label" title={!isUser ? (agent?.name || undefined) : undefined}>
            {isUser
              ? (userName?.trim() || t('admin.ai_you'))
              : (agent?.name?.trim() || t('admin.ai_assistant'))}
          </span>
          {!isUser && <ModelRouteSummary route={modelRoute} fallbackModel={message.model} t={t} />}
          {createdAtLabel && <time className="ai-message__time" dateTime={message.createdAt}>{createdAtLabel}</time>}
        </div>

        {!isUser && agentWorkspace ? (
          <p
            className="mb-1.5 flex items-center gap-1.5 truncate font-mono text-caption leading-4"
            style={{ color: 'var(--muted-foreground)' }}
            title={agentWorkspace}
          >
            <FolderOpen size={14} aria-hidden="true" />
            {locale === 'zh' ? '工作目录' : 'Working directory'}: {agentWorkspace}
          </p>
        ) : null}

        {isUser ? (
          <div className="ai-message__user-surface">
            {draft !== null ? (
              // 原地编辑：抄 DeepSeek 那套 —— 气泡变成输入框，取消不写库，发送才截断重发。
              <div className="ai-message__editor">
                <textarea
                  className="ai-message__editor-input"
                  value={draft}
                  rows={Math.min(10, Math.max(2, draft.split('\n').length))}
                  autoFocus
                  disabled={submittingEdit}
                  onChange={event => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault()
                      setDraft(null)
                      return
                    }
                    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault()
                      void submitEdit()
                    }
                  }}
                  aria-label={locale === 'zh' ? '编辑消息' : 'Edit message'}
                />
                <div className="ai-message__editor-actions">
                  <span className="ai-message__editor-hint">{locale === 'zh' ? 'Ctrl/⌘ + Enter 发送' : 'Ctrl/⌘ + Enter to send'}</span>
                  <Button type="button" variant="ghost" size="sm" className="ai-message__editor-button" onClick={() => setDraft(null)} disabled={submittingEdit}>
                    {locale === 'zh' ? '取消' : 'Cancel'}
                  </Button>
                  <Button type="button" size="sm" className="ai-message__editor-button" onClick={() => void submitEdit()} disabled={submittingEdit || !draft.trim()}>
                    {submittingEdit
                      ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      : (locale === 'zh' ? '发送' : 'Send')}
                  </Button>
                </div>
              </div>
            ) : (
              <div
                className={`ai-message__user-text whitespace-pre-wrap break-words${canEdit ? ' ai-message__user-text--editable' : ''}`}
                // 编辑入口就是气泡本身：深色下也只在可编辑的那条上挂「双击编辑」的提示。
                title={canEdit ? (locale === 'zh' ? '双击编辑并重发' : 'Double-click to edit and resend') : undefined}
                onDoubleClick={() => {
                  if (!canEdit) return
                  setDraft(message.content)
                }}
              >
                {/* 技能跟着用户自己的话一起显示：标签在前、正文紧跟，和输入框里的排布一致。 */}
                {skillChip && (
                  <span className="ai-message__skill" title={skillChip.name}>
                    <Sparkles size={11} className="shrink-0" aria-hidden="true" />
                    <span className="ai-message__skill-label">{skillChip.name}</span>
                  </span>
                )}
                {message.content}
              </div>
            )}
            {messageImages.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {messageImages.map((image, index) => (
                  <MessageImage key={`${image.url}-${index}`} messageId={saveMessageId} image={image} onOpenImage={() => setViewerIndex(index)} t={t} />
                ))}
              </div>
            )}
            {viewerIndex !== null && (
              <ImageViewer images={viewerUrls} index={viewerIndex} onIndexChange={setViewerIndex} onClose={() => setViewerIndex(null)} t={t} />
            )}
            {/* 编辑入口不占一行：双击气泡正文就进编辑，免得每轮多排一条只有一支笔的条。 */}
          </div>
        ) : (
          <>
            {traceBlocks.length > 0 && (
              <div className="ai-message__trace">
                <AssistantTrace
                  blocks={traceBlocks}
                  streaming={message.status === 'streaming'}
                  status={message.status === 'streaming' ? 'running' : message.status === 'failed' || message.status === 'stopped' ? message.status : 'completed'}
                  skills={skills ?? []}
                  reasoningTokens={generationUsage?.reasoningTokens}
                  renderText={(block, streaming) => <div className="ai-message__assistant-content ai-markdown break-words">
                    <MessageContent content={block.text} streaming={streaming} t={t} fileNames={knownImageFileNames} />
                    {streaming && <span className="ml-0.5 inline-block h-4 w-[2px] animate-pulse rounded-sm bg-foreground align-middle motion-reduce:animate-none" aria-hidden="true" />}
                  </div>}
                  t={t}
                />
              </div>
            )}

            <div className="ai-message__assistant-content">
              {imageMetadata ? (
                <ImagePreview message={message} messageId={saveMessageId} metadata={imageMetadata} t={t} />
              ) : hasTraceText ? null : message.content ? (
                <div className="ai-markdown break-words">
                  <MessageContent content={message.content} streaming={message.status === 'streaming'} t={t} fileNames={knownImageFileNames} />
                  {message.status === 'streaming' && (
                    <span
                      className="ml-0.5 inline-block h-4 w-[2px] animate-pulse rounded-sm align-middle"
                      style={{ backgroundColor: 'var(--foreground)' }}
                    />
                  )}
                </div>
              ) : message.status === 'streaming' && processTraceBlocks.length === 0 ? (
                <div className="ai-message__loading" role="status">
                  <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                  <span>{t('admin.ai_thinking')}</span>
                </div>
              ) : message.status === 'completed' && messageImages.length === 0 ? (
                <p className="text-sm text-muted-foreground">{locale === 'zh' ? '模型未返回内容，可以重试。' : 'The model returned no content. You can retry.'}</p>
              ) : null}

              {messageImages.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {messageImages.map((image, index) => (
                    <MessageImage key={`${image.url}-${index}`} messageId={saveMessageId} image={image} onOpenImage={() => setViewerIndex(index)} t={t} />
                  ))}
                </div>
              )}

              {/* 资源库检索的缩略图结果：最后一次有结果的查询渲染成网格（空结果不占位）。 */}
              {librarySearchResult && (
                <LibrarySearchResults
                  result={librarySearchResult}
                  t={t}
                  {...(onUseLibraryItem ? { onUseItem: onUseLibraryItem } : {})}
                  {...(onStageLibraryItems ? { onStageItems: onStageLibraryItems } : {})}
                />
              )}

              {message.status === 'stopped' && (
                <div className="mt-2 text-xs text-muted-foreground" role="status">{t('admin.ai_generation_stopped')}</div>
              )}
              {message.status === 'failed' && message.error && (
                <p className="ai-message__error break-words" role="alert">{message.error}</p>
              )}
              {viewerIndex !== null && (
                <ImageViewer images={viewerUrls} index={viewerIndex} onIndexChange={setViewerIndex} onClose={() => setViewerIndex(null)} t={t} />
              )}
            </div>

            {/* 落稿确认卡跟着这条消息走：原稿与改动后的正文左右对照。 */}
            <ArticleDraftInline messageId={saveMessageId} language={language} />
            {/* 登录卡片（social_login_account）跟着这条消息走：扫码 / 确认账号都在卡片里，完成后留一行结果。 */}
            <PlatformLoginInline messageId={saveMessageId} />
            {/* 模型提问卡（ask_user_question）跟着这条消息走：点选项 / 填写后回复，收尾留一行记录。 */}
            <UserQuestionInline messageId={saveMessageId} />
            {/* 添加社媒账号卡片（social_login_account）跟着这条消息走：选平台 / 登录接入 / 手动登记，无超时。 */}
            <AccountConnectInline messageId={saveMessageId} />
          </>
        )}

        {showMeta && (
          <div className="ai-message__meta">
            {generationDurationMs !== null && <span>{formatGenerationDuration(generationDurationMs)}</span>}
            {/* 上下文用量：本轮真正送进模型的 token（usage.inputTokens）。比「会话累计」更有用——
                它直接回答「这一轮把多少上下文喂进去了」，模型换大换小时能立刻看出水位。 */}
            {inputTokens !== undefined && (
              <span
                title={contextWindow
                  ? (locale === 'zh'
                    ? `本轮上下文 ${formatTokenCount(inputTokens)} / 窗口 ${formatTokenCount(contextWindow)}（${Math.round(inputTokens / contextWindow * 100)}%）`
                    : `Context ${formatTokenCount(inputTokens)} / window ${formatTokenCount(contextWindow)} (${Math.round(inputTokens / contextWindow * 100)}%)`)
                  : (locale === 'zh' ? '本轮上下文（输入 tokens）' : 'Context used this turn (input tokens)')}
              >
                {locale === 'zh' ? '上下文' : 'Context'} {formatCompactTokenCount(inputTokens)}
                {contextWindow ? ` / ${formatCompactTokenCount(contextWindow)}` : ''}
              </span>
            )}
            {cacheReadTokens !== undefined && (
              <span>
                {cacheReadTokens > 0
                  ? `${t('admin.ai_cache_hit')} ${formatTokenCount(cacheReadTokens)}`
                  : t('admin.ai_cache_miss')}
              </span>
            )}
            {showActions && (
              <div className="ai-message__actions" aria-label={t('admin.ai_assistant')}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={!message.content}
                  onClick={() => onCopy(stripArticleFences(message.content), message.id)}
                  className="ai-message-action"
                  aria-label={copiedId === message.id ? t('admin.ai_copied') : t('admin.ai_copy')}
                  title={copiedId === message.id ? t('admin.ai_copied') : t('admin.ai_copy')}
                >
                  {copiedId === message.id ? <Check className="size-3" aria-hidden="true" /> : <Copy className="size-3" aria-hidden="true" />}
                </Button>
                {onQuote && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={!message.content}
                    onClick={() => onQuote(message)}
                    className="ai-message-action"
                    aria-label={t('admin.ai_quote')}
                    title={t('admin.ai_quote')}
                  >
                    <Quote className="size-3" aria-hidden="true" />
                  </Button>
                )}
                {onRetry && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => onRetry(message)}
                    disabled={branching || message.status === 'streaming'}
                    className="ai-message-action"
                    aria-label={(locale === 'zh' ? '再次发送' : 'Send again')}
                    title={t('admin.ai_retry')}
                  >
                    <RotateCcw className="size-3" aria-hidden="true" />
                  </Button>
                )}
                {onBranch && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => void onBranch(message)}
                    disabled={branching || message.status === 'streaming'}
                    className="ai-message-action"
                    aria-label={t('admin.ai_branch')}
                    title={t('admin.ai_branch')}
                  >
                    {branching ? (
                      <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                    ) : (
                      <GitBranch className="size-3" aria-hidden="true" />
                    )}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
        <ZineTaskMessage message={message} language={language} />
        {extras}
        {footer}
      </div>
    </motion.article>
  )
}
