import type { EditorAiTraceBlock } from '@mo-gallery/ai-agent'
import type { AgentSkill } from '@/lib/agent/extensions'
import { useLanguage } from '@/contexts/LanguageContext'
import { processSummary, processValue, type ProcessStatus, type ProcessStep } from '@/lib/ai-assistant/chat/process'
import { LIBRARY_LIST_RESULT_KIND, LIBRARY_SEARCH_RESULT_KIND, describeLibrarySearchStep, readLibraryListToolResult } from '@/lib/ai-assistant/tools/library-result'
import { ProcessTimeline } from './ProcessTimeline'
import { ThinkingBlock } from './ThinkingBlock'

export function AssistantTrace({ blocks, streaming, status, skills, reasoningTokens, t }: {
  blocks: EditorAiTraceBlock[]
  streaming: boolean
  status?: ProcessStatus
  skills: AgentSkill[]
  /** 本轮 reasoning tokens（usage.reasoningTokens），挂在「思考过程」标题右侧。 */
  reasoningTokens?: number
  t: (key: string) => string
}) {
  const { locale } = useLanguage()
  const language = locale === 'zh' ? 'zh' : 'en'
  const last = blocks.at(-1)
  // 思考与工具分开：DeepSeek 那条路是「先看它想了什么，再看它动了什么」，
  // 两者混进同一列时，一串工具卡片会把思考挤得只剩一行标题。
  const reasoningText = blocks
    .flatMap(block => block.type === 'reasoning' ? [block.text] : [])
    .join('\n\n')
    .trim()
  const reasoningStreaming = streaming && last?.type === 'reasoning'
  // 用时来自 trace 块上的 startedAt / endedAt（见 reduceEditorAiTrace）：多段思考各封各的口，
  // 这里只把已封口的加起来；还开着的那段把起点交给思考卡自己走表。
  let reasoningDurationMs = 0
  let reasoningStartedAt: number | undefined
  for (const block of blocks) {
    if (block.type !== 'reasoning' || block.startedAt === undefined) continue
    if (block.endedAt === undefined) {
      reasoningStartedAt = block.startedAt
      continue
    }
    reasoningDurationMs += Math.max(0, block.endedAt - block.startedAt)
  }
  const steps: ProcessStep[] = blocks.flatMap((block): ProcessStep[] => {
    if (block.type === 'text' || block.type === 'reasoning') return [] // 正文归消息体，思考归 ThinkingBlock。
    if (block.type === 'activity') return streaming ? [{ id: block.id, kind: 'phase', label: language === 'zh' ? '等待模型响应' : 'Waiting for model', status: 'running' }] : []
    let label = block.name || (language === 'zh' ? '工具调用' : 'Tool call')
    if (block.name === 'read_agent_skill' && block.input && typeof block.input === 'object') {
      const skillId = (block.input as { skillId?: unknown }).skillId
      if (typeof skillId === 'string') label = `Skill: ${skills.find(skill => skill.id === skillId)?.name || skillId}`
    }
    // 给这一步配一行预览（run_command 显示命令、read_article 显示 key）：工具名本身看不出
    // 它在动哪个文件，展开才看得到太慢；完整输入仍在展开区里。
    const summary = block.input !== undefined ? processSummary(block.input) : ''
    // 资源库检索的「结果」已经渲染成缩略图网格（见 MessageBubble），展开区里再摊一遍 JSON
    // 只是噪音：那一行只留「多少张 / 哪些库」，没查成时把原因写在 detail 里。
    const isLibrarySearch = block.name === LIBRARY_SEARCH_RESULT_KIND
    if (isLibrarySearch) label = language === 'zh' ? '查询资源库' : 'Search library'
    // 库清单同样只留一句「N 个资源库」：用户不需要看盘符与每条状态。
    if (block.name === LIBRARY_LIST_RESULT_KIND) {
      const list = readLibraryListToolResult(block.output)
      const count = list ? `${list.total} ${language === 'zh' ? '个资源库' : 'libraries'}` : ''
      return [{ id: block.id, kind: 'tool', label: language === 'zh' ? '读取资源库列表' : 'List libraries',
        status: block.status === 'preparing' || block.status === 'running' ? 'running' : block.status,
        ...(count ? { summary: count } : {}),
        ...(block.error ? { detail: block.error } : {}),
      }]
    }
    const librarySearch = isLibrarySearch ? describeLibrarySearchStep(block.input, block.output, language) : undefined
    return [{ id: block.id, kind: 'tool', label,
      status: block.status === 'preparing' || block.status === 'running' ? 'running' : block.status,
      ...(librarySearch
        ? (librarySearch.summary ? { summary: librarySearch.summary } : {})
        : summary ? { summary } : {}),
      ...(isLibrarySearch
        ? (librarySearch?.summary || block.input === undefined ? {} : { input: processValue(block.input) })
        : block.input !== undefined ? { input: processValue(block.input) } : block.inputText ? { detail: t('admin.ai_tool_preparing') } : {}),
      ...(isLibrarySearch
        ? (librarySearch?.detail ? { detail: librarySearch.detail } : {})
        : block.output !== undefined ? { output: processValue(block.output) } : {}),
      ...(block.error ? { detail: block.error } : {}),
    }]
  })
  return <>
    {reasoningText && (
      <ThinkingBlock
        text={reasoningText}
        streaming={reasoningStreaming}
        tokens={reasoningTokens}
        durationMs={reasoningDurationMs > 0 ? reasoningDurationMs : undefined}
        startedAt={reasoningStartedAt}
        language={language}
      />
    )}
    <ProcessTimeline steps={steps} status={status ?? (streaming ? 'running' : 'completed')} language={language} />
  </>
}
