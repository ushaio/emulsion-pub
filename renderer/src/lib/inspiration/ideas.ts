/**
 * 「灵感提炼」：把订阅流里的条目交给本机模型，折成几条可以照着拍的想法。
 *
 * 三条硬约束（改版时定的，改之前先读一遍）：
 *  1. **输入为空时不许生成**。没有素材还产想法，产出的只能是编的——这正是这次
 *     改版要拆掉的东西。
 *  2. **每条想法必须带来源引用**，且引用用输入编号而不是模型复述的标题：模型
 *     复述标题会走形，编号能对上原条目，点得回去。
 *  3. **结果带输入指纹**。素材没变就复用上次结果，不重复花额度；指纹变了才提示
 *     重新提炼，而不是自动重算。
 */
import { generateEditorAiText } from '@mo-gallery/ai-agent'

import { getLocalEndpoint, resolveAgentRoleModel } from '@/lib/api/editor-ai-local'

/** 参与提炼的素材。只取提炼需要的字段，页面上的卡片结构可以更宽。 */
export interface IdeaFeedItem {
  id: string
  title: string
  summary?: string
  feedTitle?: string
  url: string
  publishedAt?: string
  bookmarked?: boolean
}

/** 一条想法的来源引用。id 指回条目，点开仍是原文。 */
export interface IdeaSourceRef {
  id: string
  title: string
  url: string
  source?: string
}

export interface InspirationIdea {
  title: string
  /** 一句话方向：拍什么、怎么拍。 */
  direction: string
  /** 可执行动作，2–3 条。 */
  actions: string[]
  sources: IdeaSourceRef[]
}

export interface InspirationIdeaSet {
  ideas: InspirationIdea[]
  /** 真正执行提炼的模型名，页面要显示它——不同模型给出的想法质量差很多。 */
  model: string
  /** 生成时的输入指纹，用于判断素材是否已经变过。 */
  fingerprint: string
  generatedAt: string
}

/** 一次提炼最多喂进去多少条素材。再多模型会开始略过末尾的条目。 */
export const IDEA_SEED_LIMIT = 40

/**
 * 挑素材：收藏优先，其余按发布时间倒序。
 *
 * 收藏优先是刻意的——收藏是用户自己标出来的"这条值得再看"，用它排在前面比按
 * 时间排更接近用户想问的问题。
 */
export function ideaSeedsFromItems(items: readonly IdeaFeedItem[], limit = IDEA_SEED_LIMIT): IdeaFeedItem[] {
  const usable = items.filter((item) => item.title.trim() !== '' && item.url.trim() !== '')
  const sorted = [...usable].sort((left, right) => {
    const leftSaved = left.bookmarked ? 1 : 0
    const rightSaved = right.bookmarked ? 1 : 0
    if (leftSaved !== rightSaved) return rightSaved - leftSaved
    return timeOf(right).localeCompare(timeOf(left))
  })
  return sorted.slice(0, limit)
}

function timeOf(item: IdeaFeedItem): string {
  return item.publishedAt ?? ''
}

/**
 * 输入指纹：素材 id 集合的稳定摘要。
 *
 * 只取 id 不取正文，是因为正文随源站修订而变，那会让指纹每次抓取都变、缓存永远
 * 失效；而"有没有新的素材进来"才是用户真正关心的问题。
 */
export function fingerprintSeeds(seeds: readonly IdeaFeedItem[]): string {
  const ids = seeds.map((seed) => seed.id).sort()
  let hash = 5381
  const joined = ids.join('|')
  for (let i = 0; i < joined.length; i += 1) {
    hash = ((hash << 5) + hash + joined.charCodeAt(i)) | 0
  }
  return `${ids.length}-${(hash >>> 0).toString(36)}`
}

const IDEAS_SYSTEM_PROMPT = [
  '你是摄影创作者的灵感编辑。给定一批订阅来的影像类文章，把它们折成几条可以直接开工的拍摄或编排想法。',
  '',
  '要求：',
  '1. 只输出 JSON，不要解释文字，不要 Markdown 代码块。',
  '2. 结构：{"ideas":[{"title":"","direction":"","actions":[""],"sources":[1,2]}]}',
  '3. 输出 3 到 5 条想法。合并同类项：几篇文章指向同一件事时写成一条，不要按文章条数产出想法数。',
  '4. direction 是一句话方向，40 字以内，写清「拍什么、怎么拍」。不要写「值得关注」「值得思考」这类空话。',
  '5. actions 是 2 到 3 条可执行动作，每条 20 字以内，具体到能立刻做（例如「带一支 35mm 出门，只拍逆光」）。',
  '6. sources 必须是给定素材的编号（整数数组），每条想法至少 1 个、最多 3 个。',
  '7. 素材里没有的信息不要补。凑不出想法就返回 {"ideas":[]}，不要编造。',
].join('\n')

