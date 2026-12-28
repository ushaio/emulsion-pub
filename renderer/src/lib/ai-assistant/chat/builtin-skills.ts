/**
 * 内建场景 Skill：随应用发布、不需要用户安装的「场景说明书」。
 *
 * 起因（2026-10 用户报障）：内建模型在非文章编辑页时手上一个工具都没有，用户一句
 * 「最近写的文章」，它只能反问用户把文章贴进来；模型甚至在自己的思考里写下「不能假装
 * 编辑工具……不要当文本处理器」——它其实不知道自己能干什么。
 *
 * 所以这一层做三件事，每轮都随最后一条用户消息注入（与 Agent 扩展上下文同样的理由：
 * system 前缀每轮变化会让 prefix cache 永远命中不了）：
 *
 * 1. 工具清单（`buildToolCatalogHint`）—— 用**这一轮真实合并进 runtimeTools 的工具名**
 *    生成，因此永远不会吹牛：清单里没有的，模型就知道这一轮没有。
 * 2. 场景指引（`BUILTIN_AGENT_SKILLS`）—— 目录常驻（便宜、让模型知道有哪些场景），
 *    命中关键词的那几个才展开完整指引（渐进披露，别把上下文塞满）。
 * 3. 当前场景（`sceneId`，只有悬浮球声明）—— 场景的指引无条件展开并排在最前，命中的
 *    其他场景降为备选。主 AI 对话不分功能领域，不声明场景，行为与以前完全一致。
 *
 * 这里只放「怎么干」；已安装的第三方 Skill 由 agent-extensions 那套元数据管线单独负责。
 */
import { LIST_ARTICLES_TOOL, READ_ARTICLE_TOOL } from '@/lib/ai-assistant/tools/article'
import { READ_CONVERSATION_TOOL } from '@/lib/ai-assistant/tools/conversation'
import { buildSceneHint, getAiScene, type AiSceneId } from '@/lib/ai-assistant/scene'
import { LIBRARY_LIST_TOOL, LIBRARY_SEARCH_TOOL } from '@/lib/ai-assistant/tools/library'
import { CURRENT_DATETIME_TOOL } from '@/lib/ai-assistant/tools/datetime'
import { DECIDE_TOOL } from '@/lib/ai-assistant/tools/decision'
import { OPS_ADD_LINK_TOOL, OPS_READ_RADAR_TOOL } from '@/lib/ai-assistant/tools/ops'
import {
  SOCIAL_DELETE_ACCOUNT_TOOL,
  SOCIAL_LIST_ACCOUNTS_TOOL,
  SOCIAL_LIST_PLATFORMS_TOOL,
  SOCIAL_LOGIN_ACCOUNT_TOOL,
  SOCIAL_SAVE_ACCOUNT_TOOL,
} from '@/lib/ai-assistant/tools/social-accounts'
import { PAGE_READ_CONTEXT_TOOL } from '@/lib/ai-assistant/tools/page'
import { RUN_COMMAND_TOOL } from '@/lib/ai-assistant/tools/run-command'
import { WEB_SEARCH_TOOL } from '@/lib/ai-assistant/tools/web-search'
import {
  ZINE_OPERATIONS_GUIDE_TOOL,
  ZINE_READ_SPREAD_TOOL,
  ZINE_SUBMIT_OPERATIONS_TOOL,
} from '@/lib/ai-assistant/tools/zine'
import {
  DRAFT_GET_TOOL,
  DRAFT_RESTORE_TOOL,
  DRAFT_WAIT_SAVED_TOOL,
  EDITOR_APPLY_FORMAT_TOOL,
  EDITOR_COMPARE_DRAFT_TOOL,
  EDITOR_GET_FORMAT_STATE_TOOL,
  EDITOR_GET_STATE_TOOL,
  EDITOR_LIST_METRICS_TOOL,
  EDITOR_OPEN_DOCUMENT_TOOL,
  EDITOR_PRESS_KEY_TOOL,
  EDITOR_SET_CONTENT_TOOL,
  EDITOR_SET_SELECTION_TOOL,
  EDITOR_STATUS_TOOL,
  EDITOR_TYPE_TEXT_TOOL,
} from '@/lib/ai-assistant/tools/editor'

