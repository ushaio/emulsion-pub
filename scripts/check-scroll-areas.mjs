import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../renderer/package.json', import.meta.url))
const ts = require('typescript')
const root = fileURLToPath(new URL('../renderer/src', import.meta.url))
const failures = []
const files = (directory) => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? files(path.join(directory, entry.name)) : [path.join(directory, entry.name)],
)

for (const file of files(root).filter(file => file.endsWith('.tsx'))) {
  const source = fs.readFileSync(file, 'utf8')
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(ast)
      if (/^[a-z]/.test(tag) && !['textarea', 'input'].includes(tag)) {
        const className = node.attributes.properties.find(prop => prop.name?.text === 'className')?.initializer?.getText(ast) ?? ''
        const style = node.attributes.properties.find(prop => prop.name?.text === 'style')?.initializer?.getText(ast) ?? ''
        const scrolling = /\boverflow-(?:auto|scroll|[xy]-(?:auto|scroll))\b/.test(className) || /overflow(?:X|Y)?\s*:\s*['"](?:auto|scroll)['"]/.test(style)
        if (scrolling && !className.includes('scrollbar-hide')) {
          const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast))
          failures.push(`${path.relative(root, file)}:${line + 1}: use ScrollArea; move layout to contentClassName and scroll refs to viewportRef`)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
}

if (failures.length) {
  console.error(failures.join('\n'))
  process.exitCode = 1
} else {
  console.log('Scroll-area check passed: no unapproved native JSX scroll containers.')
}
