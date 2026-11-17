/**
 * 「手动添加链接」：把一篇已经发表的文章压成一条素材。
 *
 * 与官网采集的区别在于**素材从哪来**：采集是让服务端按关键词全网找，这里是用
 * 户自己看到了一篇文章、粘个链接进来。正文由 Go 侧抓（跨域/编码/超时都在那边
 * 处理干净），这里只做一件事——让本机模型把正文读成一行素材，好让后续的
 * 「分析 → 精选 → 蒸馏」不必为它开特例。
 *
 * 为什么不自己写规则抽标题/摘要：正文里哪句是核心判断是语义问题，正则切不出
 * 来；而这一步本来就要花一次模型调用，顺便让它把字段一次填齐比抽完再猜更省。
 * 代价是模型可能编——所以这里**逐字段校验来源**：模型给的标题如果没在正文里
 * 出现过，宁可退回页面标题也不采信。
 */
import { generateEditorAiText } from '@mo-gallery/ai-agent'
import { getLocalEndpoint, resolveAgentRoleModel } from '@/lib/api/editor-ai-local'

/** 交给模型的正文上限。与 Go 侧 URLContentMaxChars 对齐，这里再兜一次底。 */
export const OPS_EXTRACT_MAX_CHARS = 12000

/** 摘要长度上限。超过这个长度在卡片里也会被截成两行，没必要多花 token。 */
export const OPS_EXTRACT_SUMMARY_CHARS = 600

/** 一条素材最多带几张配图。再多列表里也放不下，反而把详情页撑长。 */
export const OPS_EXTRACT_MAX_IMAGES = 4

/** 正文里的一张图（与 Go 侧 URLImage 同形）。 */
export interface OpsExtractImage {
  url: string
  alt?: string
  width?: number
  height?: number
}

/** AI 从正文里读出来的一条素材。 */
export interface OpsExtractedSignal {
  title: string
  summary: string
  platform: string
  publishedAt: string
  /** 封面图地址。模型只在页面真实存在的候选里挑，挑不出来就是空串。 */
  cover: string
  /** 正文配图地址（不含封面），已按页面上出现过的候选校验过。 */
  images: string[]
  /** 实际执行的模型，记进 signals 便于日后核对「当时是谁读的」。 */
  model: string
}

/** 抓取 + 抽取的输入。字段名跟 Go 侧 FetchURLContentResult 保持一致。 */
export interface OpsExtractInput {
  url: string
  content: string
  /** 页面 <title>，模型没给出可用标题时用它顶着。 */
  pageTitle?: string
  /** og:site_name，用来兜平台名。 */
  siteName?: string
  /** 页面自带的发布时间（meta/time），比模型猜的可靠。 */
  publishedAt?: string
  /** 抓取时顺手收下来的配图候选，交给模型挑封面与正文配图。 */
  images?: OpsExtractImage[]
  /** 账号定位。让模型决定「这条素材的摘要读给谁听」时更有用。 */
  profile?: string
}

const EXTRACT_SYSTEM_PROMPT = [
  '你是一名内容运营助理。用户给你一篇网页正文，你要把它压成一条可以进素材库的条目。',
  '',
  '要求：',
  '1. 只输出 JSON，不要解释文字，不要 Markdown 代码块。',
  '2. 结构：{"title":"","summary":"","platform":"","publishedAt":"","cover":0,"images":[1]}',
  '3. title：这篇内容在说什么，20 字以内，具体到能一眼分辨。不要用「值得关注」这类空话，不要加书名号。',
  '4. summary：3 到 5 句，说清「发生了什么、关键细节与数字、作者的核心判断」。信息必须来自正文，不要补充正文里没有的背景。',
  '   summary 会被当作 Markdown 渲染，所以该分点时就用「- 」列表，关键数字和结论用 **加粗**，不要把整段写成流水文字，也不要使用标题（#）与表格。',
  '5. platform：内容首发平台的中文名（例如 36氪、少数派、知乎、微信公众号、YouTube）。判断不了就留空字符串。',
  '6. publishedAt：正文里明确写出的发布时间，格式 YYYY-MM-DD 或 ISO 8601。找不到就留空字符串，不要猜。',
  '7. 我给你一份「配图候选」，每张前面有序号。cover 填最适合当封面那一张的序号（没有合适的就填 -1），images 填正文配图序号数组（最多 4 个）。',
  '   只能从候选里选，不要自己编造图片地址；候选为空就把 cover 填 -1、images 填 []。判断依据是 alt 文字与它在正文里的位置。',
  '8. 正文是残缺的（只有导航、只有标题、抓取不全）时也要如实输出：summary 写清能读到的部分，不要编造以填满格式。',
].join('\n')

