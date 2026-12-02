// 测试用最小 MCP server（stdio）：暴露一个 `echo` 工具，不连网。
// 由 test/agent.test.mjs 通过 RunRequest.mcpServers 以子进程方式拉起。
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'
import { writeFileSync } from 'node:fs'

if (process.env.TEST_MCP_PID_PATH) writeFileSync(process.env.TEST_MCP_PID_PATH, String(process.pid))

const server = new McpServer({ name: 'fake-emulsion-mcp', version: '0.0.0' })

server.registerTool(
  'identity',
  { description: 'report this isolated test process', inputSchema: {} },
  async () => ({ content: [{ type: 'text', text: JSON.stringify({ requestId: process.env.EMULSION_ZINE_REQUEST_ID ?? '', pid: process.pid }) }] }),
)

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
