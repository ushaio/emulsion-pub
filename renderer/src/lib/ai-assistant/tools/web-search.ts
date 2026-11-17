/**
 * 网络搜索工具（web_search）：让编辑器里的 AI 真的能查网上的东西。
 *
 * 为什么落在 Go 侧执行：浏览器的 fetch 打不到各家搜索 API（CORS），而且 API key
 * 不该散落在渲染层。前端这里只声明工具的入参与措辞，真正的请求由 `SearchWeb`
 * 绑定完成，通道与凭据来自「系统设置 · AI · 网络搜索」。
 *
 * 与页面工具的区别：搜索**不依赖**用户是否打开着文章，所以只要配了通道就装上。
 * 没配就完全不出现在工具表里 —— 模型看不见的工具它不会去调，也就不会出现
 * 「我要搜一下」然后拿到一句「未配置」的尴尬。
 *
 * 外部 CLI Agent 走的是 desktop MCP 里的同名工具（见 services/desktop_mcp.go），
 * 两条路的名称、入参、返回结构必须保持一致，否则模型在两种 Agent 之间会学到互相
 * 矛盾的用法。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'
import { GetAiConfig, SearchWeb } from '@/lib/api/editor-ai-bridge'

export const WEB_SEARCH_TOOL = 'web_search'

/**
 * 工具说明落在 system 之后的那段轮次提示里。要点只有三个：什么时候该搜、
 * 搜到的链接要给出、搜不到不许编。
 */
export const WEB_SEARCH_TOOL_HINT = [
  '你手上有 web_search：需要**当下的事实**（新闻、价格、版本号、日期、人名、作品、正在发生的事）或者你拿不准的事，直接搜，不要凭记忆作答，也不要反问用户「要不要我搜一下」。',
  '搜索是普通的一步，不需要征求同意；一次没查准就换关键词再搜一次，最多两三轮。',
  '回答说事实时把用到的链接以 Markdown 形式给出（标题 + URL），不要把搜索结果整段粘进正文；搜不到就直说没查到，绝不许把猜测写成查到的结论。',
].join('\n')

const WEB_SEARCH_DESCRIPTION = [
  'Search the live web through the user\'s configured search channel and get back a few results (title, URL, snippet, sometimes a publish date).',
  'Use it whenever an answer depends on current facts — news, prices, releases, dates, people, works, anything you are not confident about or that happened after your training data.',
  'Searching is a normal step: do not ask the user for permission first, and do not answer such questions from memory.',
  'Cite the URLs you actually used in your reply. If nothing useful comes back, say so instead of inventing an answer.',
].join(' ')

const WEB_SEARCH_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    query: {
      type: 'string',
      description: 'The search query. A short phrase someone would type into a search box works best; keep site: or quotes only when they help.',
    },
  },
  required: ['query'],
  additionalProperties: false,
} as const

/** 设置页保存后要立刻生效，所以这个缓存只活很短时间，不是「读一次就不再看」。 */
const CONFIG_CACHE_MS = 2000
let configCache: { at: number; enabled: boolean } | null = null

/**
 * 判断是否配好了搜索通道。读的是 GetAiConfig 里的 search.provider ——
 * 空值代表关闭（见 config.AISearchConfig.Normalize）。
 */
export async function isWebSearchConfigured(): Promise<boolean> {
  const now = Date.now()
  if (configCache && now - configCache.at < CONFIG_CACHE_MS) return configCache.enabled
  try {
    const config = await GetAiConfig()
    const enabled = Boolean(config?.search?.provider)
    configCache = { at: now, enabled }
    return enabled
  } catch {
    // 读不到配置就当没配：宁可少一个工具，也不要让模型去调一个必然失败的工具。
    return false
  }
}

/** 让设置页保存后立刻丢掉缓存，不必等 2 秒。 */
export function invalidateWebSearchConfigCache(): void {
  configCache = null
}

interface WebSearchHitLike {
  title?: string
  url?: string
  snippet?: string
  published?: string
}

interface WebSearchResultLike {
  query?: string
  provider?: string
  hits?: WebSearchHitLike[]
}

/**
 * 执行一次搜索，返回直接交给模型的对象。
 *
 * 失败一律转成一句可读的话而不是抛异常：工具抛错会让整轮对话中断，
 * 而「搜索没成功」通常只是换个说法再试就能过。
 */
export async function executeWebSearch(value: unknown): Promise<Record<string, unknown>> {
  const input = (value && typeof value === 'object' ? value : {}) as { query?: unknown }
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  if (!query) {
    return { error: '搜索词是空的：query 必须是一句要查的内容。' }
  }
  try {
    const result = (await SearchWeb(query)) as WebSearchResultLike
    const hits = Array.isArray(result?.hits) ? result.hits : []
    if (hits.length === 0) {
      return {
        query,
        provider: result?.provider ?? '',
        results: [],
        note: '没有查到任何结果。换个关键词再试一次，或者直接告诉用户没找到。',
      }
    }
    return {
      query,
      provider: result?.provider ?? '',
      results: hits.map(hit => ({
        title: hit?.title ?? '',
        url: hit?.url ?? '',
        snippet: hit?.snippet ?? '',
        ...(hit?.published ? { published: hit.published } : {}),
      })),
    }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    return {
      error: `搜索失败：${message}`,
      note: '把这句话的要点告诉用户，让他去「系统设置 · AI · 网络搜索」检查通道与密钥；不要编造搜索结果。',
    }
  }
}

/**
 * 给内建模型装搜索工具。没配通道时返回 null，调用方据此既不装工具、也不拼提示词。
 */
export async function buildWebSearchTools(): Promise<Record<string, EditorAiRuntimeTool> | null> {
  if (!(await isWebSearchConfigured())) return null
  return {
    [WEB_SEARCH_TOOL]: {
      description: WEB_SEARCH_DESCRIPTION,
      inputSchema: WEB_SEARCH_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executeWebSearch(value),
    },
  }
}