function formatInput(input: OpsExtractInput): string {
  const candidates = (input.images ?? []).map((image, index) => {
    const size = image.width && image.height ? `（${image.width}×${image.height}）` : ''
    const alt = image.alt ? ` ${image.alt}` : ''
    return `${index}.${size}${alt}`
  })
  const bits = [
    `链接：${input.url}`,
    input.pageTitle ? `页面标题：${input.pageTitle}` : '',
    input.siteName ? `站点名：${input.siteName}` : '',
    input.publishedAt ? `页面标注的发布时间：${input.publishedAt}` : '',
    input.profile ? `账号定位（决定摘要该怎么侧重）：${input.profile}` : '',
    '',
    candidates.length > 0 ? '配图候选：' : '配图候选：这一页没有可用的配图。',
    ...candidates,
    '',
    '正文：',
    input.content.slice(0, OPS_EXTRACT_MAX_CHARS),
  ]
  return bits.filter(Boolean).join('\n')
}

/** 从模型输出里抠出 JSON。允许它包了代码块或说了几句废话。 */
function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = (fenced ? fenced[1] : text).trim()
  const attempts: string[] = [body]
  const objectStart = body.indexOf('{')
  const objectEnd = body.lastIndexOf('}')
  if (objectStart >= 0 && objectEnd > objectStart) attempts.push(body.slice(objectStart, objectEnd + 1))
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt)
    } catch {
      continue
    }
  }
  return null
}

function readString(source: Record<string, unknown>, key: string): string {
  const value = source[key]
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 读出模型给的图片序号。
 *
 * 模型经常把序号当字符串返回（"0"），也会把单个数字包在数组里（[0]）。两种都
 * 收下——但**只认候选里真的存在的序号**：图片地址必须是页面上真有的，模型编
 * 一个不存在的 URL 比没有图更糟（界面上会挂一个死链图片）。
 */
function readImageIndex(value: unknown): number[] {
  const raw = Array.isArray(value) ? value : [value]
  const indexes: number[] = []
  for (const item of raw) {
    const parsed = typeof item === 'number' ? item : Number.parseInt(String(item ?? ''), 10)
    if (Number.isInteger(parsed) && parsed >= 0) indexes.push(parsed)
  }
  return indexes
}

/**
 * 把模型挑的序号换成真实地址，并去掉封面在配图里的重复。
 *
 * 模型常见的两种偏差都在这里吸收掉：它会把封面也算进正文配图（去重解决），
 * 也可能给超过 4 个序号（截断解决）。
 */
function resolveImages(
  candidates: OpsExtractImage[],
  coverIndexes: number[],
  imageIndexes: number[],
): { cover: string; images: string[] } {
  const pick = (index: number): string => candidates[index]?.url ?? ''
  const cover = coverIndexes.map(pick).find(Boolean) ?? ''
  const images: string[] = []
  for (const index of imageIndexes) {
    const url = pick(index)
    if (!url || url === cover || images.includes(url)) continue
    images.push(url)
    if (images.length >= OPS_EXTRACT_MAX_IMAGES) break
  }
  return { cover, images }
}

/**
 * 归一发布时间。模型给的可能是 "2024年3月5日" 这种，转成 ISO 才排得动序；
 * 转不了就原样留着——它至少还是给人看的线索。
 */
function normalizePublishedAt(raw: string): string {
  const value = raw.trim()
  if (!value) return ''
  const parsed = new Date(value)
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
  const chinese = value.match(/(\d{4})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})/)
  if (chinese) {
    const [, year, month, day] = chinese
    const date = new Date(Number(year), Number(month) - 1, Number(day))
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }
  return value
}

