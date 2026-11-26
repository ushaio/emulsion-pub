// 进程入口：读配置 → 起 HTTP → 上报端口 → 看住父进程。
//
// 常驻进程有两个必须自己负责的终局：父进程消失（Go 崩溃）时自杀，以及退出前把
// MCP 子进程全部关掉——否则下次启动会撞上一堆孤儿 stdio 进程。
import process from 'node:process'
import { serve } from '@hono/node-server'
import { LOOPBACK_HOST, readConfig } from './config.js'
import { createLogger, describeError } from './runtime/log.js'
import { createApp } from './server.js'
import { runTurn } from './agents/run-agent.js'
import { resetPool } from './mcp/client.js'

/** 父进程探活间隔：足够短以免留下孤儿，足够长以免误杀正在慢启动的父进程。 */
const PARENT_POLL_MS = 3000

function main(): void {
  const config = readConfig()
  const log = createLogger(config.logLevel)
  const startedAt = Date.now()
  const { app, registry } = createApp(
    {
      version: config.version,
      startedAt,
      log,
      maxConcurrentRuns: config.maxConcurrentRuns,
      runTurn: (request, options) => runTurn(request, options),
      resetTools: () => resetPool(log),
    },
    config.token,
  )

  let shuttingDown = false
  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    log('info', 'shutting down', { reason })
    registry.abortAll()
    try {
      await resetPool(log)
    } catch (cause) {
      log('warn', 'mcp reset failed during shutdown', { error: describeError(cause) })
    }
    process.exit(0)
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('unhandledRejection', (cause) => {
    // 单轮失败已经由 run 自己收敛，走到这里说明装配层出了问题：只记日志，不退出，
    // 否则一次工具拒绝就能把整个常驻服务带走。
    log('error', 'unhandled rejection', { error: describeError(cause) })
  })

  const server = serve(
    { fetch: app.fetch, port: config.port, hostname: LOOPBACK_HOST },
    (info) => {
      log('info', 'listening', { host: LOOPBACK_HOST, port: info.port, pid: process.pid })
      // 这一行是给 Go 侧解析的：端口 0 时只有这里能给出真实端口。
      process.stderr.write(`EMULSION_MASTRA_READY ${JSON.stringify({ port: info.port, pid: process.pid })}\n`)
    },
  )

  if (config.parentPID > 0) {
    const parentPID = config.parentPID
    const timer = setInterval(() => {
      try {
        // 信号 0 只探活，不真的发信号。
        process.kill(parentPID, 0)
      } catch {
        void shutdown(`parent ${parentPID} is gone`)
      }
    }, PARENT_POLL_MS)
    timer.unref()
  }

  // serve 返回的 server 需要在退出时关闭监听，避免端口在重启窗口里被占着。
  process.on('exit', () => {
    try {
      server.close()
    } catch {
      /* 退出路径上不再报错 */
    }
  })
}

try {
  main()
} catch (cause) {
  // 配置错误（例如缺 token）必须一行可读文本，Go 侧据此报「运行时不可用」。
  process.stderr.write(`[emulsion-mastra] fatal ${describeError(cause)}\n`)
  process.exit(1)
}
