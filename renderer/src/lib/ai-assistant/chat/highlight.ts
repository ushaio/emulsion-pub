/**
 * 对话里围栏代码块的语法着色。
 *
 * 为什么是 highlight.js 而不是 shiki：shiki 的准确度更好，但要经 Oniguruma 的 wasm 引擎，
 * 打包后多一个 wasm 资源、初始化还是异步的——代码块得先渲染一遍纯文本再等它算完，流式
 * 输出时会闪。这里要的只是「关键字/字符串/注释能分出来」，hljs 是纯 JS、同步、按需注册
 * 语言，打包体积也可控（只注册下面这张清单，不引全量）。
 *
 * 着色全部在这个模块里同步完成，组件拿到的是一段已经转义好的 HTML；hljs 自己会转义
 * `<` / `&`，直接 innerHTML 是安全的。
 */
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import go from 'highlight.js/lib/languages/go'
import ini from 'highlight.js/lib/languages/ini'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import kotlin from 'highlight.js/lib/languages/kotlin'
import markdown from 'highlight.js/lib/languages/markdown'
import php from 'highlight.js/lib/languages/php'
import python from 'highlight.js/lib/languages/python'
import ruby from 'highlight.js/lib/languages/ruby'
import rust from 'highlight.js/lib/languages/rust'
import scss from 'highlight.js/lib/languages/scss'
import sql from 'highlight.js/lib/languages/sql'
import swift from 'highlight.js/lib/languages/swift'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'

/**
 * 注册清单 = 对话里真会出现的语言。别名（ts / js / py / sh / yml / html / toml / md…）
 * 由各语法自带的 alias 表覆盖，`hljs.getLanguage()` 会自己解析，不必额外登记。
 */
const GRAMMARS = {
  bash, c, cpp, csharp, css, diff, dockerfile, go, ini, java, javascript, json,
  kotlin, markdown, php, python, ruby, rust, scss, sql, swift, typescript, xml, yaml,
} as const

let prepared = false

function prepare(): void {
  if (prepared) return
  prepared = true
  for (const [name, grammar] of Object.entries(GRAMMARS)) hljs.registerLanguage(name, grammar)
}

/** 自动识别时只在这些语言里挑：全量探测会把中文散文认成奇怪的语法。 */
const AUTO_DETECT_LANGUAGES = Object.keys(GRAMMARS)

/**
 * 给一段源码着色，返回可直接放进 `<code>` 的 HTML；返回 `undefined` 表示不着色
 * （调用方按纯文本渲染）。
 *
 * 围栏没写语言时走 `highlightAuto`：真代码能认出个大概，而整段是散文时 relevance 为 0，
 * 这时宁可不着色，也别给一句话套上满地彩色 token。
 */
export function highlightCode(code: string, language: string): string | undefined {
  if (!code.trim()) return undefined
  prepare()
  const lang = language.trim().toLowerCase()
  try {
    if (lang && hljs.getLanguage(lang)) {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value
    }
    const auto = hljs.highlightAuto(code, AUTO_DETECT_LANGUAGES)
    return auto.relevance > 0 ? auto.value : undefined
  } catch {
    return undefined
  }
}

/** 语言展示名：把常见缩写还原成正式拼写，认不出的原样显示。 */
const LANGUAGE_LABELS: Record<string, string> = {
  bash: 'Bash', sh: 'Shell', zsh: 'Shell', shell: 'Shell', console: 'Shell',
  c: 'C', cpp: 'C++', csharp: 'C#', cs: 'C#',
  css: 'CSS', scss: 'SCSS', diff: 'Diff', dockerfile: 'Dockerfile', docker: 'Dockerfile',
  go: 'Go', golang: 'Go', ini: 'INI', toml: 'TOML', java: 'Java',
  javascript: 'JavaScript', js: 'JavaScript', jsx: 'JSX', mjs: 'JavaScript', cjs: 'JavaScript',
  json: 'JSON', kotlin: 'Kotlin', kt: 'Kotlin', markdown: 'Markdown', md: 'Markdown',
  php: 'PHP', python: 'Python', py: 'Python', ruby: 'Ruby', rb: 'Ruby',
  rust: 'Rust', rs: 'Rust', sql: 'SQL', swift: 'Swift',
  typescript: 'TypeScript', ts: 'TypeScript', tsx: 'TSX',
  xml: 'XML', html: 'HTML', svg: 'SVG', yaml: 'YAML', yml: 'YAML',
}

export function codeLanguageLabel(language: string): string {
  const lang = language.trim().toLowerCase()
  if (!lang) return ''
  return LANGUAGE_LABELS[lang] ?? language.trim()
}
