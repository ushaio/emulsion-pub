/**
 * AI 场景（scene）——「用户此刻站在哪一页」的唯一口径。
 *
 * 两条入口的分工不同，这个文件就是把它写死下来的那一处：
 *
 * - **主 AI 对话**不分功能领域：文章、影集、资源库、运营雷达都在同一张能力面上，
 *   用户在哪一页问都一样，所以那里**不声明场景**（`scene` 缺省为空，行为与以前一致）。
 * - **悬浮球**长在页面上，用户说的「这个 / 这批 / 这里」几乎总是指眼前那一屏。所以
 *   它发送时声明自己站在哪个场景：场景的说明书无条件注入并排在前面，其他场景仍然
 *   可用，只是退成备选。
 *
 * 本文件只回答三件事：
 * 1. 路由 → 场景（`resolveAiScene`）。球的出现与否也由它决定，不再手工维护一张路径表
 *    （旧表 `ASSISTANT_PATHS` 就是漏掉资源库与影集的原因）。
 * 2. 场景 → 优先工具（`primaryTools`）。只影响提示里的先后顺序，**不控制装不装**：
 *    「其他场景为辅」意味着工具照旧全套，球只是先按眼前这一屏行事。
 * 3. 场景 → 提示段落（`buildSceneHint`）。随最后一条用户消息注入，理由与
 *    `builtin-skills.ts` 相同 —— 改 system 前缀会让 prefix cache 永远命中不了。
 *
 * 场景与内建场景 Skill（`BUILTIN_AGENT_SKILLS`）用 `skillId` 对齐，但**不在这里
 * import 那份列表**：`builtin-skills.ts` 要 import 本文件，反向 import 会绕成环。
 */
import { LIST_ARTICLES_TOOL, READ_ARTICLE_TOOL } from '@/lib/ai-assistant/tools/article'
import { LIBRARY_LIST_TOOL, LIBRARY_SEARCH_TOOL } from '@/lib/ai-assistant/tools/library'
import { LIBRARY_READ_VIEW_TOOL, LIBRARY_UPDATE_VIEW_TOOL } from '@/lib/ai-assistant/tools/library-view'
import { OPS_ADD_LINK_TOOL, OPS_READ_RADAR_TOOL } from '@/lib/ai-assistant/tools/ops'
import {
  SOCIAL_DELETE_ACCOUNT_TOOL,
  SOCIAL_LIST_ACCOUNTS_TOOL,
  SOCIAL_LIST_PLATFORMS_TOOL,
  SOCIAL_LOGIN_ACCOUNT_TOOL,
  SOCIAL_SAVE_ACCOUNT_TOOL,
} from '@/lib/ai-assistant/tools/social-accounts'
import { PAGE_APPLY_EDIT_TOOL, PAGE_READ_CONTEXT_TOOL } from '@/lib/ai-assistant/tools/page'
import {
  ZINE_OPERATIONS_GUIDE_TOOL,
  ZINE_READ_SPREAD_TOOL,
  ZINE_SUBMIT_OPERATIONS_TOOL,
} from '@/lib/ai-assistant/tools/zine'

export type AiSceneId = 'article' | 'ops' | 'zine' | 'library' | 'accounts'

/** 判定场景需要的东西：路径与查询串（资源库的「本地」是靠 `?source=local` 区分的）。 */
export type AiSceneLocation = {
  pathname: string
  search: string
}

export type AiSceneDefinition = {
  id: AiSceneId
  /** 对应的内建场景 Skill id（`BUILTIN_AGENT_SKILLS` 里的一条）。 */
  skillId: string
  /** 这一屏在做什么，一句话，进提示（英文：提示词一律英文，与其余 hint 同口径）。 */
  label: string
  /** 从「别的场景」看它时怎么称呼（进备选清单，避免把当前场景也列成备选）。 */
  fallbackLabel: string
  /** 这一屏里最该先动的工具：只用于提示排序，不决定装不装。 */
  primaryTools: readonly string[]
  match: (location: AiSceneLocation) => boolean
}

/**
 * 场景表。顺序即优先级：一个路径同时命中多条时取第一条。
 *
 * 资源库只认**本地**那一侧：云端 / 微信页面上的「这批照片」不在本地库里，把场景声明
 * 成本地库会让模型去查一个用户根本没在看的库。`ResourceLibrary` 会把来源规范化写回
 * URL（`?source=local|cloud|wechat`），所以查询串是可靠的判据。
 */
