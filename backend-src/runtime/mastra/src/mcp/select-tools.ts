// 只保留每个 MCP server 的 tools 白名单。
// @mastra/mcp 的键名是 `<serverName>_<toolName>`，白名单里给的是裸 toolName。
//
// 白名单为空表示「这台 server 没有静态名单」，不是「什么都不许」。动态目录的 server
// （extensions：工具取决于用户此刻装了哪些 MCP server）在 Go 侧没法写出名单，只能靠
// 空列表放行，再由 server 自己决定 tools/list 里有什么。若把空当成拒绝，这类 server
// 在 mastra 里会整条能力面消失，而 CLI 侧却是全量放开 —— 同一个 Agent 换后端就少一半
// 能力，正是这次改造要消灭的东西。
//
// 白名单按 server 名长度降序匹配，理由同 stripServerPrefix：前缀重叠时不能误判归属。
import { stripServerPrefix } from '../protocol/stream-map.js'

export function selectTools(
  tools: Record<string, unknown> | undefined,
  mcpServers: { name: string; tools: string[] }[],
): Record<string, unknown> {
  const selected: Record<string, unknown> = {}
  const namespaces = mcpServers
    .map((server) => ({ name: server.name, allowed: new Set(server.tools ?? []) }))
    .sort((a, b) => b.name.length - a.name.length)
  for (const [key, tool] of Object.entries(tools ?? {})) {
    for (const { name, allowed } of namespaces) {
      const prefix = `${name}_`
      if (!key.startsWith(prefix)) continue
      // 空名单 = 不设限（动态目录），见文件头注释。
      if (allowed.size === 0 || allowed.has(key.slice(prefix.length))) selected[key] = tool
      break
    }
  }
  return selected
}

export function requireTools(tools: Record<string, unknown>, serverNames: string[], required: string[]): void {
  const available = new Set(Object.keys(tools).map(name => stripServerPrefix(name, serverNames)))
  const missing = required.filter(name => !available.has(name))
  if (missing.length > 0) {
    throw new Error(`Skill 所需工具未连接：${missing.join('、')}；请检查 MCP 服务后重试`)
  }
}
