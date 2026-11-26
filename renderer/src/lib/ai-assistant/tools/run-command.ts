/**
 * 「执行命令」工具（run_command）：让内建 MOAgent 在用户的文章工作区里跑 shell 命令。
 *
 * 为什么需要：文章工作区是磁盘上的普通目录（一篇文章一个文件夹），排版相关的活儿 ——
 * 统计字数、批量改文件名、转格式、看 git 状态 —— 用 shell 一句话就能做完，而只读的
 * list_articles / read_article 只能读正文。没有这个工具时，模型只能说「我做不到」。
 *
 * 权限：每次调用都要用户在审批条上点「允许本次」。riskClass 固定为 execute，
 * AgentToolApprovalBar 对 execute 只提供「拒绝 / 允许本次」，不提供记住或本会话
 * （见 components/ai/AgentToolApprovalBar.tsx 的 canRemember）——命令的破坏力随参数
 * 变化，不能靠一次批准长期放行。
 *
 * 边界：工作目录由 Go 侧限定在文章工作区内，stdin 为空（不可交互），默认 30 秒超时
 * （上限 120 秒），stdout/stderr 各截断到 20000 字符。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'
import { RunAgentCommand } from '@/../bindings/mo-gallery-desktop/app'
import { isAgentToolSessionApproved, requestAgentToolApproval, AGENT_TOOL_APPROVAL_TIMEOUT_MS } from '@/lib/agent/tool-approval'

export const RUN_COMMAND_TOOL = 'run_command'

/** 审批记录用的伪 serverId：内建工具不属于任何 MCP 服务器，但审批按它分组。 */
export const RUN_COMMAND_SERVER_ID = 'builtin-agent'

export const RUN_COMMAND_DEFAULT_TIMEOUT_SECONDS = 30
export const RUN_COMMAND_MAX_TIMEOUT_SECONDS = 120

/** 审批条上显示的命令摘要上限。 */
const RUN_COMMAND_SUMMARY_MAX_CHARS = 240

const RUN_COMMAND_DESCRIPTION = [
  'Run one shell command inside the user\'s local article workspace and return its exit code, stdout and stderr.',
  'Every call is shown to the user for approval first (nothing is remembered), so batch related work into ONE command with && instead of firing several small ones, and say in your reply what the command is for and what you found.',
  'The working directory is limited to the article workspace: cwd defaults to its root and any path outside it is refused. Relative paths resolve against that directory. The command cannot ask questions (stdin is empty) and is killed after timeoutSeconds (default 30, maximum 120).',
  'On Windows the command may run under Git Bash (if installed) or cmd — their syntax differs, so confirm with a harmless probe like "echo ok" when it matters. On macOS it runs under bash.',
  'Use list_articles / read_article for reading articles; use this tool for what they cannot do: file listings, word counts, renames, format conversion, git state, running scripts.',
  'Inspect before you overwrite: never delete or rewrite the user\'s files without saying so first, and report the exact command and exit code when something fails.',
  'The photo library is NOT inside this workspace: to find photos call library_search_assets, never ls / find over the filesystem for images.',
].join(' ')

const RUN_COMMAND_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    command: {
      type: 'string',
      description: 'The full command line to run, e.g. "wc -m content/milkdown.md" or "ls -la".',
    },
    cwd: {
      type: 'string',
      description: 'Directory to run in: relative to the article workspace, or an absolute path inside it. Omit for the workspace root.',
    },
    timeoutSeconds: {
      type: 'integer',
      description: `Seconds before the command is killed. Default ${RUN_COMMAND_DEFAULT_TIMEOUT_SECONDS}, maximum ${RUN_COMMAND_MAX_TIMEOUT_SECONDS}.`,
    },
  },
  required: ['command'],
  additionalProperties: false,
}

/** 一行摘要：审批条只有一块窄区域，换行会被挤掉。 */
function summarizeRunCommand(command: string, cwd: string, timeoutSeconds: number): string {
  const single = command.replace(/\s+/g, ' ').trim()
  const clipped = single.length > RUN_COMMAND_SUMMARY_MAX_CHARS
    ? `${single.slice(0, RUN_COMMAND_SUMMARY_MAX_CHARS)}…`
    : single
  const suffix = [cwd ? `cwd: ${cwd}` : '', `${timeoutSeconds}s`].filter(Boolean).join(' · ')
  return suffix ? `${clipped}\n${suffix}` : clipped
}

type RunCommandResult = {
  exitCode?: number
  stdout?: string
  stderr?: string
  truncated?: boolean
  timedOut?: boolean
}

