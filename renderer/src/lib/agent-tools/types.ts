/**
 * 渲染层这一侧的工具模型。
 *
 * 一条工具在两个地方出现：目录（模型看到的 name / description / schema，由 Go 侧的
 * `services/mcp/catalog.json` 生成成 `catalog.generated.ts`）与执行器（真正干活的那段
 * 代码，在 `executors/`）。两者按**工具名**对上，因此执行器不需要重写 schema，也就不
 * 存在「说明改了、schema 没改」这类漂移。
 */

/** 三台回环桥对应三个场景。工具名在三个场景之间不重名。 */
export type AgentToolScene = 'desktop' | 'zine' | 'editor'

/** 目录里的一条工具定义：就是 MCP 交给模型的那份东西。 */
export interface AgentToolSpec {
  readonly name: string
  readonly description: string
  /** 原样来自 catalog.json 的 JSON Schema（顶层 object）。 */
  readonly inputSchema: Readonly<Record<string, unknown>>
}

/** 一次工具调用，由 Go 侧经 Wails 事件送进渲染层。 */
export interface AgentToolInvocation {
  /** 调用 id，用于回填结果（`CompleteDesktopMCPCall` 等）。 */
  readonly id: string
  readonly requestId?: string
  readonly tool: string
  readonly arguments: Record<string, unknown> | null
  readonly scene: AgentToolScene
}

/**
 * 执行器的返回值是**模型直接读到的那段载荷**：
 * - 成功且内容本身就是给人读的 → 纯文本；
 * - 成功且内容要按字段取（ok / reason / 概率 / 链接） → JSON 字符串；
 * - 失败 → `{"ok":false,"error":"…"}` 信封，Go 侧据此翻成 isError。
 *
 * 之所以返回 string 而不是结构化结果：这套约定已经在三台桥里跑了很久，换结构就得同时
 * 改 Go 的 `mcpToolResult` 与所有工具的输出形状，收益为零。
 */
export type AgentToolExecutor = (invocation: AgentToolInvocation) => Promise<string>
