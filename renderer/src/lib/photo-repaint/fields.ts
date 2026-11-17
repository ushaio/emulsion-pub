/**
 * Skill 提示词里的「待填字段」识别。
 *
 * 官方 skill 的 instructions 是写给人看的模板，常用 `PLACE: [optional]` 这种方括号占位
 * 表示「这里由用户补」（例：设计台 postcard 风格末尾的 PLACE / DATE / CAPTION）。这里把
 * 它们解析出来，交给页面渲染成「补充参数」输入框；提交前再把填了值的行写回去，其余文本
 * 一字不动 —— 留空的字段保持作者原样（`[optional]` 这类标记对模型也不是指令，所以不擅自
 * 改写或删行，改与不改都看得见：提示词就在同一个面板里）。
 */

export interface PromptField {
  /** 行内标签，同时作为取值键 */
  key: string
  /** 方括号里的原文，直接用作用户输入框的 placeholder */
  placeholder: string
}

/** 每行形如 `PLACE: [optional]`（容忍缩进、`- ` 等符号列表前缀、中英文冒号与全角方括号）。 */
const FIELD_LINE = /^(\s*(?:[-*•·]\s+)?)([\p{L}\p{N}][\p{L}\p{N} _/&·()（）-]{0,39})\s*[:：]\s*[\[［]([^\]］]*)[\]］]\s*$/u

interface ParsedFieldLine {
  /** 缩进与列表符号，填值回写时原样保留 */
  prefix: string
  key: string
  placeholder: string
}

function parseFieldLine(line: string): ParsedFieldLine | null {
  const match = FIELD_LINE.exec(line)
  if (!match) return null
  return { prefix: match[1], key: match[2].trim(), placeholder: match[3].trim() }
}

/** 按出现顺序取出提示词里的待填字段，同名只登记一次（回写时同名行会一起填）。 */
export function extractPromptFields(text: string): PromptField[] {
  const fields: PromptField[] = []
  const seen = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const parsed = parseFieldLine(line)
    if (!parsed || seen.has(parsed.key)) continue
    seen.add(parsed.key)
    fields.push({ key: parsed.key, placeholder: parsed.placeholder })
  }
  return fields
}

/** 把用户填的值写回对应行（`PLACE: [optional]` → `PLACE: 上海`）；未填或空白的行保持原样。 */
export function applyPromptFields(text: string, values: Record<string, string>): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const parsed = parseFieldLine(line)
      if (!parsed) return line
      const value = values[parsed.key]?.trim()
      if (!value) return line
      return `${parsed.prefix}${parsed.key}: ${value}`
    })
    .join('\n')
}