/** 已安装 Skill 的读取工具名：由 buildDesktopAgentExtensionTools 注册，名字与那边一致。 */
const READ_AGENT_SKILL_TOOL = 'read_agent_skill'

export interface BuiltinAgentSkill {
  /** 稳定 id，写进上下文方便模型与用户对齐。 */
  id: string
  name: string
  /** 一行：这个场景是干什么的（常驻目录里显示的就是它）。 */
  description: string
  /** 命中词：中文按子串匹配（中文没有空格，分词在这里没有意义），英文小写。 */
  keywords: string[]
  /** 完整指引：命中后才注入。 */
  instructions: string
}

/** 已知工具的一句话说明：让模型知道每个工具「该在什么时候用」。 */
const TOOL_SUMMARIES: Record<string, string> = {
  [LIST_ARTICLES_TOOL]: '列出/搜索用户自己的文章（只读，支持关键词）',
  [READ_ARTICLE_TOOL]: '按 key 读一篇文章的正文与素材（只读）',
  [READ_CONVERSATION_TOOL]: '按 Session ID 读取本地数据库里某条历史会话的原始消息（只读，支持分页）',
  [LIBRARY_SEARCH_TOOL]: '查本地资源库：按添加时间（本地时间）/ 拍摄时间 / 关键词 / 相机 / 标签，默认把所有已登记的库合并、新的在前；结果由应用画成缩略图，回复只写一两句概括，不列文件名 / 路径 / 计数',
  [LIBRARY_LIST_TOOL]: '列出已登记的本地资源库（名称 / 素材数 / 哪个当前打开）；只是内部清单，用户没问就别念库名与状态',
  [CURRENT_DATETIME_TOOL]: '取用户本机当前的日期、时间、星期与时区；问「今天几号 / 现在几点 / 距离某天几天」或文章里要写今天的日期时用，不要猜也不要反问',
  [PAGE_READ_CONTEXT_TOOL]: '读用户当前打开的文档（只在文章编辑页才会出现）',
  [READ_AGENT_SKILL_TOOL]: '读取已安装 Skill 的完整内容（先看元数据再读，渐进披露）',
  [RUN_COMMAND_TOOL]: '在文章工作区里执行一条 shell 命令（每次都要用户批准，默认 30 秒超时）',
  [WEB_SEARCH_TOOL]: '联网检索一次，返回标题/链接/摘要（只给材料，不给结论）',
  [DECIDE_TOOL]: '把一份材料交给决策服务，拿回带概率的结论（判断成立概率 / 从选项分类 / 有序等级打分）',
  [OPS_READ_RADAR_TOOL]: '读「运营工作台 · 热点雷达」当前这批素材（标题/链接/摘要/分析结论/是否精选，只在运营页才会出现）',
  [OPS_ADD_LINK_TOOL]: '按链接往这批素材里加一条（桌面端抓正文、挑配图，再由模型写标题与摘要；已有的不动）',
  [SOCIAL_LIST_PLATFORMS_TOOL]: '列出社媒平台清单：slug、名称、接入方式，以及账号 ID / 主页地址该填什么（只读）',
  [SOCIAL_LIST_ACCOUNTS_TOOL]: '列出「社媒平台 · 账号管理」里的账号清单（平台 / 名称 / 别名 / 分组 / 账号 ID / 主页 / 备注）；可选按平台或关键词筛选，也可附带检测登录态（只读）',
  [SOCIAL_SAVE_ACCOUNT_TOOL]: '在「社媒平台 · 账号管理」里新建或修改一条账号记录（只存资料，不建立登录态；写入前按权限档位确认）',
  [SOCIAL_DELETE_ACCOUNT_TOOL]: '按 id 删除一条社媒账号记录，并清掉它在本机的登录态（不删平台上的账号；删除前按权限档位确认）',
  [SOCIAL_LOGIN_ACCOUNT_TOOL]: '真实登录并新增一个社媒账号：在当前 AI 对话里显示登录卡片（扫码 / 验证码 / 密码都在卡片里的平台登录页完成），用户确认账号后创建（自带确认环节）',
  [ZINE_READ_SPREAD_TOOL]: '读当前打开的影集跨页（版本号、页面、图文槽位、可用素材；只读）',
  [ZINE_OPERATIONS_GUIDE_TOOL]: '返回影集支持的操作词汇表（写操作前先读）',
  [ZINE_SUBMIT_OPERATIONS_TOOL]: '提交一批影集操作（宿主校验后落成可整批撤销的改动集）',
  [EDITOR_STATUS_TOOL]: '列出当前挂载的编辑器目标与各自支持的格式能力',
  [EDITOR_OPEN_DOCUMENT_TOOL]: '在编辑器里打开一篇 story 并等它就绪',
  [EDITOR_GET_STATE_TOOL]: '读编辑器实时正文、格式、选区与块类型',
  [EDITOR_GET_FORMAT_STATE_TOOL]: '读编辑器当前的格式状态（标题级别、标记、对齐、字号、颜色、列表、撤销栈）',
  [EDITOR_SET_CONTENT_TOOL]: '整体替换编辑器正文（无二次确认）',
  [EDITOR_TYPE_TEXT_TOOL]: '走输入通道打字（Markdown 输入规则会生效）',
  [EDITOR_PRESS_KEY_TOOL]: '向编辑器发一次按键或快捷键',
  [EDITOR_SET_SELECTION_TOOL]: '把编辑器选区放到指定位置',
  [EDITOR_APPLY_FORMAT_TOOL]: '对当前选区执行一条格式命令（粗体、标题、对齐、字号、颜色、撤销重做…，无二次确认）',
  [EDITOR_LIST_METRICS_TOOL]: '读列表项及其 ::marker 的渲染度量',
  [DRAFT_GET_TOOL]: '按 key 读一条已落盘的草稿',
  [DRAFT_WAIT_SAVED_TOOL]: '等一次草稿自动保存落地',
  [DRAFT_RESTORE_TOOL]: '把完整草稿快照写回草稿库（无二次确认）',
  [EDITOR_COMPARE_DRAFT_TOOL]: '比较编辑器实时正文与落盘草稿是否一致',
}