/** 给模型一句「接下来怎么办」：失败、超时、截断时它最需要这个。 */
function buildResultNote(result: RunCommandResult): string | undefined {
  if (result.timedOut) {
    return `命令超时被终止。可以放宽 timeoutSeconds（上限 ${RUN_COMMAND_MAX_TIMEOUT_SECONDS}），或者拆成更小的步骤。`
  }
  if (typeof result.exitCode === 'number' && result.exitCode !== 0) {
    return `命令失败，退出码 ${result.exitCode} —— 先看 stderr；不要在没有修正原因的情况下重复同一条命令。`
  }
  if (result.truncated) {
    return '输出太长被截断了（每个流上限 20000 字符）。需要完整内容就缩小范围，例如 head -50 / grep 过滤。'
  }
  return undefined
}

export async function executeRunCommand(
  args: unknown,
  context: { signal?: AbortSignal; toolCallId?: string } | undefined,
  conversationId: string,
  options?: {
    /** 审批等待上限（默认 120 秒；桥上会传更短的，见 MCP 调用的 100 秒上限）。 */
    approvalTimeoutMs?: number
    /** 命令本身的时长上限覆盖（桥上要与审批共享那 100 秒，所以收紧到几十秒）。 */
    maxTimeoutSeconds?: number
  },
): Promise<unknown> {
  const value = args && typeof args === 'object' ? args as Record<string, unknown> : {}
  const command = typeof value.command === 'string' ? value.command.trim() : ''
  if (!command) return { error: '缺少 command：请给出要执行的完整命令行。' }
  const cwd = typeof value.cwd === 'string' ? value.cwd.trim() : ''
  const requested = typeof value.timeoutSeconds === 'number' && value.timeoutSeconds > 0
    ? Math.floor(value.timeoutSeconds)
    : RUN_COMMAND_DEFAULT_TIMEOUT_SECONDS
  const ceiling = options?.maxTimeoutSeconds
    ? Math.min(RUN_COMMAND_MAX_TIMEOUT_SECONDS, options.maxTimeoutSeconds)
    : RUN_COMMAND_MAX_TIMEOUT_SECONDS
  const timeoutSeconds = Math.min(requested, ceiling)

  const alreadyApproved = isAgentToolSessionApproved(conversationId, RUN_COMMAND_SERVER_ID, RUN_COMMAND_TOOL)
  if (!alreadyApproved) {
    // 桥上（外部 CLI / Mastra）那条调用本身有 100 秒上限，等不到默认的 120 秒；
    // 由调用方传更短的上限，宁可早一点回「没批准」，也别让整次调用先超时。
    const approvalTimeoutMs = options?.approvalTimeoutMs ?? AGENT_TOOL_APPROVAL_TIMEOUT_MS
    const settlement = await requestAgentToolApproval({
      id: context?.toolCallId || `run-command-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      conversationId,
      serverId: RUN_COMMAND_SERVER_ID,
      serverName: '内建工具',
      toolName: RUN_COMMAND_TOOL,
      riskClass: 'execute',
      parameterSummary: summarizeRunCommand(command, cwd, timeoutSeconds),
      signal: context?.signal,
      timeoutMs: approvalTimeoutMs,
    })
    if (settlement.kind === 'cancelled') {
      return { denied: true, message: '用户中止了这一轮，命令没有执行。' }
    }
    if (settlement.kind === 'timeout') {
      return {
        denied: true,
        message: `用户没有在时限内批准（${Math.round(approvalTimeoutMs / 1000)} 秒），命令没有执行。`,
      }
    }
    if (
      settlement.decision !== 'approve'
      && settlement.decision !== 'approve_session'
      && settlement.decision !== 'approve_remembered'
    ) {
      return {
        denied: true,
        message: '用户拒绝了这条命令。换一个不依赖命令的办法；如果确实需要，先解释清楚你想做什么，再试一次。',
      }
    }
  }

  try {
    const result = await RunAgentCommand(command, cwd, timeoutSeconds)
    if (!result) return { error: '命令没有返回结果。' }
    return {
      ...result,
      note: buildResultNote(result),
    }
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : '执行命令失败' }
  }
}

/**
 * 给内建模型装「执行命令」工具。
 *
 * 需要 conversationId：审批记录按会话分组（同一会话里换个问题不会继承批准），
 * 也让审批条只显示当前会话的请求。
 */
export function buildRunCommandTools(input: { conversationId: string }): Record<string, EditorAiRuntimeTool> {
  return {
    [RUN_COMMAND_TOOL]: {
      description: RUN_COMMAND_DESCRIPTION,
      inputSchema: RUN_COMMAND_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown, context) => executeRunCommand(value, context, input.conversationId),
    },
  }
}
