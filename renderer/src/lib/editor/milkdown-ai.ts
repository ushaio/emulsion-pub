// Milkdown 悬浮工具栏「AI 润色」的桌面端实现。
//
// Milkdown 只认一个异步生成器：给它文档、选中文本和指令，它把片段一段段 yield 出来。
// 谁来消费这些片段由共享包决定 —— 现在是把结果收进「AI 润色」浮窗做左右对照，
// 用户点「替换原文」才写回正文，所以这里产出的内容不会直接砸进文档。
// 这里负责把链路接到桌面端：模型走 Go 侧本地代理（`getLocalEndpoint`，密钥留在 Go 里
// 不进前端），系统提示词每次现读「系统设置 · AI · 提示词」，用户改完设置不必重开编辑器。

import { streamEditorAiText } from '@mo-gallery/ai-agent'
import type { EditorAiChatMessage } from '@mo-gallery/ai-agent'
import type { MilkdownAiProvider } from '@mo-gallery/milkdown'
import { GetAiConfig } from '@/lib/api/editor-ai-bridge'
import { getLocalEndpoint, resolveAgentRoleModel } from '@/lib/api/editor-ai-local'
import { AI_PROMPT_EDITOR_POLISH, resolveAiPromptText } from '@/lib/ai/prompts'

/**
 * 全文上下文最多带这么多字。润色看的是选中的那一段，全文只用来对齐语气；
 * 整篇塞进去既费钱又容易把模型带偏（它会忍不住改写没选中的部分）。
 */
const POLISH_CONTEXT_MAX_CHARS = 4000

const clip = (text: string) => text.length > POLISH_CONTEXT_MAX_CHARS ? `${text.slice(0, POLISH_CONTEXT_MAX_CHARS)}…` : text

/**
 * 用户消息：一条任务说明 + 待润色的原文 + 必要的上下文。
 * 指令本身（「润色选中的文字」）由 Milkdown 侧给出，系统提示词来自设置，
 * 两者分工明确 —— 设置里改的是口吻与要求，不是这一条动作。
 */
function buildPolishUserPrompt(context: { document: string; selection: string; instruction: string }): string {
  const target = context.selection.trim() || context.document.trim()
  const surrounding = context.selection.trim() ? context.document.trim() : ''
  const sections = [
    `任务：${context.instruction}`,
    `待润色的文字：\n${target}`,
  ]
  if (surrounding && surrounding !== target) sections.push(`全文上下文（仅供理解语气与前后的衔接，不要复述，也不要改写这部分）：\n${clip(surrounding)}`)
  sections.push('输出要求：只输出润色后的文字，保持原有的 Markdown 结构。')
  return sections.join('\n\n')
}

/**
 * 生成器与"推流"的桥：`streamEditorAiText` 是回调式，Crepe 要的是可迭代对象。
 * 片段进队列、唤醒等待中的生成器；流结束或出错时也要唤醒一次，否则生成器会一直睡着。
 */
export function createMilkdownAiProvider(): MilkdownAiProvider {
  return async function* polish(context, signal) {
    const [endpoint, model, config] = await Promise.all([
      getLocalEndpoint(),
      resolveAgentRoleModel(undefined, 'text'),
      GetAiConfig(),
    ])
    signal.throwIfAborted()

    const messages: EditorAiChatMessage[] = [
      { role: 'system', text: resolveAiPromptText(config?.prompts, AI_PROMPT_EDITOR_POLISH) },
      { role: 'user', text: buildPolishUserPrompt(context) },
    ]

    const chunks: string[] = []
    let done = false
    let failure: unknown
    let produced = 0
    let wake: (() => void) | undefined
    const settle = () => { const pending = wake; wake = undefined; pending?.() }

    // 上游请求抓一个自己的 signal：Crepe 提前关掉迭代器（用户取消、再来一次）时外层 signal
    // 未必会 abort，这里自己把请求收掉，免得白烧一份 token。
    const request = new AbortController()
    const forwardAbort = () => request.abort()
    signal.addEventListener('abort', forwardAbort, { once: true })

    const run = streamEditorAiText({
      endpoint,
      model,
      messages,
      // 润色要贴着原文走，温度压低一点，别让它自作主张地重写风格。
      temperature: 0.4,
      signal: request.signal,
      onChunk: (text) => { chunks.push(text); settle() },
    }).catch((error: unknown) => { failure = error }).finally(() => { done = true; settle() })

    try {
      while (!done || chunks.length > 0) {
        signal.throwIfAborted()
        const chunk = chunks.shift()
        if (chunk !== undefined) { produced += 1; yield chunk; continue }
        await new Promise<void>((resolve) => { wake = resolve })
      }
      // 用户中止时优先报中断，而不是把 AbortError 包成「生成失败」。
      if (failure) { signal.throwIfAborted(); throw failure }
      // 一个字都没吐（连不通、被内容过滤拦下）时别进差异审阅，否则原文会被清空。
      if (produced === 0) throw new Error('AI 润色没有返回内容，请检查模型配置后重试。')
    } finally {
      signal.removeEventListener('abort', forwardAbort)
      request.abort()
      await run.catch(() => {})
    }
  }
}