/**
 * 工具清单提示：这一轮真实可调用的工具。
 *
 * 空数组也要如实说「本轮没有工具」—— 这正是报障场景里模型最需要知道的事，
 * 免得它凭想象描述自己能做的事。
 */
export function buildToolCatalogHint(toolNames: readonly string[]): string {
  const lines = toolNames.map((name) => {
    const summary = TOOL_SUMMARIES[name]
      ?? (name.startsWith('mcp__') ? '外部 MCP 工具（由用户配置的 MCP 服务器提供）' : undefined)
    return summary ? `- ${name}: ${summary}` : `- ${name}`
  })
  const header = '## Tools available in this turn'
  const body = lines.length > 0
    ? ['These are the only tools you actually have this turn:', ...lines].join('\n')
    : [
      'You have no tools this turn: this model was not granted tool calling, or no page tool applies.',
      'So you cannot read files, search the web, or change any document. Say so plainly instead of pretending; you can still help with writing, structure and ideas.',
    ].join('\n')
  return [
    header,
    body,
    'Rules: when the answer depends on facts (the user\'s articles, the open document), call the tool instead of asking the user to paste anything; never claim a tool or capability that is not listed above.',
  ].join('\n\n')
}

export const BUILTIN_AGENT_SKILLS: BuiltinAgentSkill[] = [
  {
    id: 'article-assistant',
    name: 'Article assistant',
    description: '找文章、读正文，然后讨论、起标题、列大纲、改稿（只读，不改文档）',
    keywords: [
      '文章', '稿', '草稿', '写作', '写一篇', '润色', '修改', '标题', '大纲', '提纲',
      '段落', '正文', '随笔', '故事', 'review', 'prose',
      'story', 'article', 'draft', 'write', 'essay', 'outline', 'title',
    ],
    instructions: [
      '## Scenario: article assistant',
      '',
      'The user keeps articles in a local workspace (one folder per article). You can read it.',
      'Whether you can also change the document depends on the tools listed for this turn — check that list before promising an edit.',
      '',
      'How to work:',
      '1. Facts before opinions. Call list_articles (optionally with query) to find candidates, then read_article on the key you picked. Never answer "把文章发给我" when those tools are available.',
      '2. Name what you read: refer to an article by its title and date so the user can confirm which one you mean. If several match, list them in one line each and ask which.',
      '3. Suggest changes side by side: quote the original sentence, then the rewrite ("原文 → 建议"). Do not rewrite the whole piece unless asked.',
      '4. If the user asks for something new, ask only for what you genuinely need (subject, material, length, viewpoint) — at most one round of questions — then give an outline before the prose.',
      '5. Never invent article content, titles or facts you have not read. If read_article came back empty, say so plainly.',
    ].join('\n'),
  },
  {
    id: 'zine-layout',
    name: 'Zine layout assistant',
    description: '读当前影集跨页，讨论版式，按操作词汇表提交可整批撤销的改动',
    keywords: [
      '影集', '画册', '排版', '跨页', '内页', '封面', '版式', '相册', 'zine', 'spread',
      'layout', 'album', 'photo book', 'cover',
    ],
    instructions: [
      '## Scenario: zine layout assistant',
      '',
      'The user can keep a zine (photo-album layout) project open in the app. You can read the current spread and change it through the host.',
      '',
      'How to work:',
      '1. Read zine_read_spread before changing anything. It returns the revision, pages, slots, geometry and the asset index. If no project is open it returns a readable error — ask the user to open the project instead of inventing one.',
      '2. Read zine_operations_guide before writing operations; it is the closed vocabulary the host accepts.',
      '3. Submit one batch with zine_submit_operations, passing the revision from the read. The host validates authorization, simulates the batch and commits it as one undoable change set.',
      '4. Deletions are refused unless the user authorized them. Never approximate an operation the vocabulary does not cover — report it instead.',
      '5. If the user is talking about an article or the live text editor, use those capabilities instead; do not force a zine edit.',
    ].join('\n'),
  },
  {
    id: 'live-editor',
    name: 'Live editor control',
    description: '直接操作正在打开的编辑器：选区、格式、正文、草稿（部分动作没有二次确认）',
    keywords: [
      '选中', '选区', '加粗', '斜体', '标题级别', '居中对齐', '字号', '字体', '颜色', '列表', '引用',
      '编辑器', '格式状态', '草稿', 'selection', 'bold', 'heading', 'align', 'font', 'draft',
    ],
    instructions: [
      '## Scenario: live editor control',
      '',
      'A rich-text editor may be mounted in the app. The editor tools act on that live instance; they have no per-call confirmation.',
      '',
      'How to work:',
      '1. Read editor_status when you do not know which target is mounted, then editor_get_state for the body and selection positions.',
      '2. For a rewrite or polish of the text itself, prefer page_apply_edit (desktop capability): it shows the user a diff and writes only after they confirm.',
      '3. For formatting or structure, place the selection with editor_set_selection and run one editor_apply_format command. Read editor_get_format_state afterwards to verify.',
      '4. Use editor_open_document only when the user means a story that is not open yet; it navigates the app.',
      '5. If no editor is mounted and the user did not name a document, ask them which one to open instead of guessing.',
    ].join('\n'),
  },
  {
    id: 'editor-formatting',
    name: 'Editor formatting',
    description: '编辑器内的排版与结构建议（标题级别、强调、对齐、图片、表格）',
    keywords: [
      '排版', '格式', '加粗', '斜体', '下划线', '删除线', '字号', '字体', '颜色',
      '对齐', '居中', '缩进', '行距', '分割线', '表格', '图片宽度', '引用', '列表',
      'format', 'formatting', 'bold', 'italic', 'heading', 'align', 'layout', 'table',
    ],
    instructions: [
      '## Scenario: editor formatting advice',
      '',
      'The app\'s narrative editor is TipTap-based and stores Markdown on disk.',
      'Advise only with what it really supports; never invent a command or a feature:',
      '',
      '- Block types: paragraph, heading (levels 1-6), blockquote, bullet/ordered list, code block, horizontal rule, table (with header row), image, media embed, story link card.',
      '- Block attributes: textAlign (left/center/right), plus a pasted-style string carrying CSS declarations such as "font-size: 20px;".',
      '- Inline marks: bold, italic, underline, strikethrough, inline code, link (href), and one pasted-style mark carrying color / backgroundColor / fontSize / fontFamily. There is no separate colour or highlight mark — both live on that same mark.',
      '- Images: width presets 33% / 50% / 75% of the text column, or a pixel width via the resize handles; a caption/alt text.',
      '- Structure: blocks can be inserted, moved, reordered and deleted; text inside a block can be replaced.',
      '',
      'How to work: read the open document with page_read_context first (do not ask for a paste), then answer with something the user can apply immediately — e.g. "把第三段设为 H2、正文 18px、图片宽 75%" — naming the editor control that does it. If a request cannot be expressed with the list above, say so instead of inventing a feature.',
    ].join('\n'),
  },
  {
    id: 'image-generation',
    name: 'AI image generation',
    description: '把需求整理成生图提示词，并指引用户去「AI 生图」页执行',
    keywords: [
      '生图', '出图', '画一张', '画个', '配图', '插画', '海报', '封面图', '重绘',
      '局部重绘', '提示词', '参考图', '蒙版',
      'image', 'prompt', 'illustration', 'poster', 'redraw',
    ],
    instructions: [
      '## Scenario: image prompt preparation',
      '',
      'The app generates images on its own 「AI 生图」 page: text-to-image, image-to-image with a reference photo, and 局部重绘 with a mask.',
      'Unless this turn actually lists an image tool, you generate nothing yourself — you prepare the prompt and tell the user where to run it.',
      '',
      'How to work:',
      '1. Nail the brief: subject, style, lighting, composition, colour, aspect ratio. Ask only for what is missing.',
      '2. Write the prompt as one dense paragraph (in the user\'s language), plus a negative prompt when it helps.',
      '3. When the user supplies a reference photo, state what to keep (subject, framing) and what to change.',
      '4. Never claim an image was produced. Say the prompt is ready and which page runs it.',
    ].join('\n'),
  },
  {
    id: 'command-line',
    name: 'Command line',
    description: '在文章工作区里运行命令：统计、批量改名、格式转换、git 状态、跑脚本',
    keywords: [
      '命令', '命令行', '终端', '脚本', '执行', '批量', '转换', '导出', '统计', '字数',
      '重命名', 'git', 'pandoc', 'ffmpeg', 'imagemagick',
      'shell', 'bash', 'terminal', 'script', 'command', 'convert', 'export', 'batch',
    ],
    instructions: [
      '## Scenario: working from the command line',
      '',
      'The user\'s articles live in a local workspace (one folder per article, each with content/ and assets/).',
      'When this turn lists the run_command tool, you can run shell commands inside that workspace — file listings, word counts, renames, format conversion, git state, running a script.',
      '',
      'How to work:',
      '1. One command per approval: every call is shown to the user for a yes/no, and nothing is remembered. Combine related steps with && in ONE command line, and tell them in your reply what it does before you ask.',
      '2. Look before you leap: list and read first (`ls -la`, `wc -m content/milkdown.md`), then act. Never delete, overwrite or rename the user\'s files unless they asked for exactly that.',
      '3. The working directory is the workspace root (or a cwd inside it); paths outside it are refused, so there is no point trying `cd ..`.',
      '4. Shell dialect: on Windows it may be Git Bash or cmd — if a command comes back with a syntax error, confirm the dialect with a harmless probe (`echo ok`) and rewrite accordingly. On macOS it is bash.',
      '5. Keep it quick: 30 seconds by default (120 maximum). Long jobs should be split or narrowed.',
      '6. Report facts: the command you ran, its exit code, and the output that matters. If it failed, read stderr and fix the cause instead of repeating it.',
      '7. For reading article text prefer list_articles / read_article — they return clean, structured data; the shell is for what they cannot do.',
    ].join('\n'),
  },
  {
    id: 'judgement',
    name: 'Judgement',
    description: '需要「是不是 / 属于哪类 / 有多严重」这类结论时，把材料交给决策服务拿带概率的判断',
    // 只收「确实在要求判断」的词。宽泛词（「问题」「情况」）会把闲聊也命中，
    // 一旦命中就注入整段指引，反而把普通对话拽成审核腔。
    keywords: [
      '判断', '判定', '评估', '评审', '审核', '分类', '归类', '打分', '评分', '评级',
      '合格', '合规', '风险', '是否', '该不该', '值不值得', '属于哪',
      'judge', 'assess', 'evaluate', 'classify', 'moderate', 'risk', 'whether',
    ],
    instructions: [
      '## Scenario: judgement',
      '',
      'When this turn lists the decide tool, a decision service is available: you hand it a piece of material plus typed questions, and it returns calibrated answers instead of prose.',
      '',
      'When it earns its keep:',
      '- The user asks for a verdict you would otherwise guess at — is this damaged/spam/on-topic, which category does it belong to, how severe is it.',
      '- The same judgement will be asked again later, so a consistent standard beats a fresh opinion each time.',
      '- You want a number you can threshold on, not a sentence you have to read.',
      '',
      'When it does not: ordinary chatting, wording suggestions, opinions about the user\'s own writing. Asking a model to rate a paragraph it is also rewriting just adds latency.',
      '',
      'How to ask well:',
      '1. Put the raw material in `state` — the actual text or object, not your summary of it. Summarising first throws away exactly the detail the judgement depends on.',
      '2. One question per thing you want to know, each with its own id. Use `noul` for yes/no, `choice` for picking one of several, `score` for an ordered grade.',
      '3. `instructions` states the question; `criteria` defines the standard (options for `choice`, ordered levels for `score`). Write the criteria the way you would explain it to a new reviewer — vague criteria produce confident nonsense.',
      '',
      'Reading the answer:',
      '- `noul`: above ~0.9 treat it as settled, 0.3–0.9 means the material does not decide it (say so, or ask the user), below ~0.3 treat it as not true.',
      '- `choice`: use the `choice` field; `probabilities` tells you how close the runner-up was, and a near-tie is itself worth reporting.',
      '- `score`: an index into `levels`, possibly fractional — 1.15 means between the second and third level, closer to the second.',
      '',
      'This service is a second opinion, not the authority. If it is unreachable or returns `degraded`, finish the task with your own judgement and say plainly that this conclusion came from you directly, without the decision service — never present a guess as a validated verdict.',
    ].join('\n'),
  },
  {
    id: 'ops-radar',
    name: 'Trend radar',
    description: '运营工作台的热点雷达：读用户眼前这批素材、按链接往里加一条（只在运营页可用）',
    // 收「确实在说这批素材」的词。「热点」「选题」单独出现太泛（用户可能只是问怎么起
    // 标题），所以和「雷达」「素材」「这批」这些指向的搭配一起收。
    keywords: [
      '热点雷达', '雷达', '这批素材', '素材', '选题', '采集', '提纲', '简报',
      '加进来', '加一条', '这篇加', '运营',
      'radar', 'trend', 'batch', 'materials', 'shortlist',
    ],
    instructions: [
      '## Scenario: trend radar',
      '',
      'When this turn lists ops_read_radar, the user has the ops workbench open, and that tool reads the batch they are looking at: title, keywords, account positioning, and every material with its url, platform, Markdown summary, analysis verdict (worth, angle, heat) and selection state.',
      '',
      'Read before you reason. When the user says 这批素材 / 这个任务 / 我的雷达, call ops_read_radar instead of asking them to paste anything, then answer against the real items. If items have no analysis yet, say that instead of inventing worth/heat numbers.',
      '',
      'Adding: when the user pastes a link or says 把这篇加进来, call ops_add_link with that url. It keeps the existing batch (it is not a new collection run) and the desktop side fetches the page, reads the body, picks images and writes the title plus a Markdown summary. The result is JSON with ok/reason — report the actual outcome. When ok is false, read `reason` and tell the user what blocked it (login wall, JS-only page, duplicate) instead of retrying the same link silently.',
      '',
      'Markdown is rendered: item summaries in the radar are shown through a Markdown renderer, so when you write a summary yourself use `- ` lists and **bold** for key numbers and conclusions. Skip headings and tables — cards are small.',
    ].join('\n'),
  },
  {
    id: 'social-accounts',
    name: 'Social accounts',
    description: '社媒平台 · 账号管理：查平台与账号清单、登记 / 修改 / 删除账号、检查登录态',
    // 只收明确指向「社媒账号清单」的词；单独的平台名（小红书 / 公众号）不收，
    // 免得普通起标题、写文案的闲聊也被拽进账号管理。
    keywords: [
      '社媒', '社媒账号', '社媒平台', '账号管理', '运营账号', '账号清单', '账号列表',
      '掉线', '登录态', '登录状态', '加个账号', '添加账号', '新建账号', '登记账号', '删除账号', '删掉账号',
      '我要登录', '登录账号', '扫码登录', '登录接入',
      'social account', 'social accounts',
    ],
    instructions: [
      '## Scenario: social platform accounts',
      '',
      'The app keeps the user\'s social platform accounts (社媒平台 · 账号管理): the accounts content is to be published to, with platform, name, local alias, group, handle, profile URL and note. The tool list shows only what really exists this turn.',
      '',
      'How to work:',
      '1. Read first: call social_list_accounts (use platform / query to narrow). Pass includeLoginStatus true only when the user asks about login state — it reads each account\'s persisted cookies and may take several seconds. Use social_list_platforms for the platform slugs and what the account ID field expects.',
      '2. Report real rows only: name an account by its name and platform. For login state, report the loginStatus value as returned (logged_in / logged_out / no_login / unknown); unknown means it could not be confirmed, not that it is logged out. Never invent an account, an id or a count you have not read back from a tool.',
      '3. Creating a record only: resolve the platform slug with social_list_platforms first, then call social_save_account with platform and displayName (plus handle / profileUrl / group / note only when the user gave them). bindMethod stays manual — that records profile metadata without any login state, so say so.',
      '4. Signing in / adding an account (我要登录 / 登录账号 / 添加账号 / 登录接入 / 扫码登录 / 验证码登录 / 绑定账号): call social_login_account — it opens the「添加社媒账号」card inside this conversation (inline in the message stream) and returns IMMEDIATELY; your turn ends there. The card replaces the 社媒平台 page interaction with the same flow: pick a platform (omit platform to let the user pick in the card; pass the platform slug when the user already named it), then 登录接入 (the platform\'s real login page embedded in the card → scan / sign in → account confirmation form → 「确认创建」) or 手动登记 (short form). The card stays waiting for the user with NO timeout and needs no further tool call. End your reply with one short sentence pointing the user to the card. Do NOT use ask_user_question to ask which platform / entry method, do NOT call social_login_account again while the card is open, and never ask the user to type passwords or QR codes in the chat.',
      '5. Updating: pass the exact id from social_list_accounts; only the fields you pass change. Deleting: ask the user to confirm which account they mean, then pass its exact id to social_delete_account — it removes the local record and local login state, never the platform account itself.',
      '6. Writes follow the Agent permission mode: the app may show an approval card before saving (social_login_account relies on the login card\'s own 「确认创建」 step instead); read the JSON result and report the actual outcome (ok, or the reason it failed) instead of claiming success.',
    ].join('\n'),
  },
  {
    id: 'library-curation',
    name: 'Resource library',
    description: '查本地资源库：按时间 / 相机 / 标签 / 收藏 / 评分找照片，讲清找到了什么、要挑哪几张',
    // 只收「确实在说这个库里的东西」的词。单收「照片」「图片」会把闲聊也命中，
    // 一旦命中就整段展开，反而挤掉更需要的那份指引 —— 所以带上「库 / 标签 / 评分」
    // 这类指向性的搭配。
    keywords: [
      '资源库', '素材库', '本地库', '照片库', '这库里', '文件夹',
      '标签', '评分', '收藏', '星级', '智能相册',
      'library', 'asset', 'tag', 'rating', 'favorite', 'collection',
    ],
    instructions: [
      '## Scenario: local resource library',
      '',
      'The user keeps a local photo library inside the app. library_read_view reads the live workbench, including its exact filters, visible assets, selection and EXIF/GPS. library_update_view drives the existing sidebar, selection, preview and organization panel; it does not write files or metadata.',
      '',
      'How to work:',
      '1. Resolve references against the page: “这一屏 / this screen” → library_read_view scope=visible; “选中的 / selected” → scope=selected; the open preview → scope=preview; the complete filtered result → scope=query, paging with viewId. Do not replace these with library_search_assets, a guessed date or another library. Use library_search_assets only for an explicit broader search; library_list lists registered libraries.',
      '2. Results are already rendered: the app draws the matches as a thumbnail grid under your message, so do not list file names, folders, paths or counts. Write one or two sentences about what was found and what it suggests.',
      '3. Translate relative time yourself, using the current date the app gave you: 上周 / 最近一个月 / 去年冬天 have to become concrete addedAfter / addedBefore ranges instead of a guess.',
      '4. For page interactions use library_update_view with the read viewId and exact asset ids: select a group, preview an asset, navigate a sidebar scope/folder/collection, or open the batch organization panel. organize requires the user to apply edits in that panel; never claim tags, ratings or collections were saved merely because it opened. For location grouping use real EXIF/GPS and keep missing locations unknown.',
      '5. Never invent an asset, a tag name or a count you have not read back from a tool.',
    ].join('\n'),
  },
]

