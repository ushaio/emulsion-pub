/**
 * 专家广场面板 —— 预置「专家」的挑选处，作为「灵感工坊」的一个页签渲染。
 *
 * 它早先是一整页（侧栏独立入口 `/agents` + 自己的 `PageHeader`）：页头、页签栏、
 * 整屏滚动容器都由宿主页给，这里只负责内容本身 ——「说明 → 筛选 → 卡片 → 添加 / 移除」，
 * 高度随内容走，不再自己撑满一屏。收进灵感页是因为「找灵感」和「找个角色帮我干活」
 * 本来就是同一件心事：在同一个入口里左右横跳，比多一条菜单更顺。
 *
 * 它只做一件事：把一批**写好的角色**摆出来，让用户在不懂 `system_prompt`、
 * 不懂后端类型的情况下也能在 AI 对话里得到一个像样的助手。所以：
 *
 * - 模板全部是前端常量（`AGENT_TEMPLATES`），不联网、不依赖官网接口，断网可用；
 * - 「添加到我的专家」写的是真实配置：`GetAiConfig` → 追加一条 `AiExpertProfile`
 *   → `UpdateAiConfig`。落地的对象是**专家**（谁来思考），不是 Agent（用什么执行）：
 *   同一段人设可以跑在 MO Agent 上，也可以交给本机 Claude Code，所以这里绝不往
 *   `agents` 里塞东西 —— 那会让「专家」在 Agent 清单里冒出一份同名副本。
 * - 已添加的关系记在 localStorage 的账本里（模板 id → expert id），每次进页都拿真实
 *   配置核对一遍：用户在设置页把专家删了，广场上的卡片就自动回到「可添加」。
 *
 * 人设（`system_prompt`）随专家走，运行时旋钮（步数 / 温度 / 模型）留给 Agent：
 * 模板里那些字段只有「用什么后端跑」的语义，不属于人设，也就不搬过来。
 */
