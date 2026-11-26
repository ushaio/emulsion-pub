/**
 * 「生成图片」工具（generate_image）：让内建 MOAgent 在生图模式下调起真正的生图模型。
 *
 * 为什么需要：生图原本是一条和对话完全无关的直连链路（前端拉 SSE 打 /ai/generate），
 * 模型既没有机会先问清缺失的信息（要印在画面上的文字、品牌名、用途尺寸），也没机会
 * 看看结果再决定要不要重来。装上这个工具之后，规划交给对话模型，出图交给生图模型。
 *
 * 解耦：工具用的是自己的 AbortController，不理会对话流的 signal。用户点了停止、或者说
 * 对话流因为任何原因断了，生图请求照常跑完 —— 图片是 Go 侧落库的另一条消息，等这轮结束
 * 或下次打开会话就能看到。这是刻意为之，不是漏传 signal。
 *
 * 落库：请求带 skipUserMessage:true。这一轮的用户消息已经由对话轮次写过一次，Go 侧若再
 * 写一条，对话里会出现两条一样的提问。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'

export const GENERATE_IMAGE_TOOL = 'generate_image'

/** 画面比例的短名 → 生图接口认的像素尺寸（与 Go 侧 normalizeImageSize 的白名单一致）。 */
const IMAGE_SIZE_BY_ASPECT = {
  square: '1024x1024',
  portrait: '1024x1792',
  landscape: '1792x1024',
} as const

type ImageAspect = keyof typeof IMAGE_SIZE_BY_ASPECT

const GENERATE_IMAGE_DESCRIPTION = [
  'Generate one image from a text prompt and add it to this conversation.',
  'Before calling: if the request (or the Skill you are following) depends on information only the user can give — text that must appear in the image, brand or product names, exact copy, the intended use or required aspect ratio — ask them in one short sentence and wait for the answer. Do not invent such details, and do not ask about anything you can decide yourself.',
  'When you call it, write the prompt yourself: describe subject, composition, lighting, palette, style and any text to render, concretely and without meta commentary. Do not paste the user\'s chat message verbatim, and do not mention tools or Skills inside the prompt.',
  'If the user attached photos in this turn (or earlier in this conversation), the call edits them: the tool itself instructs the image model to keep the photo\'s subject, framing and layout, so your prompt should describe only the restyle and the text to render, not re-describe the scene. Pass recompose: true only when the user explicitly asked for a different composition, angle or crop.',
  'The call returns after the image has been generated and saved; the picture appears in the conversation as its own message. Every call costs the user real money, so exactly one call per reply unless they explicitly asked for several options in this message. If the result came out clearly wrong, say what is wrong and ask whether to redo it — do not quietly generate a second one.',
].join(' ')

const GENERATE_IMAGE_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    prompt: {
      type: 'string',
      description: 'Complete description of the image to generate. Concrete subject, composition, lighting, palette, style, and any text that must be rendered.',
    },
    aspect: {
      type: 'string',
      enum: ['square', 'portrait', 'landscape'],
      description: 'Aspect ratio: square (1:1), portrait (2:3), landscape (16:9). Omit to use the size currently selected in the composer.',
    },
    userConfirmedSlots: {
      type: 'boolean',
      description: 'Set to true only after you have actually asked the user about the Skill\'s user-fillable slots (PLACE / DATE / CAPTION …) and they answered. Leave it out otherwise. Never invent values for those slots.',
    },
    recompose: {
      type: 'boolean',
      description: 'Only when the user explicitly asked for a different composition, crop or viewpoint than the photo (e.g. "换个角度""重新构图""不要这张的构图"). Leave it out otherwise: by default the photo\'s subject, framing and layout are preserved and your prompt only describes the restyle.',
    },
  },
  required: ['prompt'],
  additionalProperties: false,
} as const