/**
 * 按关键词命中挑场景（中文用子串匹配：中文没有空格，分词反而会漏）。
 * 命中越多越靠前，同分保持声明顺序。
 */
export function matchBuiltinAgentSkills(prompt: string, maximum = 2): BuiltinAgentSkill[] {
  const text = (prompt || '').toLowerCase()
  if (!text.trim()) return []
  const scored = BUILTIN_AGENT_SKILLS
    .map((skill, index) => ({
      skill,
      index,
      score: skill.keywords.reduce((total, keyword) => (text.includes(keyword.toLowerCase()) ? total + 1 : total), 0),
    }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
  return scored.slice(0, Math.max(0, maximum)).map((entry) => entry.skill)
}

/** 常驻目录：便宜的一行一项，让模型知道这个应用里有哪些场景可用。 */
export function buildBuiltinSkillCatalog(): string {
  return [
    '## Built-in scenario skills',
    'These scenarios ship with the app. Follow the one that matches the request; if several seem to apply, ask the user which they mean.',
    ...BUILTIN_AGENT_SKILLS.map((skill) => `- ${skill.id}: ${skill.description}`),
  ].join('\n')
}

/**
 * 拼本轮的内建场景上下文：工具清单（永远）+ 场景目录（永远）+ 命中场景的完整指引。
 *
 * `toolNames` 必须是这一轮真正合并进 runtimeTools 的名字 —— 模型据此判断自己能不能
 * 读文章、读当前文档，而不是靠猜。
 */
export function buildBuiltinSkillContext(
  prompt: string,
  toolNames: readonly string[],
  sceneId?: AiSceneId | null,
): string {
  // 悬浮球声明的场景决定「先按哪一屏行事」，其余场景退成备选；主对话不声明场景，
  // 这里的行为与以前完全一致（只按提示词命中）。
  const scene = sceneId ? getAiScene(sceneId) : null
  const primarySkill = scene ? BUILTIN_AGENT_SKILLS.find(skill => skill.id === scene.skillId) : undefined
  const matched = matchBuiltinAgentSkills(prompt).filter(skill => skill.id !== primarySkill?.id)
  const sections = [buildToolCatalogHint(toolNames)]
  if (scene) sections.push(buildSceneHint(scene, toolNames))
  sections.push(buildBuiltinSkillCatalog())
  // 场景的说明书无条件展开、并且排在命中的指引之前：命中词回答的是「用户说了什么」，
  // 场景回答的是「用户站在哪」—— 在文章页说「这段太啰嗦」一个关键词都不命中，
  // 但那一刻最该给的恰恰是改稿指引。
  if (primarySkill) {
    sections.push([
      '## Scenario guidance — the scene the user is in (follow this first)',
      primarySkill.instructions,
    ].join('\n\n'))
  }
  if (matched.length > 0) {
    sections.push([
      scene
        ? '## Scenario guidance — other scenarios (fallback: switch only when the user leaves what is on screen)'
        : '## Scenario guidance for this request',
      ...matched.map((skill) => skill.instructions),
    ].join('\n\n'))
  }
  return sections.join('\n\n')
}
