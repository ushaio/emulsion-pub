// 服务进程的启动配置。全部来自环境变量：由 Go 侧 supervisor 在 spawn 时注入，
// 不读桌面配置文件、不读 .env——这个进程只属于当前这一台桌面，配置的唯一来源是
// 拉起它的那一方。
import process from 'node:process'

export const LOOPBACK_HOST = '127.0.0.1'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface ServiceConfig {
  /** 监听端口；0 表示由系统分配（Go 侧通常已经选好一个空闲端口再传进来）。 */
  port: number
  /** 每次启动随机生成的 bearer token；为空直接拒绝启动。 */
  token: string
  /** 桌面版本号，只用于 /health 与日志，不参与逻辑。 */
  version: string
  /** 父进程 pid：父进程消失后本服务自杀，避免 Go 崩溃留下孤儿。 */
  parentPID: number
  logLevel: LogLevel
  /** 单轮并发上限：超过就拒绝，而不是让多个 run 抢同一批 MCP 子进程。 */
  maxConcurrentRuns: number
}

const LOG_LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error']

function readInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  return Number.isFinite(parsed) ? parsed : fallback
}

function readLogLevel(value: string | undefined): LogLevel {
  const normalized = String(value ?? '').trim().toLowerCase()
  return (LOG_LEVELS as string[]).includes(normalized) ? (normalized as LogLevel) : 'info'
}

/**
 * 读取并校验启动配置。缺 token 是硬错误：没有 token 的本地 HTTP 服务等于把
 * 「谁能驱动这个 Agent」交给了同机上任意进程。
 */
export function readConfig(env: NodeJS.ProcessEnv = process.env): ServiceConfig {
  const token = String(env.EMULSION_MASTRA_TOKEN ?? '').trim()
  if (token.length < 16) {
    throw new Error('EMULSION_MASTRA_TOKEN is missing or too short (at least 16 characters)')
  }
  return {
    // 端口允许为 0：单测与「让系统挑」都走这条。
    port: Math.max(0, readInt(env.EMULSION_MASTRA_PORT, 0)),
    token,
    version: String(env.EMULSION_MASTRA_VERSION ?? '0.0.0').trim() || '0.0.0',
    parentPID: Math.max(0, readInt(env.EMULSION_MASTRA_PARENT_PID, 0)),
    logLevel: readLogLevel(env.EMULSION_MASTRA_LOG_LEVEL),
    maxConcurrentRuns: Math.max(1, readInt(env.EMULSION_MASTRA_MAX_RUNS, 4)),
  }
}
