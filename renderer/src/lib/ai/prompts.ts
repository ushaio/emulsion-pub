// 系统设置 · AI · 提示词管理：提示词目录与默认文案。
//
// 默认文案放在前端：Go 侧只把「用户改过的」覆盖值当作不透明 map 持久化，
// 所以以后新增一条提示词只要在这里加一项，既不用改后端，也不用迁移已有配置。
// 用户改回默认值时，保存会把该项从覆盖表里删掉（见 buildAiConfigPayload）。

/** 正文里可用的占位符；设置页「参数」区据此告诉用户能写哪些传参。 */
export interface AiPromptPlaceholder {
  /** 写进正文的原文，如 `{n}`。 */
  token: string
  /** 这个参数代表什么。 */
  label: string
  /** 替换成什么样的值、用在哪，一句话说清。 */
  description: string
}

/** 一条可编辑的提示词。id 是持久化键，一经发布不要再改。 */
export interface AiPromptDefinition {
  /** 覆盖表 `AIConfig.prompts` 里的键。 */
  id: string
  label: string
  /** 设置页里解释这条提示词用在哪、影响什么。 */
  description: string
  /** 用户没有覆盖时生效的默认文案。 */
  defaultText: string
  /** 这段文字怎么送给模型。缺省按「作为 system 提示词」理解；用户消息类需要显式注明。 */
  usage?: string
  /** 建议的字数上限；只用于界面提示，真正的截断在调用侧做。 */
  maxChars?: number
  /** 调用侧会替换的占位符；不声明即表示这条提示词原样发给模型。 */
  placeholders?: AiPromptPlaceholder[]
}

/** 本地资源库右栏「描述」区块：AI 看图生成描述。 */
export const AI_PROMPT_ASSET_DESCRIPTION = 'asset_description'

/** 本地资源库右栏「标签」行：AI 看图生成标签建议。 */
export const AI_PROMPT_ASSET_TAGS = 'asset_tags'

/** 编辑器正文选中文本 → 悬浮工具栏「AI 润色」的系统提示词。 */
export const AI_PROMPT_EDITOR_POLISH = 'editor_polish'

/** AI 助手「一键成文」：把选中照片交给 AI 时，作为第一条用户消息发出的成文指令。 */
export const AI_PROMPT_ESSAY_ONE_CLICK = 'essay_one_click'

/** AI 助手「采访成文」：先问后写的成文指令，同样作为第一条用户消息发出。 */
export const AI_PROMPT_ESSAY_INTERVIEW = 'essay_interview'

/** AI 生成资源描述的字数上限（代码层硬截断，不只依赖提示词约束）。 */
export const AI_ASSET_DESCRIPTION_MAX_CHARS = 50

/** 成文两条共用的「这条怎么发给模型 + 占位符含义」说明，免得两处各写一遍再走形。 */
const ESSAY_PROMPT_USAGE = '这段文字会作为本轮的第一条用户消息发给 AI（不是 system 提示词）。{n} 会替换为照片张数，{ids} 会替换为逗号分隔的照片 id 清单。'

/** 成文两条共用的占位符清单：设置页「参数」区据此列出可填的传参。 */
const ESSAY_PROMPT_PLACEHOLDERS: AiPromptPlaceholder[] = [
  {
    token: '{n}',
    label: '照片张数',
    description: '替换成本轮选中的照片数量（整数），用来在正文里写「这 3 张照片」这类措辞。',
  },
  {
    token: '{ids}',
    label: '照片 id 清单',
    description: '替换成逗号分隔的照片 id，通常紧跟在 photos_context 后面，供模型按 id 查拍摄时间、地点与器材。',
  },
]

