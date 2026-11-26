/**
 * 把「后端叫的名字」还原成「目录里的名字」。
 *
 * 同一条工具经过不同后端时名字会被各家加上自己的命名空间：
 *   - 内建模型（渲染层里的 AI SDK 循环）直接叫 `library_search_assets`；
 *   - Mastra 的 @mastra/mcp 拼成 `<server>_<tool>`，即 `desktop_library_search_assets`；
 *   - Claude Code 走 MCP 时拼成 `mcp__<server>__<tool>`。
 *
 * 这个名字最后会进 trace block（`block.name`），而对话里的工具卡片是按裸名认的
 * （`library-result.ts`、`AssistantTrace.tsx`、消息里的照片网格……）。不还原就会出现
 * 「同一条检索，换个后端卡片就没了」——正是这次改造要消灭的那类分裂。
 *
 * 只在**确认还原后是目录里认识的名字**时才动手：`Bash`、`bash_20250124` 这类 CLI 自己的
 * 工具名原样返回，不会被误伤。
 */
import { AGENT_TOOL_CATALOG } from './catalog.generated'

/** extensions 场景的两条 Skill 工具不在渲染层目录里（那条桥的执行落点在 Go），但同样要认。 */
const EXTENSION_TOOL_NAMES = ['list_agent_skills', 'read_agent_skill']

const SERVER_NAMES = ['desktop', 'zine', 'editor', 'extensions'] as const

const KNOWN_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...Object.values(AGENT_TOOL_CATALOG).flatMap(tools => tools.map(tool => tool.name)),
  ...EXTENSION_TOOL_NAMES,
])

export function normalizeAgentToolName(name: string): string {
  const raw = typeof name === 'string' ? name.trim() : ''
  if (!raw || KNOWN_TOOL_NAMES.has(raw)) return raw
  for (const server of SERVER_NAMES) {
    for (const prefix of [`mcp__${server}__`, `${server}_`]) {
      if (!raw.startsWith(prefix)) continue
      const bare = raw.slice(prefix.length)
      if (KNOWN_TOOL_NAMES.has(bare)) return bare
    }
  }
  return raw
}
