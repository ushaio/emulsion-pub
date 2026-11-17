import { getDesignServerUrl } from '@/lib/design-canvas/remote'
import { OFFICIAL_CLIENT_HEADERS } from './client-source'

export type OfficialAiReferencePhoto = { id: string; title: string; imageUrl: string; thumbnailUrl: string }

/**
 * 官网 `PhotoSkill.generationMode`：这个 skill 是拿提示词直接生图（文生图），
 * 还是必须先给一张参考图（图生图），或两者皆可。
 */
export type OfficialAiGenerationMode = 'PROMPT' | 'IMAGE_TO_IMAGE' | 'BOTH'

const GENERATION_MODES: readonly OfficialAiGenerationMode[] = ['PROMPT', 'IMAGE_TO_IMAGE', 'BOTH']

/**
 * 官网 `/api/ai/catalog` 返回的 skill。
 *
 * 关于 `generationMode`：官网 Prisma 列 `PhotoSkill.generationMode` 默认 `PROMPT`，
 * 客户端 `/catalog` 走的 `serializeSkill` 会原样带出来（`IMAGE_TO_IMAGE` 即该模板
 * 必须配参考图）。但更早的自部署官网没有这一列，所以这里声明成可选，并由
 * `normalizeSkill` 把不认识的取值归一化成 `undefined`，消费方不必自己防脏数据。
 *
 * 关于 `referencePhotos`：官网自 134ab06「重构 AI 生图 Skills 维护交互」起已移除
 * Skill ↔ 参考照片的维护（理由：输入图由用户提供，参考照片与效果图功能重复），
 * 接口只回顶层参考照片池，skill 对象里整体没有这个字段；而更早的自部署官网仍会内嵌返回。
 * 因此这里保留该字段，但一律由 `normalizeSkill` 归一化，保证消费方看到的是数组，
 * 读取 `.length` / `.map` / `[0]` 不会再抛 TypeError。
 */
export type OfficialAiSkill = { id: string; slug: string; name: string; description: string; instructions: string; coverImage: string; linkUrl?: string | null; platform?: { id: string; name: string; website?: string; iconUrl?: string } | null; author?: { id: string; username: string } | null; authorName?: string | null; referencePhotos: OfficialAiReferencePhoto[]; generationMode?: OfficialAiGenerationMode }

/** 线上原始形态：`referencePhotos` 可能整体缺失，`generationMode` 可能是任意值。 */
type RawOfficialAiSkill = Omit<OfficialAiSkill, 'referencePhotos' | 'generationMode'> & { referencePhotos?: OfficialAiReferencePhoto[] | null; generationMode?: unknown }

/** 只认官网定义的三种取值；字段缺失或将来新增的取值一律当「未知」。 */
function normalizeGenerationMode(value: unknown): OfficialAiGenerationMode | undefined {
  return typeof value === 'string' && (GENERATION_MODES as readonly string[]).includes(value)
    ? value as OfficialAiGenerationMode
    : undefined
}

/**
 * 官网生成方式 → 生图页两个档位的名字：`image` = 图生图，`text` = 文生图。
 *
 * 生图页的「生成方式」是它自己的概念（还有第三档 `repaint`，只在自部署通道可用、
 * 不属于模板能声明的范围），所以这里只固定「模板声明 → 生图页档位」这一层映射，
 * 让生图页的落档与「AI 创作灵感」跳转时带的 URL 提示共用同一个来源，不各写一份。
 *
 * `PROMPT` / `BOTH` / 未知（含老自部署官网没有这一列）都落文生图：`BOTH` 只说明
 * 「也可以图生图」，而文生图不强制先传参考图，是两者里更轻的那一档。
 */
export function generationModeTab(mode: OfficialAiGenerationMode | undefined): 'text' | 'image' {
  return mode === 'IMAGE_TO_IMAGE' ? 'image' : 'text'
}

/** 归一化线上 skill：`referencePhotos` 缺失时补空数组，`generationMode` 收窄成已知取值。 */
function normalizeSkill(skill: RawOfficialAiSkill): OfficialAiSkill {
  return {
    ...skill,
    referencePhotos: Array.isArray(skill.referencePhotos) ? skill.referencePhotos : [],
    generationMode: normalizeGenerationMode(skill.generationMode),
  }
}

export async function fetchOfficialAiCatalog(): Promise<{ skills: OfficialAiSkill[] }> {
  const response = await fetch(`${getDesignServerUrl()}/api/ai/catalog`, { headers: OFFICIAL_CLIENT_HEADERS })
  if (!response.ok) throw new Error(`官方 AI 目录加载失败（${response.status}）`)
  const body = await response.json() as { success?: boolean; data?: { skills?: RawOfficialAiSkill[] } }
  const skills = Array.isArray(body.data?.skills) ? body.data.skills : []
  return { skills: skills.map(normalizeSkill) }
}