/**
 * 有参考图时，由代码加在提示词最前面的一段。
 *
 * 为什么不能只靠提示词约束模型：实测它会跳过「在照片基础上改」这件事，直接对着照片内容
 * 重新写一整幅画面（「A premium minimalist poster… a canopy of parasols floats overhead…」），
 * 生图模型就照着文字重排了构图 —— 伞的疏密、屋檐位置全变，看着就是文生图。Skill 里那些
 * 「标题压左上 / 留白三成 / 版式」的要求会进一步把它推向重新设计。
 * 所以这段由代码无条件加上，模型写的那部分只负责「变成什么样」。
 */
function buildReferencePrefix(count: number): string {
  const plural = count > 1
  const subject = plural ? 'the uploaded photographs' : 'the uploaded photograph'
  return `Edit ${subject} in place. Keep ${plural ? 'their subjects' : 'its subject'}, viewpoint, camera angle, framing and the layout of what is actually in the frame — the same objects in the same positions and proportions. Repaint ${plural ? 'them' : 'it'} in the style described below and add the requested labels or text, but do not replace the scene with a different one, do not re-arrange the contents, and do not invent elements that are not in the photo.`
}

/**
 * 找出 Skill 里那些留给用户本人填的槽位（例如 `PLACE: [optional]`）。
 *
 * 为什么要有这一步：Skill 只要写着 optional 并给了留空规则，模型就会认为「留空是合法路径」
 * 直接开画 —— 一句不吭地替用户决定了地点、日期、文案。这种槽位靠通用措辞压不住，必须先认出来、
 * 点名到具体字段，它才知道在等谁。
 */
export function detectUserSlots(text: string): string[] {
  if (!text) return []
  const slots: string[] = []
  // `NAME: [optional]` / `NAME：【请填写】` 这类成对写法
  const linePattern = /^[ \t]*([A-Z][A-Z0-9 _-]{0,40}?)[ \t]*[:：][ \t]*[\[【]([^\]】]{0,40})[\]】][ \t]*$/gm
  for (const match of text.matchAll(linePattern)) {
    const hint = match[2]
    if (!/optional|required|your|请填|可选|待填|自己填|填写/i.test(hint)) continue
    const name = match[1].trim()
    if (name && !slots.includes(name)) slots.push(name)
  }
  // `{{name}}` 这种模板变量
  for (const match of text.matchAll(/\{\{\s*([A-Za-z][\w .-]{0,40}?)\s*\}\}/g)) {
    const name = match[1].trim()
    if (name && !slots.includes(name)) slots.push(name)
  }
  return slots
}