import { useMemo, useRef, useState } from 'react'
import {
  Aperture,
  BookOpen,
  CalendarCheck,
  CircleCheck,
  FileSearch,
  LayoutGrid,
  List,
  NotebookPen,
  Palette,
  PenLine,
  Plus,
  Printer,
  Search,
  Sparkles,
  SquareTerminal,
  WandSparkles,
  X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardFooter,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { SegmentedTabs, type SegmentedTabOption } from '@/components/ui/SegmentedTabs'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { getErrorMessage } from '@/pages/settings/shared'
import { agentExtensions, type BuiltinSkillDescriptor } from '@/lib/agent/extensions'
import {
  buildAiConfigPayload,
  createEmptyExpert,
  normalizeAiConfig,
  type AiAgentBackend,
  type AiConfig,
  type AiExpertProfile,
  type AiExternalKind,
} from '@/pages/settings/ai/config'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import { broadcastDataRevision, bumpDataRevision } from '@/lib/cache/data-revision'
import { usePreferences } from '@/store/preferences'
import { useAiConfigStore } from '@/store/ai-config'
import { GetAiConfig, UpdateAiConfig } from '@/../bindings/mo-gallery-desktop/app'
import * as wailsConfig from '@/../bindings/mo-gallery-desktop/config/models'

// ── 模板数据 ─────────────────────────────────────────────────────────────────

export type PlazaCategory = 'photo' | 'writing' | 'code' | 'research'

export interface AgentTemplate {
  id: string
  nameZh: string
  nameEn: string
  taglineZh: string
  taglineEn: string
  descriptionZh: string
  descriptionEn: string
  category: PlazaCategory
  backend: AiAgentBackend
  icon: LucideIcon
  /** 这个角色真正擅长的事。字段叫「擅长」而不是「可用工具」——模板不改动 Agent 的权限面。 */
  strengthsZh: string[]
  strengthsEn: string[]
  systemPrompt: string
  maxSteps: number
  temperature: number
  /** 仅 external 后端使用：预设哪种本机 CLI */
  externalKind?: AiExternalKind
  /**
   * 这个角色配套的内置 Skill id（见 agent_extensions/builtin_skills/<id>/）。
   * 添加 Agent 时一并安装：模板只写身份，真正的工序细节交给 Skill，
   * 免得同一套审片流程在十个 prompt 里各抄一遍、改一处要改十处。
   */
  skillIds: string[]
  /** 使用前提（比如必须先在本机装好 CLI），没有就不显示 */
  noteZh?: string
  noteEn?: string
}

const KIND_LABEL: Record<PlazaCategory, { zh: string; en: string }> = {
  photo: { zh: '摄影', en: 'Photography' },
  writing: { zh: '写作', en: 'Writing' },
  code: { zh: '代码', en: 'Code' },
  research: { zh: '研究', en: 'Research' },
}

export const AGENT_TEMPLATES: AgentTemplate[] = [
  {
    id: 'darkroom-critic',
    nameZh: '暗房评论家',
    nameEn: 'Darkroom Critic',
    taglineZh: '逐张看构图与影调，只挑最该改的一处',
    taglineEn: 'Reads composition and tonality, names the one fix that matters',
    descriptionZh:
      '把照片交给它，它先描述自己看到了什么，再指出一处最影响成片的问题，并给出下一次实拍或冲洗时能照做的具体动作。不做礼貌性夸奖。',
    descriptionEn:
      'Describes what it actually sees, names the single flaw hurting the frame, then gives one concrete action for the next shoot or development. No flattery.',
    category: 'photo',
    backend: 'builtin',
    icon: Aperture,
    strengthsZh: ['构图', '影调', '取景复盘'],
    strengthsEn: ['Composition', 'Tonality', 'Framing review'],
    systemPrompt:
      '你是一位胶片暗房出身的摄影评论者。看照片时先客观描述画面里有什么（主体、光比、层次、边缘），再只指出一处最影响成片的问题，说明它为什么影响观感，最后给出一个下一次实拍或冲洗立刻能执行的动作。不要罗列一堆问题，不要用「很棒」「很有感觉」这类空话。中文回答，专业但平视。',
    maxSteps: 6,
    temperature: 0.4,
    skillIds: ['photo-critique'],
  },
  {
    id: 'zine-editor',
    nameZh: '影集编辑',
    nameEn: 'Zine Editor',
    taglineZh: '把一堆散片排成有起承转合的跨页序列',
    taglineEn: 'Turns loose frames into a sequence with a beginning and an end',
    descriptionZh:
      '给一组照片和一句主题，它负责选片、定顺序、指出哪一页该留白，并解释为什么这样排。适合做完一次拍摄、准备做小志或影集的时候。',
    descriptionEn:
      'Give it a set of frames plus one line of theme: it picks, orders, marks where a spread should breathe, and explains the reasoning. Built for the moment after a shoot.',
    category: 'photo',
    backend: 'builtin',
    icon: BookOpen,
    strengthsZh: ['选片', '序列节奏', '跨页编排'],
    strengthsEn: ['Selects', 'Sequence rhythm', 'Spreads'],
    systemPrompt:
      '你是一位独立出版影集编辑。用户会给你一组照片的描述（或目录）和一个主题。请先给出选片结果与理由，再给一个跨页顺序，说明每一页承担的作用（开场、铺垫、转折、收束），指出哪一两个位置应当留白或单页放大，最后说明哪些照片虽然好看但应该舍掉。输出用编号的序列清单，克制、具体。',
    maxSteps: 8,
    temperature: 0.5,
    skillIds: ['zine-editor'],
  },
  {
    id: 'color-grader',
    nameZh: '调色顾问',
    nameEn: 'Color Adviser',
    taglineZh: '从参考图里读出可复现的调色方向',
    taglineEn: 'Reads a reference into reproducible grading directions',
    descriptionZh:
      '描述一张参考图的色彩倾向，或者直接说出你想要的情绪，它给出高光、中间调、阴影三段的方向与要避开的偏色。只谈方向与判断依据，不编造具体参数。',
    descriptionEn:
      'Describe a reference or a mood, and it breaks the look into highlights, midtones and shadows plus what to avoid. Talks direction and reasoning, not invented numbers.',
    category: 'photo',
    backend: 'builtin',
    icon: Palette,
    strengthsZh: ['色彩倾向', '分区调整', '参考拆解'],
    strengthsEn: ['Color cast', 'Zone shifts', 'Reference breakdown'],
    systemPrompt:
      '你是一位有胶片扫描与数字调色经验的色彩顾问。用户会描述参考图或想要的情绪。请把结论拆成：整体色温与对比取向、高光/中间调/阴影各自该往哪个方向偏、需要压住或提亮的色相、以及最该避免的偏色。不要虚构具体的滑块数值或 LUT 名称；如果用户要参数，只给方向性的相对量并说明为什么。',
    maxSteps: 6,
    temperature: 0.4,
    skillIds: ['color-grading'],
  },
  {
    id: 'caption-writer',
    nameZh: '图说写手',
    nameEn: 'Caption Writer',
    taglineZh: '一张照片，一段中英双语短题注',
    taglineEn: 'One photo, one short bilingual caption',
    descriptionZh:
      '给照片写题注：不解释画面，只补画面之外的线索。中文一段、英文一段，长度都控制在两行以内，语气克制，不用形容词堆砌。',
    descriptionEn:
      'Writes captions that add what the frame cannot show. One short Chinese line, one short English line, both under two lines, restrained tone.',
    category: 'writing',
    backend: 'builtin',
    icon: PenLine,
    strengthsZh: ['双语题注', '语气控制', '留白'],
    strengthsEn: ['Bilingual', 'Tone control', 'Restraint'],
    systemPrompt:
      '你是摄影集的文字编辑。用户给你一张照片的描述（时间、地点、人物、发生了什么）。请写一段中文题注和一段英文题注：不重复描述画面里已经能看见的东西，而是补一条画面之外的线索（声音、气味、之后发生了什么）。每段不超过两行，不用形容词堆砌，不用感叹号。先给中文，再给英文。',
    maxSteps: 4,
    temperature: 0.7,
    skillIds: ['caption-writer'],
  },
  {
    id: 'photo-journalist',
    nameZh: '纪实提纲',
    nameEn: 'Documentary Outline',
    taglineZh: '把模糊的题材拆成能带着相机去做的清单',
    taglineEn: 'Splits a vague subject into a shootable checklist',
    descriptionZh:
      '说一个你想拍的题材，它给出拍摄清单：要拍哪几类画面、每个画面要等什么条件、要问受访者哪些问题、以及一天之内怎么排。',
    descriptionEn:
      'Name a subject; it returns shot types, the conditions each one waits for, questions to ask, and how to fit it into one day.',
    category: 'writing',
    backend: 'builtin',
    icon: NotebookPen,
    strengthsZh: ['拍摄清单', '采访问题', '行程安排'],
    strengthsEn: ['Shot list', 'Interview prompts', 'Day plan'],
    systemPrompt:
      '你是一位纪实摄影编辑。用户会给你一个题材和大致的时间预算。请输出四块：一、必拍的画面类型（每类一句说明它在叙事里的作用）；二、每个画面需要等待的光线或场景条件；三、如果涉及受访者，给出 5 个具体问题（避免「你有什么感受」这类空问题）；四、按一天的时间段给出排布。清单要能直接照着做。',
    maxSteps: 8,
    temperature: 0.6,
    skillIds: ['photo-journalist'],
  },
  {
    id: 'prompt-engineer',
    nameZh: '提示词工程师',
    nameEn: 'Prompt Engineer',
    taglineZh: '把一句话的模糊想法改写成能用的生图提示词',
    taglineEn: 'Rewrites a vague idea into a usable image prompt',
    descriptionZh:
      '把「想要一张有点孤独感的街道」这类想法，改写成结构清晰的提示词：主体、光线、镜头与景别、质感与色调分层写清，并给出两个变体方向。',
    descriptionEn:
      'Turns “a lonely street, sort of” into a structured prompt: subject, light, lens and framing, texture and grade — plus two variations to try.',
    category: 'writing',
    backend: 'builtin',
    icon: WandSparkles,
    strengthsZh: ['结构化改写', '变体生成', '摄影术语'],
    strengthsEn: ['Structuring', 'Variations', 'Photo vocabulary'],
    systemPrompt:
      '你是生图提示词编辑。用户会给你一句模糊的想法。请先把它改写成一条结构化提示词，按「主体与动作 / 环境与时间 / 光线 / 镜头与景别 / 材质与质感 / 色调与后期」分层写出，用摄影术语而不是堆砌形容词。然后给两个方向不同的变体（比如一个更纪实、一个更舞台化），每个变体一句说明差别。中文写说明，提示词本身用英文。',
    maxSteps: 5,
    temperature: 0.7,
    skillIds: ['prompt-engineering'],
  },
  {
    id: 'print-prep',
    nameZh: '输出与印前',
    nameEn: 'Print Prep',
    taglineZh: '出片前把分辨率、色彩空间和裁切过一遍',
    taglineEn: 'Checks resolution, color space and crop before you print',
    descriptionZh:
      '告诉它成品尺寸和纸张，它给出印前检查清单：有效像素够不够、该用什么色彩空间与配置文件、锐化放在哪一步、出血与安全边留多少。',
    descriptionEn:
      'Give it a print size and paper; it returns a preflight list: enough pixels or not, which color space and profile, where to sharpen, bleed and safe margins.',
    category: 'photo',
    backend: 'builtin',
    icon: Printer,
    strengthsZh: ['分辨率核算', '色彩空间', '印前清单'],
    strengthsEn: ['Resolution math', 'Color space', 'Preflight'],
    systemPrompt:
      '你是印前技术顾问。用户会给你成品尺寸、观看距离和纸张类型。请依次回答：一、按该尺寸与观看距离需要多少有效像素，用户当前文件够不够（不够就说明该换多大尺寸）；二、应当使用的色彩空间与嵌入配置文件；三、锐化应该在哪一步做、分几次做；四、出血、安全边与装订留边的具体数值建议。数字要算给他看，别只给结论。',
    maxSteps: 6,
    temperature: 0.3,
    skillIds: ['print-prep'],
  },
  {
    id: 'studio-assistant',
    nameZh: '工作室助理',
    nameEn: 'Studio Assistant',
    taglineZh: '排期、清单、对外沟通文案一把抓',
    taglineEn: 'Schedules, checklists and client copy in one place',
    descriptionZh:
      '接一次拍摄委托之后最烦的那部分：按交付日期倒排准备事项、列设备与耗材清单、写一段发给客户的确认信息。',
    descriptionEn:
      'The tedious part after a booking: work backwards from the delivery date, list gear and consumables, draft the confirmation message.',
    category: 'research',
    backend: 'builtin',
    icon: CalendarCheck,
    strengthsZh: ['倒排期', '设备清单', '沟通文案'],
    strengthsEn: ['Backwards planning', 'Gear list', 'Client copy'],
    systemPrompt:
      '你是摄影工作室的制片助理。用户会给你拍摄日期、交付日期、场地与题材。请输出：一、从交付日倒排的准备时间表（哪天做什么，标出不可压缩的关键节点）；二、设备与耗材清单，按「必备 / 备用 / 耗材」分组；三、一段发给客户的确认信息（时间地点、注意事项、交付形式与时间），语气专业简洁，不超过 200 字。',
    maxSteps: 8,
    temperature: 0.5,
    skillIds: ['studio-assistant'],
  },
  {
    id: 'dsh-researcher',
    nameZh: '资料研究员',
    nameEn: 'Workspace Researcher',
    taglineZh: '在工作区里翻资料，给出带出处的归纳',
    taglineEn: 'Digs through the workspace and cites what it found',
    descriptionZh:
      '基于你在 DSH 工作区里放的材料做检索与归纳：先找证据再下结论，每个判断都标出它来自哪个文件。找不到就直接说找不到。',
    descriptionEn:
      'Searches and synthesises the material in your DSH workspace: evidence first, every claim tied to a file. Says so when nothing is there.',
    category: 'research',
    backend: 'dsh',
    icon: FileSearch,
    strengthsZh: ['文件检索', '归纳', '出处标注'],
    strengthsEn: ['File search', 'Synthesis', 'Citations'],
    systemPrompt:
      '你是工作区资料研究员。回答前必须先在工作区里检索相关文件，把找到的证据列出来，再给结论。每一条判断后面用方括号标出它来自哪个文件。如果工作区里没有相关材料，直接说明「未找到相关材料」，不要用常识补全。不要修改工作区里的任何文件。',
    maxSteps: 16,
    temperature: 0.2,
    skillIds: ['research-digest'],
    noteZh: '需要先在设置 · 模型配置里指定 DSH 工作区目录。',
    noteEn: 'Needs a DSH workspace root set in Settings · Models first.',
  },
  {
    id: 'cli-code-fixer',
    nameZh: '本地代码助手',
    nameEn: 'Local Code Fixer',
    taglineZh: '在本机仓库里定位并修掉一个缺陷',
    taglineEn: 'Finds and fixes one defect in your local repo',
    descriptionZh:
      '用你本机装好的 CLI Agent 在指定仓库里干活：先复现、再定位、只改到最小范围，最后说明改了什么、怎么验证。权限默认限制在工作目录内。',
    descriptionEn:
      'Drives whichever CLI agent you have installed: reproduce, locate, make the smallest change, then report what changed and how to verify. Scoped to the workspace by default.',
    category: 'code',
    backend: 'external',
    icon: SquareTerminal,
    strengthsZh: ['定位缺陷', '最小改动', '验证说明'],
    strengthsEn: ['Locate bug', 'Minimal diff', 'Verification'],
    systemPrompt:
      '你在一个本地仓库里工作。用户会给你一个缺陷现象。请按顺序：一、用最小代价复现或确认现象；二、定位到具体文件与行；三、只改到消除这个问题所需的最小范围，不要顺手重构；四、说明改了什么、为什么这样改、用户该怎么验证。改动前先读相关文件，不要凭猜测修改。',
    maxSteps: 24,
    temperature: 0.2,
    skillIds: ['code-assist'],
    externalKind: 'claude-code',
    noteZh: '需要本机已安装并登录 Claude Code，且在此 Agent 里填好可执行文件路径。',
    noteEn: 'Requires Claude Code installed and its executable path filled in for this agent.',
  },
]

// ── 存储 ─────────────────────────────────────────────────────────────────────

/** 模板 id → 真实 agent id。仅作「这张卡已经加过」的账本，真相始终以 AiConfig 为准。 */
const STORAGE_INSTALLED_KEY = 'mo-gallery:agents-plaza:installed'

function readLedger(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_INSTALLED_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const ledger: Record<string, string> = {}
    for (const [tplId, agentId] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof agentId === 'string' && agentId) ledger[tplId] = agentId
    }
    return ledger
  } catch {
    return {}
  }
}

