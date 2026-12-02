// MCP 连接池：常驻进程最大的收益就在这里——同一个 MCP server 的 initialize
// 只付一次，而不是每轮重付（实测每个 server 约 100ms，三个就是 300ms 的首字延迟）。
//
// 缓存键只取「连接身份」（command / args / env），不取 tools 白名单：白名单是
// 每轮的选择，不是连接的一部分。配置变了（例如 Go 换了端口或 token）会得到新的
// 签名，旧连接被回收，因此不存在「拿旧连接跑新配置」的可能。
import { MCPClient } from '@mastra/mcp'
import { selectTools } from './select-tools.js'
import type { MCPServerConfig } from '../protocol/run-request.js'
import { describeError, type LogFn } from '../runtime/log.js'

/** 同时保留的连接组数上限。超过就按插入顺序淘汰最旧的一组。 */
const MAX_POOLED_GROUPS = 4

interface PooledGroup {
  signature: string
  client: MCPClient
}

const pool = new Map<string, PooledGroup>()
const inflight = new Map<string, Promise<PooledGroup>>()

/** 连接身份签名：只由命令、参数、环境决定。 */
export function signatureOf(servers: MCPServerConfig[]): string {
  return JSON.stringify(
    servers.map((server) => ({
      name: server.name,
      command: server.command,
      args: server.args,
      env: Object.keys(server.env)
        .sort()
        .map((key) => [key, server.env[key]]),
    })),
  )
}

function buildServers(servers: MCPServerConfig[]): Record<string, unknown> {
  return Object.fromEntries(
    servers.map((server) => [
      server.name,
      {
        command: server.command,
        args: server.args,
        env: server.env,
        // 子进程 stderr 与本体一样走 stderr，绝不混进 HTTP 响应体。
        stderr: 'inherit',
      },
    ]),
  )
}

async function disconnect(client: MCPClient, log: LogFn): Promise<void> {
  try {
    await client.disconnect()
  } catch (cause) {
    log('warn', 'mcp disconnect failed', { error: describeError(cause) })
  }
}

async function open(servers: MCPServerConfig[], signature: string): Promise<PooledGroup> {
  // MCPClient 的构造参数类型由 @mastra/mcp 自己定义，这里只保证形状与签名一致。
  const client = new MCPClient({ servers: buildServers(servers) as never })
  return { signature, client }
}

/**
 * 取本轮可用的工具集。空 MCP 列表直接返回空对象（不建连接）。
 * 同一签名并发首轮会共享同一个初始化 Promise，避免同时打出多个 initialize。
 */
async function pooledToolsFor(request: MCPServerConfig[], log: LogFn): Promise<Record<string, unknown>> {
  if (request.length === 0) return {}
  const signature = signatureOf(request)
  let group = pool.get(signature)
  if (!group) {
    let pending = inflight.get(signature)
    if (!pending) {
      pending = open(request, signature)
      inflight.set(signature, pending)
      pending
        .then(() => inflight.delete(signature))
        .catch(() => inflight.delete(signature))
    }
    group = await pending
    if (!pool.has(signature)) {
      while (pool.size >= MAX_POOLED_GROUPS) {
        const oldest = pool.keys().next()
        if (oldest.done) break
        const entry = pool.get(oldest.value)
        pool.delete(oldest.value)
        if (entry) await disconnect(entry.client, log)
      }
      pool.set(signature, group)
    }
  }
  const { tools, errors } = await group.client.listToolsWithErrors()
  for (const [name, message] of Object.entries(errors ?? {})) {
    log('warn', 'mcp server unavailable', { server: name, error: String(message) })
  }
  return selectTools(tools as Record<string, unknown>, request)
}

export async function toolsFor(request: MCPServerConfig[], log: LogFn): Promise<{
  tools: Record<string, unknown>
  release: () => Promise<void>
}> {
  const scoped = request.filter(server => server.name === 'zine')
  const pooled = request.filter(server => server.name !== 'zine')
  const client = scoped.length ? new MCPClient({ servers: buildServers(scoped) as never }) : null
  const release = async () => {
    if (client) await disconnect(client, log)
  }
  try {
    const tools = await pooledToolsFor(pooled, log)
    if (client) {
      const discovered = await client.listToolsWithErrors()
      for (const [name, message] of Object.entries(discovered.errors ?? {})) {
        log('warn', 'mcp server unavailable', { server: name, error: String(message) })
      }
      Object.assign(tools, selectTools(discovered.tools as Record<string, unknown>, scoped))
    }
    return { tools, release }
  } catch (error) {
    await release()
    throw error
  }
}

/** 断开全部连接。用户改了 MCP 配置或进程退出时调用。 */
export async function resetPool(log: LogFn): Promise<void> {
  const groups = [...pool.values()]
  pool.clear()
  inflight.clear()
  await Promise.all(groups.map((group) => disconnect(group.client, log)))
}
