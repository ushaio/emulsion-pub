import type { EditorAiTraceBlock } from '@mo-gallery/ai-agent'
import type { ReactNode } from 'react'
import type { AgentSkill } from '@/lib/agent/extensions'
import { useLanguage } from '@/contexts/LanguageContext'
import { processSummary, processValue, type ProcessStatus, type ProcessStep } from '@/lib/ai-assistant/chat/process'
import { LIBRARY_LIST_RESULT_KIND, LIBRARY_SEARCH_RESULT_KIND, describeLibrarySearchStep, readLibraryListToolResult } from '@/lib/ai-assistant/tools/library-result'
import { ProcessTimeline } from './ProcessTimeline'
import { ThinkingBlock } from './ThinkingBlock'
import { groupAssistantTrace } from '@/lib/ai-assistant/chat/trace-groups'

export function AssistantTrace({ blocks, streaming, status, skills, reasoningTokens, renderText, t }: {
  blocks: EditorAiTraceBlock[]
  streaming: boolean
  status?: ProcessStatus
  skills: AgentSkill[]
  /** 本轮 reasoning tokens（usage.reasoningTokens），挂在「思考过程」标题右侧。 */
  reasoningTokens?: number
  renderText: (block: Extract<EditorAiTraceBlock, { type: 'text' }>, streaming: boolean) => ReactNode
  t: (key: string) => string
}) {
  const { locale } = useLanguage()
  const language = locale === 'zh' ? 'zh' : 'en'
  const groups = groupAssistantTrace(blocks)
  const reasoningCount = blocks.filter(block => block.type === 'reasoning').length
  const hasProgress = blocks.some(block => block.type === 'text' && block.phase !== 'final')
  return <div className="ai-assistant-flow">
    {groups.map((group, index) => {
      const block = group[0]
      const active = streaming && index === groups.length - 1
      if (block.type === 'text') return <div key={block.id} data-ai-trace-kind="text" data-phase={block.phase ?? 'progress'}>
        {block.phase === 'final' && hasProgress && <div className="mb-2 text-caption font-medium text-muted-foreground">{language === 'zh' ? '最终答复' : 'Final answer'}</div>}
        {renderText(block, active && block.phase !== 'final')}
      </div>
      if (block.type === 'reasoning') return <ThinkingBlock
        key={block.id}
        text={block.text}
        streaming={active}
        tokens={reasoningCount === 1 ? reasoningTokens : undefined}
        durationMs={block.startedAt !== undefined && block.endedAt !== undefined ? Math.max(0, block.endedAt - block.startedAt) : undefined}
        startedAt={block.endedAt === undefined ? block.startedAt : undefined}
        language={language}
      />
      const pending = group.some(item => item.type === 'activity' || item.type === 'tool' && (item.status === 'preparing' || item.status === 'running'))
      const failed = group.some(item => item.type === 'tool' && item.status === 'failed')
      return <TraceTools key={block.id} blocks={group} streaming={streaming && pending} status={streaming && pending ? 'running' : failed ? 'failed' : pending ? status : 'completed'} skills={skills} language={language} t={t} />
    })}
  </div>
}

function TraceTools({ blocks, streaming, status, skills, language, t }: {
  blocks: EditorAiTraceBlock[]
  streaming: boolean
  status?: ProcessStatus
  skills: AgentSkill[]
  language: 'zh' | 'en'
  t: (key: string) => string
}) {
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
  return <ProcessTimeline steps={steps} status={status ?? (streaming ? 'running' : 'completed')} language={language} />
}
