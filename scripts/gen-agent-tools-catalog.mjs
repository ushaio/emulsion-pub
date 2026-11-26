#!/usr/bin/env node
/**
 * 把 `backend-src/services/mcp/catalog.json` 同步成渲染层可 import 的 TS 副本。
 *
 * 为什么需要这一步：目录的源头在 Go 侧（`go:embed` 吃它），而渲染层跑在 Vite 里，
 * 跨根引用 `../backend-src/**` 会让 dev/build 的依赖图多一条出根路径，还要求后端目录
 * 必须先存在。生成一份 `catalog.generated.ts` 更稳：渲染层只依赖自己的 src。
 *
 * 用法：
 *   node scripts/gen-agent-tools-catalog.mjs          # 生成/覆盖
 *   node scripts/gen-agent-tools-catalog.mjs --check   # 只校验副本是否过期（CI 用）
 */
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')
const sourcePath = path.join(repoRoot, 'backend-src', 'services', 'mcp', 'catalog.json')
const targetPath = path.join(repoRoot, 'renderer', 'src', 'lib', 'agent-tools', 'catalog.generated.ts')

/** 场景顺序固定：与 Go 侧三台 MCP 服务的出场顺序一致，diff 才稳定。 */
const SCENES = [
  { key: 'desktop', constant: 'DESKTOP_TOOLS', label: 'desktop：当前打开的那一页' },
  { key: 'zine', constant: 'ZINE_TOOLS', label: 'zine：影集跨页' },
  { key: 'editor', constant: 'EDITOR_TOOLS', label: 'editor：实时编辑器' },
]

const checkOnly = process.argv.includes('--check')

function fail(message) {
  console.error(`gen-agent-tools-catalog: ${message}`)
  process.exit(1)
}

/** TS 字符串字面量：JSON 转义与 TS 的字符串转义在我们要处理的字符集上等价。 */
function literal(value) {
  return JSON.stringify(value)
}

async function main() {
  const source = await readFile(sourcePath, 'utf8')
  let catalog
  try {
    catalog = JSON.parse(source)
  } catch (error) {
    fail(`${path.relative(repoRoot, sourcePath)} 不是合法 JSON：${error.message}`)
  }

  const blocks = []
  for (const scene of SCENES) {
    const entry = catalog[scene.key]
    if (!entry) fail(`catalog.json 缺少场景 ${scene.key}`)
    if (!Array.isArray(entry.tools) || entry.tools.length === 0) fail(`场景 ${scene.key} 没有工具`)
    const tools = []
    const seen = new Set()
    for (const tool of entry.tools) {
      for (const field of ['name', 'description', 'inputSchema']) {
        if (tool[field] === undefined || tool[field] === null) {
          fail(`场景 ${scene.key} 有工具缺少 ${field}`)
        }
      }
      if (seen.has(tool.name)) fail(`场景 ${scene.key} 的工具名重复：${tool.name}`)
      seen.add(tool.name)
      const schema = JSON.stringify(tool.inputSchema, null, 2).split('\n')
      const schemaBlock = [`    inputSchema: ${schema[0]}`, ...schema.slice(1).map(line => `    ${line}`)]
      schemaBlock[schemaBlock.length - 1] += ','
      tools.push(
        [
          '  {',
          `    name: ${literal(tool.name)},`,
          `    description: ${literal(tool.description)},`,
          ...schemaBlock,
          '  },',
        ].join('\n'),
      )
    }
    blocks.push(
      [
        `/** ${scene.label} */`,
        `const ${scene.constant}: readonly AgentToolSpec[] = [`,
        ...tools,
        ']',
      ].join('\n'),
    )
  }

  // digest 只覆盖「真正发射到渲染层的三个场景」，不 hash 整个 catalog.json：
  // 目录里还有 extensions 这类渲染层不实现的场景，它的描述一改就会让 --check
  // 毫无理由地报「副本过期」，逼着一份内容没变的文件重新生成。
  const digest = createHash('sha256')
    .update(
      JSON.stringify(
        SCENES.map(scene => ({
          scene: scene.key,
          tools: catalog[scene.key].tools.map(tool => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
        })),
      ),
    )
    .digest('hex')

  const output = [
    '// ⚠️ 此文件由 `pnpm gen:agent-tools` 生成，不要手改。',
    '//',
    `// 来源：backend-src/services/mcp/catalog.json（desktop/zine/editor 投影 sha256 ${digest}）`,
    '// 生成脚本：scripts/gen-agent-tools-catalog.mjs',
    '//',
    '// 为什么要这份副本：渲染层跑在 Vite 里，不适合跨根引用 backend-src 下的文件；',
    '// 目录的源头只有一个，改工具描述改 catalog.json，然后跑一次生成命令。',
    '',
    "import type { AgentToolScene, AgentToolSpec } from './types'",
    '',
    ...blocks.flatMap(block => [block, '']),
    'export const AGENT_TOOL_CATALOG: Record<AgentToolScene, readonly AgentToolSpec[]> = {',
    ...SCENES.map(scene => `  ${scene.key}: ${scene.constant},`),
    '}',
    '',
    `export const AGENT_TOOL_CATALOG_SHA256 = ${literal(digest)}`,
    '',
  ].join('\n')

  if (checkOnly) {
    let current
    try {
      current = await readFile(targetPath, 'utf8')
    } catch {
      fail(`缺少 ${path.relative(repoRoot, targetPath)}，请先跑一次生成命令`)
    }
    if (current !== output) {
      fail(
        `${path.relative(repoRoot, targetPath)} 已过期：catalog.json 变了但副本没重新生成（跑 ` +
          '`pnpm gen:agent-tools`）',
      )
    }
    console.log(`agent-tools 目录副本是最新的（sha256 ${digest}）`)
    return
  }

  await writeFile(targetPath, output, 'utf8')
  const counts = SCENES.map(scene => `${scene.key}=${catalog[scene.key].tools.length}`).join(' ')
  console.log(`已写入 ${path.relative(repoRoot, targetPath)}（${counts}，sha256 ${digest}）`)
}

main().catch(error => fail(error?.stack ?? String(error)))