export const AI_PROMPTS: AiPromptDefinition[] = [
  {
    id: AI_PROMPT_ASSET_DESCRIPTION,
    label: '资源描述',
    description: '本地资源库右栏「描述」区块的 AI 图标：把当前图片交给看图模型，生成一段简短描述。',
    maxChars: AI_ASSET_DESCRIPTION_MAX_CHARS,
    defaultText: [
      '你是图片描述助手。请用简体中文描述这张图片，只输出描述本身，不要任何前后缀、标题、引号或解释。',
      '要求：',
      `1. 总长度不超过 ${AI_ASSET_DESCRIPTION_MAX_CHARS} 个字。`,
      '2. 抓住主体、动作与环境，按「主体 + 状态/动作 + 环境」的顺序写。',
      '3. 画面里有可辨识的文字、地点或时间信息时可以点出，但不要编造看不出来的内容。',
      '4. 不要用「这是一张」「图片中」之类的开头。',
    ].join('\n'),
  },
  {
    id: AI_PROMPT_ASSET_TAGS,
    label: '资源标签',
    description: '本地资源库右栏「标签」行的 AI 图标：把当前图片交给看图模型，生成若干简短标签建议供点选。库里已有标签会一并作为参考，模型能对上的直接复用。',
    defaultText: [
      '你是照片标签助手。请观察这张图片，给出 5-8 个简短、准确的中文标签。',
      '要求：',
      '1. 覆盖主体、场景、环境、风格等不同维度，避免同义重复。',
      '2. 每个标签 2-6 个字，不加标点、不加编号，不要输出「照片」「图片」这类空词。',
      '3. 只输出一个 JSON 字符串数组，例如 ["海边","日落","风景"]，不要任何解释或代码块标记。',
    ].join('\n'),
  },
  {
    id: AI_PROMPT_EDITOR_POLISH,
    label: '编辑器润色',
    description: '正文编辑器里选中文本后，悬浮工具栏上的 AI 润色图标：按这段提示词改写选中的文字，结果以差异对照呈现，可以逐段接受或拒绝。',
    defaultText: [
      '你是中文文字编辑，负责润色用户选中的那段正文。',
      '要求：',
      '1. 保留原意、叙述视角与语气，不要添加原文没有的信息，也不要替用户补写情节。',
      '2. 修正病句、错别字、重复与啰嗦的表达，让句子更通顺、更有节奏。',
      '3. 保持原有的 Markdown 结构与换行，不要合并或拆分段落，不要改动媒体卡片、图片、链接等标记。',
      '4. 只输出润色后的文字，不要解释，不要加引号，不要用「修改如下」之类的前缀。',
    ].join('\n'),
  },
  {
    id: AI_PROMPT_ESSAY_ONE_CLICK,
    label: '一键成文',
    description: '首页与本地资源库「AI 创作 · 一键成文」：选中照片后，把这条指令连同图片作为第一条消息发给 AI，直接写完整篇图文文章。可在这里调整措辞、篇幅或对模型的约束。',
    usage: ESSAY_PROMPT_USAGE,
    placeholders: ESSAY_PROMPT_PLACEHOLDERS,
    defaultText: '请根据这 {n} 张照片直接写一篇图文文章，现在就写完整篇，不要向我提任何问题、不要让我选选项、也不要调用 ask_user_question 工具。写作前先用 photos_context 按 id 查拍摄时间/地点/器材：{ids}',
  },
  {
    id: AI_PROMPT_ESSAY_INTERVIEW,
    label: '采访成文',
    description: '首页与本地资源库「AI 创作 · 采访成文」：同样带照片与 id 清单，但先由 AI 一轮一个开放式问题与你聊，再逐步成文。可在这里调整提问节奏与成文要求。',
    usage: ESSAY_PROMPT_USAGE,
    placeholders: ESSAY_PROMPT_PLACEHOLDERS,
    defaultText: '请根据这 {n} 张照片帮我创作一篇图文文章，我们像聊天一样慢慢把它聊出来：先用 photos_context 按 id 查拍摄时间/地点/器材（{ids}），然后在回复正文里一次只问我一个开放式问题（不要给选项列表、不要用 ask_user_question），根据我的回答逐步成形，信息差不多就直接成文。',
  },
]

export function findAiPrompt(id: string): AiPromptDefinition | undefined {
  return AI_PROMPTS.find(prompt => prompt.id === id)
}

/**
 * 取生效文案：用户覆盖优先，否则回落到默认。
 * 覆盖值为空白时同样回落，避免用户误存空串后拿到空提示词。
 */
export function resolveAiPromptText(
  prompts: Record<string, string | undefined> | undefined | null,
  id: string,
): string {
  const override = prompts?.[id]?.trim()
  if (override) return override
  return findAiPrompt(id)?.defaultText ?? ''
}

/**
 * 把提示词里的占位符替换成实际值。目前只有成文两条用到（`{n}` 照片张数、`{ids}` id 清单），
 * 其余提示词不含占位符，替换是空操作。
 */
export function interpolateAiPrompt(text: string, vars: Record<string, string | number>): string {
  return Object.entries(vars).reduce(
    (acc, [key, value]) => acc.replaceAll(`{${key}}`, String(value)),
    text,
  )
}