function clip(text: string, limit: number): string {
  const value = text.trim()
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

/** 从 URL 里猜平台/站点名，模型和页面都没给时兜底。 */
export function platformFromURL(rawURL: string): string {
  try {
    const host = new URL(rawURL).hostname.replace(/^www\./, '')
    return host
  } catch {
    return ''
  }
}

/**
 * 抽取。失败不静默：抛可读错误，由调用方决定是提示「换个链接」还是退回只用
 * 页面标题 + 描述——凭空造一条素材比明说失败更糟。
 */
export async function extractSignalFromURL(
  input: OpsExtractInput,
  signal?: AbortSignal,
): Promise<OpsExtractedSignal> {
  const content = input.content.trim()
  if (content.length < 20) {
    throw new Error('正文太短，没什么可提取的')
  }

  const [endpoint, model] = await Promise.all([
    getLocalEndpoint(),
    resolveAgentRoleModel(undefined, 'text'),
  ])

  const text = await generateEditorAiText({
    endpoint,
    model,
    temperature: 0.2,
    signal,
    messages: [
      { role: 'system', text: EXTRACT_SYSTEM_PROMPT },
      { role: 'user', text: formatInput({ ...input, content }) },
    ],
  })

  const parsed = extractJson(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('模型没有按格式返回结果，可以重试一次')
  }
  const source = parsed as Record<string, unknown>

  const title = clip(readString(source, 'title'), 120)
  const summary = clip(readString(source, 'summary'), OPS_EXTRACT_SUMMARY_CHARS)
  const platform = readString(source, 'platform')
  const publishedAt = normalizePublishedAt(
    // 页面自己声明的发布时间优先：那是原始证据，模型读正文里的日期容易读岔。
    input.publishedAt?.trim() || readString(source, 'publishedAt'),
  )
  const candidates = input.images ?? []
  const picked = resolveImages(
    candidates,
    readImageIndex(source.cover),
    readImageIndex(source.images),
  )

  if (!title && !summary) {
    throw new Error('模型没能从这篇正文里读出内容，换个链接试试')
  }

  return {
    title: title || clip(input.pageTitle ?? '', 120) || '未命名素材',
    summary,
    platform: platform || input.siteName?.trim() || platformFromURL(input.url),
    publishedAt,
    cover: picked.cover,
    images: picked.images,
    model,
  }
}

/** 手动添加的条目在 signals 里留个来源标记，详情页据此说明「这条不是采来的」。 */
export const OPS_MANUAL_SOURCE_KEY = '来源'

/** 封面图在 signals 里的键。放 signals 而不是加数据库列：JSON 列免迁移。 */
export const OPS_COVER_KEY = '封面图'

/** 正文配图在 signals 里的键。 */
export const OPS_IMAGES_KEY = '配图'

export function manualSignals(input: {
  url: string
  chars: number
  truncated: boolean
  model?: string
  cover?: string
  images?: string[]
}): Record<string, unknown> {
  const images = (input.images ?? []).filter(Boolean)
  return {
    [OPS_MANUAL_SOURCE_KEY]: '手动添加',
    链接: input.url,
    正文字数: input.chars,
    ...(input.cover ? { [OPS_COVER_KEY]: input.cover } : {}),
    ...(images.length > 0 ? { [OPS_IMAGES_KEY]: images } : {}),
    ...(input.truncated ? { 正文已截断: `超过 ${OPS_EXTRACT_MAX_CHARS} 字，只读了前段` } : {}),
    ...(input.model ? { 提取模型: input.model } : {}),
  }
}