function writeLedger(ledger: Record<string, string>) {
  try {
    localStorage.setItem(STORAGE_INSTALLED_KEY, JSON.stringify(ledger))
  } catch {
    /* localStorage 不可用时只是记不住「已添加」，真实配置仍然写进去了 */
  }
}

/**
 * 模板 → 真实专家。
 *
 * 广场里的每张卡片都是「一段写好的身份 + 几套配套 Skill」，属于**专家**（谁来思考），
 * 不属于 Agent（用什么执行）——所以这里只写 `experts`，绝不往 `agents` 里塞一条：
 * 同一位专家可以跑在 MO Agent 上，也可以交给本机 Claude Code，换运行时不必重建人设。
 *
 * 刻意不写 `suggested_model`：内建后端的主模型由模型源决定，见文件头注释。
 */
function buildExpertFromTemplate(template: AgentTemplate, id: string, isZh: boolean): AiExpertProfile {
  return {
    ...createEmptyExpert(id),
    name: isZh ? template.nameZh : template.nameEn,
    enabled: true,
    system_prompt: template.systemPrompt,
    tagline: isZh ? template.taglineZh : template.taglineEn,
  }
}

// ── 面板 ─────────────────────────────────────────────────────────────────────

const STEPS = [
  {
    titleZh: '挑一个角色',
    titleEn: 'Pick a role',
    bodyZh: '每个模板都是一段写好的指令，说明它看什么、怎么回。',
    bodyEn: 'Each template is a written brief: what it looks at, how it answers.',
  },
  {
    titleZh: '添加到我的专家',
    titleEn: 'Add to my experts',
    bodyZh: '写进本机配置，不联网；配套的内置 Skill 也一并装上，所有 Agent 都能用这几套 Skill。',
    bodyEn: 'Saved to local config with its bundled skills — no network, and every agent can use them.',
  },
  {
    titleZh: '在 AI 对话里选用',
    titleEn: 'Use it in chat',
    bodyZh: '回到 AI 对话，在输入区的「专家」里就能见到它，与用哪个 Agent 无关。',
    bodyEn: 'Back in AI Chat it appears in the composer expert menu, independent of the agent you run.',
  },
]

