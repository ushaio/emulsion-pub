import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const source = fileURLToPath(new URL('.', import.meta.url))
const output = path.resolve(process.argv[2])
const modules = path.join(source, 'node_modules')
const common = {
  absWorkingDir: source,
  bundle: true,
  platform: 'node',
  target: 'node22.13',
  minify: true,
  keepNames: true,
  metafile: true,
  legalComments: 'linked',
  logLevel: 'info',
}
const service = await build({
  ...common,
  entryPoints: ['src/index.ts'],
  outfile: path.join(output, 'dist', 'index.js'),
  format: 'esm',
  define: { 'process.env.WS_NO_BUFFER_UTIL': '"1"', 'process.env.WS_NO_UTF_8_VALIDATE': '"1"' },
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
})
const undici = await build({
  ...common,
  entryPoints: ['node_modules/undici/index.js'],
  outfile: path.join(output, 'node_modules', 'undici', 'index.js'),
  format: 'cjs',
})
for (const result of [service, undici]) {
  for (const entry of Object.values(result.metafile.outputs)) {
    for (const dependency of entry.imports) {
      assert.ok(!dependency.external || isBuiltin(dependency.path), `未打包依赖：${dependency.path}`)
    }
  }
}
for (const name of ['undici', '@mastra/core']) {
  const target = path.join(output, 'node_modules', name)
  mkdirSync(target, { recursive: true })
  cpSync(path.join(modules, name, 'package.json'), path.join(target, 'package.json'))
}
const coreSource = path.join(modules, '@mastra', 'core', 'dist')
const coreOutput = path.join(output, 'node_modules', '@mastra', 'core', 'dist')
mkdirSync(coreOutput, { recursive: true })
cpSync(path.join(coreSource, 'provider-registry.json'), path.join(coreOutput, 'provider-registry.json'))
cpSync(path.join(coreSource, 'capabilities'), path.join(coreOutput, 'capabilities'), {
  recursive: true,
  filter: (file) => statSync(file).isDirectory() || file.endsWith('.json'),
})
const manifest = JSON.parse(readFileSync(path.join(source, 'package.json'), 'utf8'))
writeFileSync(path.join(output, 'package.json'), JSON.stringify({
  name: manifest.name, version: manifest.version, private: true, type: 'module', main: manifest.main, engines: manifest.engines,
}, null, 2) + '\n')

const packages = new Map()
for (const input of [...Object.keys(service.metafile.inputs), ...Object.keys(undici.metafile.inputs)]) {
  if (!input.includes('node_modules/')) continue
  let dir = path.dirname(path.resolve(source, input))
  while (dir !== path.dirname(dir)) {
    const file = path.join(dir, 'package.json')
    if (existsSync(file)) {
      const pkg = JSON.parse(readFileSync(file, 'utf8'))
      if (pkg.name) { packages.set(dir, pkg); break }
    }
    dir = path.dirname(dir)
  }
}
const notices = [...packages].sort((a, b) => `${a[1].name}@${a[1].version}`.localeCompare(`${b[1].name}@${b[1].version}`)).map(([dir, pkg]) => {
  const licenses = readdirSync(dir).filter((file) => /^(licen[cs]e|copying|notice)([.-][^.]+)?$/i.test(file) && statSync(path.join(dir, file)).isFile())
  const texts = licenses.map((file) => `${file}\n${readFileSync(path.join(dir, file), 'utf8')}`)
  return [`${pkg.name}@${pkg.version}`, `License: ${pkg.license}`, ...texts].join('\n\n')
})
writeFileSync(path.join(output, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n\n' + '='.repeat(80) + '\n\n') + '\n')