/** 追加到本轮用户消息前面的说明：模型看不见自己的工具表，只看得见这段文字。 */
export function buildImageToolHint(userSlots: string[], hasReferenceImages = false): string {
  const lines = ['本轮是生图任务，你手上有 generate_image 工具。']
  if (userSlots.length > 0) {
    lines.push(
      `这份 Skill 里留了几个要用户本人填的槽位：${userSlots.join('、')}。`
      + '这些不能由你替用户决定 —— 即使 Skill 写着 optional、也写了留空怎么处理，也得先问一句。'
      + '用 ask_user_question 一次把这几项都问上：每个槽位作为一个 question（各自的选项里带上「留空，你定」这类），'
      + 'allowFreeText 打开让用户能自己写；他在输入框上方填完点「回复」一次性提交。'
      + '不要为每个槽位各弹一张卡，也不要再用正文问一遍。'
      + '用户说「不填」「你定」之后，才按 Skill 里 blank 的规则处理；'
      + '问过之后再调用工具，并传 userConfirmedSlots: true。没问过就别调。'
      + '补槽位的方式是替换：Skill 原文就在对话历史里，它的画面指令由它自己说了算，'
      + `把其中 ${userSlots.join('、')} 这几处换成用户给的值就行，不要另写一套和原 Skill 打架的描述。`,
    )
  } else {
    lines.push(
      '先判断用户这句话和所选 Skill 里有没有只有用户才知道的信息（要印在画面上的文字、品牌名、具体文案、用途或比例）。有就用 ask_user_question 一次问清、等回答（相关的几项放进同一次调用，别连着弹好几张卡）；没有就直接生成，不要为了稳妥反复确认。',
    )
  }
  if (hasReferenceImages) {
    lines.push(
      '用户上传的照片会作为参考图一并发给生图模型，所以你要做的是图生图，而不是凭空重画。'
      + '「保持照片的主体、视角、取景和画面里的东西都在原位」这段保底说明由工具自动加上，'
      + '你不用再写；prompt 只写「在照片基础上要变成什么样」（画风、笔触、配色、要加的文字与版式）。'
      + '不要用文字重新描述照片里已经有什么 —— 实测这样做会让生图模型照着你写的字重排构图，'
      + '伞的疏密、屋檐位置全变，看着就是文生图。'
      + 'Skill 里的标题位置、留白比例这类版式要求照做，但它们管的是排版，不是重新取景。'
      + '只有当用户明确要换构图、换角度、换裁切（「换个角度」「重新构图」「不要这张的构图」）时，才传 recompose: true。',
    )
  }
  lines.push(
    '一次回复只生成一张。每调一次都花用户的钱，所以除非用户在这一句里明确说要几个方案，否则只调一次；不要为了「给个对比」自己再画一张。结果确实不对时，先说清哪里不对、问一句要不要重画。',
    '生成后图片会作为单独一条消息出现在对话里，你看得到结果，可以评价它、也可以直接向用户提调整建议。',
  )
  return lines.join('\n')
}

interface GenerateImageInput {
  conversationId: string
  /** 本地服务地址（含 /v1 后缀），与编辑器 AI 用的是同一个。 */
  endpointBaseURL: string
  imageModel?: string
  /** 输入框里当前选中的尺寸，作为 aspect 缺省时的兜底。 */
  imageSize?: string
  /** 已持久化的参考图（回环引用），图生图时带上。 */
  images?: string[]
  /** 本轮提示词里识别出的「留给用户本人填」的槽位名（见 detectUserSlots）。 */
  userSlots?: string[]
}

function resolveSize(aspect: unknown, fallback: string | undefined): string {
  if (typeof aspect === 'string' && aspect in IMAGE_SIZE_BY_ASPECT) {
    return IMAGE_SIZE_BY_ASPECT[aspect as ImageAspect]
  }
  return fallback && fallback.trim() ? fallback : IMAGE_SIZE_BY_ASPECT.square
}

/** 读 SSE：`event: xxx\ndata: {...}` 成对出现，空行分隔。 */
async function readImageStream(
  response: Response,
  onStatus: (status: string) => void,
): Promise<{ messageId?: string; error?: string }> {
  const reader = response.body?.getReader()
  if (!reader) return { error: '生图接口没有返回内容' }
  const decoder = new TextDecoder()
  let buffer = ''
  let eventName = ''
  let dataLines: string[] = []
  let messageId: string | undefined
  let errorText: string | undefined

  const flush = () => {
    if (dataLines.length > 0) {
      const raw = dataLines.join('\n')
      try {
        const payload = JSON.parse(raw) as { messageId?: string; content?: string }
        if (eventName === 'status' && typeof payload === 'string') onStatus(payload)
        else if (eventName === 'status' && typeof payload === 'object' && payload) onStatus(String(payload))
        else if (eventName === 'done') messageId = payload.messageId
        else if (eventName === 'error') errorText = raw
      } catch {
        if (eventName === 'status') onStatus(raw)
        else if (eventName === 'error') errorText = raw
      }
    }
    eventName = ''
    dataLines = []
  }

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '')
      buffer = buffer.slice(index + 1)
      if (line === '') flush()
      else if (line.startsWith('event:')) eventName = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
      index = buffer.indexOf('\n')
    }
  }
  flush()
  return { messageId, error: errorText }
}

