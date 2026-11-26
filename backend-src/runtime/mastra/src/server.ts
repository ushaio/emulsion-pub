// 本地 HTTP 服务：/health 供 Go 探活，/run 用 SSE 回事件，/cancel 与 /mcp/reload
// 是两个常驻进程才需要的能力。
//
// 鉴权只有 bearer token 一种，token 由 Go 每次启动随机生成并注入环境变量；
// 这里不做 CORS、不做静态资源、不做 Mastra Studio——它不是给浏览器直接用的服务。
import { Buffer } from 'node:buffer'
import { timingSafeEqual } from 'node:crypto'
import { randomUUID } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { streamSSE } from 'hono/streaming'
import { MAX_REQUEST_BYTES, parseRunRequest, ProtocolError, type RunRequest } from './protocol/run-request.js'
import { errorEvent, isTerminal, stopEvent, type Event } from './protocol/event.js'
import { RunRegistry } from './runtime/run-registry.js'
import { describeError, type LogFn } from './runtime/log.js'

export interface ServerDeps {
  version: string
  startedAt: number
  log: LogFn
  maxConcurrentRuns: number
  /** 跑一轮，产出事件流；由 agents/run-agent 提供，测试可注入假实现。 */
  runTurn: (request: RunRequest, options: { signal: AbortSignal; log: LogFn }) => AsyncIterable<Event>
  /** 断开并重建全部 MCP 连接。 */
  resetTools: () => Promise<void>
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function bearerOf(c: Context): string {
  const header = c.req.header('authorization') ?? ''
  const prefix = 'bearer '
  return header.slice(0, prefix.length).toLowerCase() === prefix ? header.slice(prefix.length).trim() : ''
}

function jsonError(c: Context, status: 400 | 401 | 413 | 429 | 500, message: string) {
  return c.json({ ok: false, error: message }, status)
}

export interface AppHandles {
  app: Hono
  registry: RunRegistry
}

export function createApp(deps: ServerDeps, token: string): AppHandles {
  const app = new Hono()
  const registry = new RunRegistry(deps.maxConcurrentRuns)

  app.use('*', async (c, next) => {
    if (!safeEqual(bearerOf(c), token)) return jsonError(c, 401, 'unauthorised')
    await next()
  })

  app.get('/health', (c) =>
    c.json({
      ok: true,
      version: deps.version,
      pid: process.pid,
      uptimeMs: Math.max(0, Date.now() - deps.startedAt),
      runs: registry.size,
    }),
  )

  app.post(
    '/run',
    bodyLimit({
      maxSize: MAX_REQUEST_BYTES,
      onError: (c) => jsonError(c, 413, `request body exceeds ${MAX_REQUEST_BYTES} bytes`),
    }),
    async (c) => {
      let request: RunRequest
      try {
        request = parseRunRequest(await c.req.text())
      } catch (cause) {
        const status = cause instanceof ProtocolError ? 400 : 500
        deps.log('warn', 'rejected run request', { error: describeError(cause) })
        return jsonError(c, status as 400 | 500, describeError(cause))
      }

      const runId = randomUUID()
      const handle = registry.open(runId)
      if (!handle) return jsonError(c, 429, `too many concurrent runs (limit ${deps.maxConcurrentRuns})`)

      deps.log('info', 'run started', {
        runId,
        model: request.model,
        maxSteps: request.maxSteps,
        images: request.images.length,
        mcpServers: request.mcpServers.length,
      })
      c.header('X-Run-Id', runId)
      c.header('Cache-Control', 'no-store')

      return streamSSE(c, async (stream) => {
        let settled = false
        const emit = async (event: Event): Promise<void> => {
          if (isTerminal(event)) settled = true
          await stream.writeSSE({ data: JSON.stringify(event) })
        }

        // 客户端断开（Go 侧取消、渲染层关流）就等于取消这一轮。
        stream.onAbort(() => {
          if (!handle.controller.signal.aborted) {
            deps.log('info', 'client aborted the stream', { runId })
            handle.controller.abort()
          }
        })

        try {
          for await (const event of deps.runTurn(request, { signal: handle.controller.signal, log: deps.log })) {
            await emit(event)
            if (isTerminal(event)) break
          }
          if (!settled) await emit(errorEvent('run finished without a terminal event'))
        } catch (cause) {
          if (handle.controller.signal.aborted) {
            if (!settled) await emit(stopEvent('cancelled'))
          } else {
            deps.log('error', 'run failed', { runId, error: describeError(cause) })
            if (!settled) await emit(errorEvent(describeError(cause)))
          }
        } finally {
          registry.close(runId)
          deps.log('info', 'run finished', { runId })
        }
      })
    },
  )

  app.post('/cancel', async (c) => {
    let runId = ''
    try {
      const body = (await c.req.json()) as { runId?: unknown }
      runId = typeof body.runId === 'string' ? body.runId : ''
    } catch {
      return jsonError(c, 400, 'cancel body must be JSON with runId')
    }
    if (runId.length === 0) return jsonError(c, 400, 'runId is required')
    const cancelled = registry.cancel(runId)
    return c.json({ ok: true, cancelled }, 200)
  })

  app.post('/mcp/reload', async (c) => {
    await deps.resetTools()
    deps.log('info', 'mcp connections reset')
    return c.json({ ok: true }, 200)
  })

  return { app, registry }
}