export const AI_SCENES: readonly AiSceneDefinition[] = [
  {
    id: 'article',
    skillId: 'article-assistant',
    label: 'the article editor (Photo Journal), with one article open in the live rich-text editor',
    fallbackLabel: 'articles',
    primaryTools: [PAGE_READ_CONTEXT_TOOL, PAGE_APPLY_EDIT_TOOL, READ_ARTICLE_TOOL, LIST_ARTICLES_TOOL],
    match: ({ pathname }) => pathname === '/photo-journal' || pathname.startsWith('/photo-journal/'),
  },
  {
    id: 'ops',
    skillId: 'ops-radar',
    label: 'the ops workbench, with one trend-radar batch of materials on screen',
    fallbackLabel: 'the ops radar',
    primaryTools: [OPS_READ_RADAR_TOOL, OPS_ADD_LINK_TOOL],
    match: ({ pathname }) => pathname === '/ops' || pathname.startsWith('/ops/'),
  },
  {
    id: 'accounts',
    skillId: 'social-accounts',
    label: 'the social platform accounts page (社媒平台 · 账号管理), with the user\'s social account list on screen',
    fallbackLabel: 'the social accounts',
    primaryTools: [
      SOCIAL_LIST_ACCOUNTS_TOOL,
      SOCIAL_LIST_PLATFORMS_TOOL,
      SOCIAL_LOGIN_ACCOUNT_TOOL,
      SOCIAL_SAVE_ACCOUNT_TOOL,
      SOCIAL_DELETE_ACCOUNT_TOOL,
    ],
    match: ({ pathname }) => pathname === '/accounts' || pathname.startsWith('/accounts/'),
  },
  {
    id: 'zine',
    skillId: 'zine-layout',
    label: 'the zine (photo-book) editor, with one spread on the canvas',
    fallbackLabel: 'the zine editor',
    primaryTools: [ZINE_READ_SPREAD_TOOL, ZINE_OPERATIONS_GUIDE_TOOL, ZINE_SUBMIT_OPERATIONS_TOOL],
    match: ({ pathname }) =>
      pathname.startsWith('/design/zine/editor/') || pathname.startsWith('/zine/editor/'),
  },
  {
    id: 'library',
    skillId: 'library-curation',
    label: 'the local resource library, with the current sidebar scope, filters, viewport assets, selection and preview',
    fallbackLabel: 'the resource library',
    primaryTools: [LIBRARY_READ_VIEW_TOOL, LIBRARY_UPDATE_VIEW_TOOL, LIBRARY_SEARCH_TOOL, LIBRARY_LIST_TOOL],
    match: ({ pathname, search }) =>
      pathname === '/library' && new URLSearchParams(search).get('source') === 'local',
  },
]

/** 按 id 取场景定义（调用方只传来一个 id 时用）。 */
export function getAiScene(id: AiSceneId): AiSceneDefinition | null {
  return AI_SCENES.find(scene => scene.id === id) ?? null
}

/** 当前路由落在哪个场景；不在任何场景里返回 null（此时悬浮球不出现）。 */
export function resolveAiScene(location: AiSceneLocation): AiSceneDefinition | null {
  return AI_SCENES.find(scene => scene.match(location)) ?? null
}

/**
 * 场景段落：告诉模型「你在哪一页、先动哪些工具、其他场景什么时候才用」。
 *
 * 最后一句是关键 —— 没有它，模型拿到全套工具时会在文章页上先跑去查资源库；
 * 有了它，「其他场景为辅」才有可执行的意思：**只读就顺手做，不宣告、不请示；
 * 要改别的场景里的东西才说一句改到哪儿了**（用户得知道改动落在哪一页）。
 */
export function buildSceneHint(scene: AiSceneDefinition, toolNames: readonly string[]): string {
  const available = scene.primaryTools.filter(name => toolNames.includes(name))
  const fallback = AI_SCENES
    .filter(other => other.id !== scene.id)
    .map(other => other.fallbackLabel)
    .join(', ')
  return [
    `## Current scene: ${scene.id}`,
    `The user is on ${scene.label}. When the request says "this", "these", "这里 / 这批 / 这个", it means what is on their screen right now: resolve it against this scene first instead of asking them to repeat or paste anything.`,
    available.length > 0
      ? `Start from these tools: ${available.join(', ')}.`
      : 'None of this scene\'s own tools are available this turn; say what you cannot reach instead of guessing at it.',
    `Other scenes stay available (${fallback}). When the user explicitly asks for one of them — read the library, look at a zine spread, check the radar — just do it with that scene's tools: no scene announcement, no asking whether to switch. Only say where you moved when the action changes something outside the page on screen, so the user knows where the change landed.`,
  ].join('\n')
}