function formatSeed(seed: IdeaFeedItem, index: number): string {
  const bits = [`[${index + 1}] ${seed.title}`]
  if (seed.feedTitle) bits.push(`来源：${seed.feedTitle}`)
  if (seed.publishedAt) bits.push(`发布：${seed.publishedAt.slice(0, 10)}`)
  if (seed.summary) bits.push(`要点：${seed.summary.slice(0, 200)}`)
  return bits.join('｜')
}

/** 从模型输出里抠出 JSON。允许它包了代码块或说了几句废话。 */
function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = (fenced ? fenced[1] : text).trim()
  const attempts: string[] = [body]
  const objectStart = body.indexOf('{')
  const objectEnd = body.lastIndexOf('}')
  if (objectStart >= 0 && objectEnd > objectStart) attempts.push(body.slice(objectStart, objectEnd + 1))
  const arrayStart = body.indexOf('[')
  const arrayEnd = body.lastIndexOf(']')
  if (arrayStart >= 0 && arrayEnd > arrayStart) attempts.push(body.slice(arrayStart, arrayEnd + 1))
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt)
    } catch {
      continue
    }
  }
  return null
}

function readActions(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter((entry) => entry !== '')
    .slice(0, 3)
}

/**
 * 校验并装配模型输出。
 *
 * sources 里的编号可能越界（模型偶尔会数错），越界的一律丢掉；丢完之后一条来源
 * 都不剩的想法也一并丢掉——没有出处的想法无法与编造区分，不该显示。
 */
export function parseIdeas(raw: string, seeds: readonly IdeaFeedItem[]): InspirationIdea[] {
  const parsed = extractJson(raw)
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { ideas?: unknown }).ideas)
      ? ((parsed as { ideas: unknown[] }).ideas as unknown[])
      : []

  const ideas: InspirationIdea[] = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    const title = typeof record.title === 'string' ? record.title.trim() : ''
    const direction = typeof record.direction === 'string' ? record.direction.trim() : ''
    if (!title || !direction) continue

    const indices = Array.isArray(record.sources) ? record.sources : []
    const sources: IdeaSourceRef[] = []
    for (const value of indices) {
      const index = typeof value === 'number' ? value : Number.parseInt(String(value), 10)
      if (!Number.isInteger(index)) continue
      const seed = seeds[index - 1]
      if (!seed) continue
      if (sources.some((source) => source.id === seed.id)) continue
      sources.push({ id: seed.id, title: seed.title, url: seed.url, source: seed.feedTitle })
      if (sources.length >= 3) break
    }
    if (sources.length === 0) continue

    ideas.push({ title, direction, actions: readActions(record.actions), sources })
  }
  return ideas.slice(0, 5)
}

/**
 * 提炼。没配模型或没素材时抛可读错误，由界面提示，而不是悄悄退成一份空结果。
 */
export async function generateIdeas(
  seeds: readonly IdeaFeedItem[],
  signal?: AbortSignal,
): Promise<Omit<InspirationIdeaSet, 'fingerprint'>> {
  if (seeds.length === 0) {
    throw new Error('没有可用素材：先订阅几个源并拉到条目，再回来提炼')
  }
  const [endpoint, model] = await Promise.all([getLocalEndpoint(), resolveAgentRoleModel(undefined, 'text')])
  const text = await generateEditorAiText({
    endpoint,
    model,
    temperature: 0.6,
    signal,
    messages: [
      { role: 'system', text: IDEAS_SYSTEM_PROMPT },
      {
        role: 'user',
        text: ['以下是可以参考的文章素材：', '', seeds.map(formatSeed).join('\n')].join('\n'),
      },
    ],
  })
  const ideas = parseIdeas(text, seeds)
  if (ideas.length === 0) {
    throw new Error('模型没有返回可用的想法：素材之间可能缺少共同线索，换个时间或补充订阅再试')
  }
  return { ideas, model, generatedAt: new Date().toISOString() }
}

const IDEAS_STORAGE_KEY = 'mo-gallery:inspiration:ideas.v1'

/**
 * 读缓存结果。形状不对（旧版本、手改过）一律当没有，不让脏数据进渲染。
 */
export function loadCachedIdeas(): InspirationIdeaSet | null {
  try {
    const raw = localStorage.getItem(IDEAS_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<InspirationIdeaSet>
    if (!Array.isArray(parsed.ideas) || typeof parsed.fingerprint !== 'string') return null
    return {
      ideas: parsed.ideas as InspirationIdea[],
      model: typeof parsed.model === 'string' ? parsed.model : '',
      fingerprint: parsed.fingerprint,
      generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : '',
    }
  } catch {
    return null
  }
}

export function saveCachedIdeas(value: InspirationIdeaSet): void {
  try {
    localStorage.setItem(IDEAS_STORAGE_KEY, JSON.stringify(value))
  } catch {
    /* 存储满了也不该阻断这一次提炼：结果还在内存里，用户照样能看。 */
  }
}
