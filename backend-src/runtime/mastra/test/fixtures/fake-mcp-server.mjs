// 测试用最小 MCP server（stdio）：暴露一个 `echo` 工具，不连网。
// 由 test/agent.test.mjs 通过 RunRequest.mcpServers 以子进程方式拉起。
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

const server = new McpServer({ name: 'fake-emulsion-mcp', version: '0.0.0' })

server.registerTool(
  'echo',
  {
    description: 'echo the input text back',
    inputSchema: { text: z.string() },
  },
  async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }),
)

server.registerTool(
  'secret',
  { description: 'not whitelisted by the test', inputSchema: {} },
  async () => ({ content: [{ type: 'text', text: 'should not be selectable' }] }),
)

await server.connect(new StdioServerTransport())
