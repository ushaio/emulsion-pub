/**
 * 判断用户这句话里有没有「任务」。
 *
 * 现象（2026-10-28 反馈）：用户在对话里随手输入「123」「321」这类内容，助手会把它当成
 * 文章 key 去搜索、再挑一篇开始改。用户要的是「先问一句」，不是猜。
 *
 * 这里只认最明显的一种：整句没有任何文字（只有数字、符号、表情）。这类输入看不出想做什么，
 * 却最容易被模型当成标识符。只要句子里有汉字、字母或词，就不归这里管 —— 交给模型按上下文判断，
 * 避免把「缩写」「续写」这类短指令误伤。
 */
export function isIntentlessPrompt(prompt: string | undefined): boolean {
  if (!prompt) return false
  const text = prompt.trim()
  if (!text) return false
  return !/\p{L}/u.test(text)
}

/** 贴在当前用户消息前面的一轮提示：只对「没有任务」的输入生效。 */
export const INTENTLESS_PROMPT_HINT = [
  'This user message is only digits or symbols, so it carries no task.',
  'If it is not clearly an answer to a numbered choice you just offered, do not call any tool to guess what it refers to (do not search their articles) and do not start writing or editing.',
  'Ask one short question in the user\'s language about what they want to do.',
].join(' ')