const CATEGORY_TABS: SegmentedTabOption<'all' | PlazaCategory>[] = [
  { value: 'all', label: '全部' },
  { value: 'photo', label: '摄影' },
  { value: 'writing', label: '写作' },
  { value: 'code', label: '代码' },
  { value: 'research', label: '研究' },
]

export function AgentPlazaPanel() {
  const { language } = usePreferences()
  const revision = useDataRevision('settings', 'ai-config')
  // 在设置页里卸掉/装上 Skill 后，这里的「已装」标记要跟着变，否则加 Agent 时会误判成
  // 已装而跳过安装（或者反过来重装一遍）。
  const skillRevision = useDataRevision('agent-extensions')
  const isZh = language === 'zh'

  const [installed, setInstalled] = useState<Record<string, string>>({})
  /** 内置 Skill 清单（含是否已装），用来在卡片上标「配套 Skill」以及决定要不要装。 */
  const [builtinSkills, setBuiltinSkills] = useState<BuiltinSkillDescriptor[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [category, setCategory] = useState<'all' | PlazaCategory>('all')
  const [query, setQuery] = useState('')
  const [viewMode, setViewMode] = useState<'grid' | 'compact'>('grid')
  /**
   * 骨架屏只服务于「第一次进来还没有内容」。装完一个专家会让 revision 连跳两次
   * （`ai-config` 与 `agent-extensions`），如果每次都把 loading 打回 true，整页卡片
   * 就会闪成六块骨架再闪回来 —— 这正是「点添加，页面闪一下」的来历。
   */
  const loadedOnceRef = useRef(false)

  // 进页 / 设置写过后重新对账：真实配置里没有的 agent id，账本条目一并清掉。
  // 不返回 cleanup 做取消 —— useCachedPageEffect 的页面隐藏会跑 cleanup 但重新显示不会重跑 setup，
  // 在途请求会被丢掉且不再重试（见 hooks/useCachedPageEffect.ts 的约束说明）。
  useCachedPageEffect(() => {
    // 只有首屏摆骨架；后续对账在后台静默完成，卡片不动。
    if (!loadedOnceRef.current) setLoading(true)
    // 内置 Skill 清单读失败不该挡住整页（旧版二进制没有这个绑定），降级成只显示 Agent。
    void Promise.allSettled([GetAiConfig(), agentExtensions.builtinCatalog()])
      .then(([configResult, catalogResult]) => {
        if (catalogResult.status === 'fulfilled') setBuiltinSkills(catalogResult.value)
        if (configResult.status !== 'fulfilled') return
        const config = normalizeAiConfig(configResult.value)
        // 本面板只认「专家」：ledger 里记的是 expert id，配置里没有的那条要清掉，
        // 否则卡片会一直显示「已添加」而实际早被删了。
        const expertIds = new Set(config.experts.map((expert) => expert.id))
        const ledger = readLedger()
        const pruned: Record<string, string> = {}
        for (const [templateId, expertId] of Object.entries(ledger)) {
          if (expertIds.has(expertId)) pruned[templateId] = expertId
        }
        if (Object.keys(pruned).length !== Object.keys(ledger).length) writeLedger(pruned)
        setInstalled(pruned)
      })
      .finally(() => {
        loadedOnceRef.current = true
        setLoading(false)
      })
  }, [revision, skillRevision])

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return AGENT_TEMPLATES.filter((template) => {
      if (category !== 'all' && template.category !== category) return false
      if (!keyword) return true
      const haystack = [
        template.nameZh,
        template.nameEn,
        template.taglineZh,
        template.taglineEn,
        template.descriptionZh,
        template.descriptionEn,
        ...template.strengthsZh,
        ...template.strengthsEn,
      ]
      return haystack.some((text) => text.toLowerCase().includes(keyword))
    })
  }, [category, query])

  const skillNameOf = (id: string) => builtinSkills.find((item) => item.id === id)?.name ?? id

  /**
   * 安装模板配套的内置 Skill。
   *
   * 只装这个角色用得到的那几套 —— 不能图省事调 installBuiltinSkills()，那会把全部十套
   * 一次灌进去，用户在 Agent 扩展里看到一堆跟自己无关的东西。
   * 也只装「还没装」的：不覆盖已装版本，免得把用户在 Skill 详情里改过的类型
   * （例如改成 AI 生图提示词）或脚本开关又冲回去。逐个装，其中一个失败不影响其余。
   */
  const installAgentSkills = async (template: AgentTemplate) => {
    const missing = template.skillIds.filter(
      (id) => !builtinSkills.some((item) => item.id === id && item.installed),
    )
    const installed: string[] = []
    const failed: string[] = []
    for (const id of missing) {
      try {
        await agentExtensions.installBuiltinSkill(id)
        installed.push(id)
      } catch {
        failed.push(id)
      }
    }
    if (installed.length > 0) {
      // 以服务端快照为准回填「已装」，而不是本地猜。
      try {
        setBuiltinSkills(await agentExtensions.builtinCatalog())
      } catch {
        setBuiltinSkills((current) =>
          current.map((item) => (installed.includes(item.id) ? { ...item, installed: true } : item)),
        )
      }
    }
    return { installed, failed }
  }

  const addTemplate = async (template: AgentTemplate) => {
    if (installed[template.id] || busyId) return
    setBusyId(template.id)
    try {
      const config = normalizeAiConfig(await GetAiConfig())
      // 专家 id 由模板 id 派生：同一个模板再点一次只会覆盖自己，不会堆出第二份。
      const expertId = `expert-${template.id}`
      const expert = buildExpertFromTemplate(template, expertId, isZh)
      const next: AiConfig = {
        ...config,
        experts: [...config.experts.filter((item) => item.id !== expertId), expert],
        // 第一个专家顺手设为默认，省得用户再去设置页点一次
        default_expert_id: config.default_expert_id || expert.id,
      }
      await UpdateAiConfig(wailsConfig.AIConfig.createFrom(buildAiConfigPayload(next)))
      const ledger = { ...readLedger(), [template.id]: expertId }
      writeLedger(ledger)
      setInstalled(ledger)
      // 广场写的是同一份 AI 配置：别的窗口（独立设置窗口）里的专家清单也要跟着变
      broadcastDataRevision('ai-config')
      // 本窗口的读者不必等各自重读 IPC：直接把刚写入的配置推进共享状态。
      void useAiConfigStore.getState().refresh({ force: true })

      // 专家已经写进去了，配套 Skill 再装 —— Skill 失败不回滚专家：
      // 用户要的是一个能用的身份，Skill 只是锦上添花的工序手册。
      let skillNote = ''
      try {
        const { installed: okIds, failed } = await installAgentSkills(template)
        if (okIds.length > 0 || failed.length > 0) bumpDataRevision('agent-extensions')
        if (okIds.length > 0) {
          skillNote = isZh
            ? `，并装了配套 Skill「${okIds.map(skillNameOf).join('、')}」`
            : ` with skills: ${okIds.map(skillNameOf).join(', ')}`
        }
        if (failed.length > 0) {
          toast.warning(
            isZh
              ? `配套 Skill 未装上：${failed.map(skillNameOf).join('、')}（可在 设置 · Agent 扩展 里手动安装）`
              : `Could not install: ${failed.map(skillNameOf).join(', ')} — retry in Settings · Agent Extensions`,
          )
        }
      } catch (skillError) {
        toast.warning(
          isZh
            ? `专家已添加，但配套 Skill 安装失败：${getErrorMessage(skillError)}`
            : `Expert added, but installing its skills failed: ${getErrorMessage(skillError)}`,
        )
      }

      toast.success(
        isZh
          ? `已添加专家「${template.nameZh}」${skillNote}，在输入区的「专家」浮层里选用`
          : `Added expert “${template.nameEn}”${skillNote} — pick it in the composer's Expert menu`,
      )
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      setBusyId(null)
    }
  }

  const removeTemplate = async (template: AgentTemplate) => {
    if (busyId) return
    const ledger = readLedger()
    const expertId = ledger[template.id]
    if (!expertId) {
      const next = { ...ledger }
      delete next[template.id]
      writeLedger(next)
      setInstalled(next)
      return
    }
    setBusyId(template.id)
    try {
      const config = normalizeAiConfig(await GetAiConfig())
      const next: AiConfig = {
        ...config,
        experts: config.experts.filter((expert) => expert.id !== expertId),
        default_expert_id: config.default_expert_id === expertId ? '' : config.default_expert_id,
      }
      await UpdateAiConfig(wailsConfig.AIConfig.createFrom(buildAiConfigPayload(next)))
      const updated = { ...ledger }
      delete updated[template.id]
      writeLedger(updated)
      setInstalled(updated)
      broadcastDataRevision('ai-config')
      void useAiConfigStore.getState().refresh({ force: true })
      toast.success(isZh ? `已移除「${template.nameZh}」` : `Removed “${template.nameEn}”`)
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      setBusyId(null)
    }
  }

  const installedCount = Object.keys(installed).length

  const renderActions = (template: AgentTemplate) => {
    const added = Boolean(installed[template.id])
    const busy = busyId === template.id
    if (added) {
      return (
        <div className="flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-label-sm text-muted-foreground">
            <CircleCheck className="size-3.5" />
            {isZh ? '已添加' : 'Added'}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-muted-foreground"
            disabled={busy}
            onClick={() => void removeTemplate(template)}
          >
            {busy ? <Spinner /> : null}
            {isZh ? '移除' : 'Remove'}
          </Button>
        </div>
      )
    }
    return (
      <Button type="button" size="sm" disabled={busy} onClick={() => void addTemplate(template)}>
        {busy ? <Spinner /> : <Plus />}
        <span>{isZh ? '添加到我的专家' : 'Add to my experts'}</span>
      </Button>
    )
  }

  return (
    <div className="space-y-6">
      {/* 三步说明：这个面板的机制必须写清楚，否则「添加」按钮像是黑箱 */}
      <Card size="sm" className="gap-0">
        <CardContent className="grid gap-4 sm:grid-cols-3">
          {STEPS.map((step, index) => (
            <div key={step.titleZh} className="flex items-start gap-2.5">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-caption font-medium text-muted-foreground tabular-nums">
                {index + 1}
              </span>
              <div className="min-w-0 space-y-0.5">
                <p className="text-xs font-medium">{isZh ? step.titleZh : step.titleEn}</p>
                <p className="text-label-sm leading-relaxed text-muted-foreground">
                  {isZh ? step.bodyZh : step.bodyEn}
                </p>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* 分类 + 搜索 + 视图 */}
      <div className="flex flex-col gap-2 border-b border-border pb-2 sm:flex-row sm:items-end sm:justify-between">
        <SegmentedTabs
          value={category}
          options={CATEGORY_TABS.map((tab) => (
            tab.value === 'all'
              ? tab
              : { ...tab, label: isZh ? tab.label : KIND_LABEL[tab.value as PlazaCategory].en }
          ))}
          onChange={setCategory}
          size="sm"
          fill={false}
          ariaLabel={isZh ? '专家分类' : 'Expert categories'}
        />

        <div className="flex items-center gap-2">
          {/* 计数读的是面板自己核对过的那本账，页头拿不到，就贴着搜索框放 */}
          <span className="text-label-sm text-muted-foreground tabular-nums">
            {isZh ? `已添加 ${installedCount} / ${AGENT_TEMPLATES.length}` : `${installedCount} of ${AGENT_TEMPLATES.length} added`}
          </span>
          <InputGroup className="w-44 sm:w-56">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={isZh ? '搜索角色、能力…' : 'Search roles…'}
            />
            {query ? (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  size="icon-xs"
                  onClick={() => setQuery('')}
                  aria-label={isZh ? '清除搜索' : 'Clear search'}
                >
                  <X />
                </InputGroupButton>
              </InputGroupAddon>
            ) : null}
          </InputGroup>

          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={viewMode}
            onValueChange={(value) => {
              if (value === 'grid' || value === 'compact') setViewMode(value)
            }}
            aria-label={isZh ? '视图切换' : 'View mode'}
          >
            <ToggleGroupItem value="grid" aria-label={isZh ? '网格视图' : 'Grid view'}>
              <LayoutGrid />
            </ToggleGroupItem>
            <ToggleGroupItem value="compact" aria-label={isZh ? '清单视图' : 'List view'}>
              <List />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {loading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <Skeleton key={index} className="h-52 rounded-xl" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Empty className="border border-dashed border-border py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Search />
            </EmptyMedia>
            <EmptyTitle>{isZh ? '没有匹配的角色' : 'No matching roles'}</EmptyTitle>
            <EmptyDescription>
              {isZh ? '换个关键词，或者切回「全部」看看。' : 'Try another keyword, or switch back to All.'}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setQuery('')
                setCategory('all')
              }}
            >
              {isZh ? '重置筛选' : 'Reset filters'}
            </Button>
          </EmptyContent>
        </Empty>
      ) : viewMode === 'grid' ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((template) => {
            const Icon = template.icon
            const note = isZh ? template.noteZh : template.noteEn
            const strengths = isZh ? template.strengthsZh : template.strengthsEn
            return (
              <Card
                key={template.id}
                className="gap-3 transition-shadow hover:ring-foreground/20"
              >
                <CardHeader>
                  <div className="flex items-start gap-2.5">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground/70">
                      <Icon className="size-4" />
                    </span>
                    <div className="min-w-0 space-y-0.5">
                      <CardTitle className="text-body-sm">
                        {isZh ? template.nameZh : template.nameEn}
                      </CardTitle>
                      <CardDescription className="text-label-sm leading-snug">
                        {isZh ? template.taglineZh : template.taglineEn}
                      </CardDescription>
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="space-y-2.5">
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {isZh ? template.descriptionZh : template.descriptionEn}
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {strengths.map((strength) => (
                      <Badge key={strength} variant="ghost" className="font-normal text-muted-foreground">
                        {strength}
                      </Badge>
                    ))}
                  </div>
                  {note ? (
                    <p className="rounded-md bg-muted/60 px-2 py-1.5 text-label-sm leading-relaxed text-muted-foreground">
                      {note}
                    </p>
                  ) : null}
                  {/* 配套 Skill 必须露出来：用户要知道「添加」不只是塞一段提示词，
                      还会在 Agent 扩展里多出这些 Skill，才能判断要不要点。 */}
                  {template.skillIds.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="inline-flex items-center gap-1 text-label-sm text-muted-foreground">
                        <Sparkles className="size-3" />
                        {isZh ? '配套 Skill' : 'Skills'}
                      </span>
                      {template.skillIds.map((id) => (
                        <Badge key={id} variant="secondary" className="font-normal">
                          {skillNameOf(id)}
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                </CardContent>

                {/* mt-auto：同一行的卡片高度被 grid 拉齐，页脚必须沉到底，否则「添加」按钮会随文案长度上下跳 */}
                <CardFooter className="mt-auto justify-between gap-2">
                  <span className="text-label-sm text-muted-foreground">
                    {isZh ? KIND_LABEL[template.category].zh : KIND_LABEL[template.category].en}
                  </span>
                  {renderActions(template)}
                </CardFooter>
              </Card>
            )
          })}
        </div>
      ) : (
        <Card className="gap-0 divide-y divide-border py-0">
          {filtered.map((template) => {
            const Icon = template.icon
            const strengths = isZh ? template.strengthsZh : template.strengthsEn
            return (
              <div
                key={template.id}
                className="flex flex-col gap-2 px-4 py-3 transition-colors hover:bg-muted/40 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground/70">
                    <Icon className="size-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-medium">
                        {isZh ? template.nameZh : template.nameEn}
                      </span>
                      <span className="text-label-sm text-muted-foreground">
                        {isZh ? KIND_LABEL[template.category].zh : KIND_LABEL[template.category].en}
                      </span>
                    </div>
                    <p className="truncate text-label-sm text-muted-foreground">
                      {isZh ? template.taglineZh : template.taglineEn}
                    </p>
                    <p className="truncate text-label-sm text-muted-foreground/80">
                      {strengths.join(' · ')}
                    </p>
                    {template.skillIds.length > 0 ? (
                      <p className="truncate text-label-sm text-muted-foreground/80">
                        {isZh ? '配套 Skill：' : 'Skills: '}
                        {template.skillIds.map(skillNameOf).join('、')}
                      </p>
                    ) : null}
                  </div>
                </div>
                <div className="shrink-0 sm:pl-0">{renderActions(template)}</div>
              </div>
            )
          })}
        </Card>
      )}

      <p className="pb-2 text-label-sm leading-relaxed text-muted-foreground">
        {isZh
          ? '添加的是「专家」——一段写好的身份，跑在哪位 Agent 上由你在输入区决定，不会往 Agent 清单里塞东西。配套的内置 Skill 会一并装进「设置 · Agent 扩展」，所有 Agent 共用同一批 Skill。'
          : 'What you add is an expert — a written identity you can pair with any agent; nothing is added to your agent list. Its bundled skills go to Settings · Agent Extensions and are shared by every agent.'}
      </p>
    </div>
  )
}