export async function executeGenerateImage(
  value: unknown,
  _context: unknown,
  input: GenerateImageInput,
  state: { succeeded: boolean },
): Promise<unknown> {
  const args = (value && typeof value === 'object' ? value : {}) as { prompt?: unknown; aspect?: unknown; userConfirmedSlots?: unknown; recompose?: unknown }
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
  if (!prompt) return { error: 'prompt 不能为空：请先写出完整的画面描述再调用。' }

  // 提示词里带着「要用户本人填」的槽位时，没问过就不许画。实测模型会自己读 skill 的
  // 「optional / 留空怎么处理」，然后把留空当成合法路径，一声不吭替用户定了地点和日期。
  // 这条不能只靠措辞：让它必须显式承认问过（userConfirmedSlots: true），否则打回去。
  const userSlots = input.userSlots ?? []
  if (userSlots.length > 0 && args.userConfirmedSlots !== true) {
    return {
      error: `这份 Skill 里有要用户本人填的槽位：${userSlots.join('、')}，你还没问过用户。`
        + '用 ask_user_question 一次把这几项都问上（每个槽位一个 question，各自给几个选项、打开自由输入），停下来等用户点「回复」；'
        + '用户说「不填」「你定」之后再按 Skill 里 blank 的规则处理，重新调用时传 userConfirmedSlots: true。'
        + '不要自己替用户编这些值。',
    }
  }

  // 每轮只放行一次成功的生成。光靠提示词拦不住 —— 实测模型会自己「再画一张给你对比」，
  // 一次回复扣两份钱。失败不计数，因为失败没出图，重试是应该的。
  if (state.succeeded) {
    return {
      error: '本轮已经生成过一张图片。每调一次都花用户的钱，不要自己再画第二张；'
        + '如果需要重做或换个方案，先告诉用户哪里不对、问一句要不要重来。',
    }
  }

  // 刻意不看 context.signal：对话流中断不应连带取消已经发出去的生图请求。
  // 有参考图时把「就地改造」这段用代码加上（见 buildReferencePrefix）。模型只有明确
  // 判定用户要换构图时才传 recompose:true 把它撤掉。
  const referenceImages = input.images ?? []
  const finalPrompt = referenceImages.length > 0 && args.recompose !== true
    ? `${buildReferencePrefix(referenceImages.length)}\n\n${prompt}`
    : prompt
  const base = input.endpointBaseURL.replace(/\/v1\/?$/, '')
  try {
    const response = await fetch(`${base}/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: input.conversationId,
        action: 'custom',
        prompt: finalPrompt,
        userPrompt: prompt,
        generateImage: true,
        skipUserMessage: true,
        ...(input.imageModel ? { imageModel: input.imageModel } : {}),
        imageSize: resolveSize(args.aspect, input.imageSize),
        ...(input.images?.length ? { images: input.images } : {}),
      }),
    })
    if (!response.ok) {
      return { error: `生图接口返回 ${response.status}` }
    }
    const { messageId, error } = await readImageStream(response, () => {})
    if (error) return { error }
    state.succeeded = true
    return {
      status: 'succeeded',
      ...(messageId ? { messageId } : {}),
      note: '图片已生成并作为一条消息添加到对话中。',
    }
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : '生图失败' }
  }
}

/**
 * 给内建模型装「生成图片」工具。
 *
 * 只在生图模式下装：聊天模式下模型不该突然开始画图，那是另一个模式对用户的承诺。
 */
export function buildImageGenerationTools(input: GenerateImageInput): Record<string, EditorAiRuntimeTool> {
  // 本轮内的计数：一次回复最多只成功生成一张（见 executeGenerateImage 里的拦截）。
  const state = { succeeded: false }
  return {
    [GENERATE_IMAGE_TOOL]: {
      description: GENERATE_IMAGE_DESCRIPTION,
      inputSchema: GENERATE_IMAGE_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: (value, context) => executeGenerateImage(value, context, input, state),
    },
  }
}
