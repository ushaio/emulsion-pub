/**
 * 内置 MCP 工具的中文说明（只用于界面展示）。
 *
 * 内置桥（desktop / zine / editor）的工具清单来自 `services/mcp/*.go`，那里的
 * `Description` 是写给模型看的英文原文，跟着 MCP schema 走，不能为了界面改成中文。
 * 所以界面再配一份中文短句：键是工具名（三个桥之间不重名），值与英文原文同义。
 * 以后新增工具忘了补中文时，`builtinMcpToolSummary` 会回落到英文原文，不会缺行。
 */

const BUILTIN_MCP_TOOL_SUMMARIES: Record<string, string> = {
  // desktop：面向当前打开的文章、影集、照片与联网
  page_read_context: '读取用户在应用里打开的那一页：文章正文、标题与选中内容。',
  page_apply_edit: '把一处修改写回用户当前打开的文章。',
  web_search: '联网搜索，返回若干条结果的标题、链接与摘要。',
  decide: '就一段材料（文本或结构化数据）向决策服务要一个带置信度的判断。',
  ops_read_radar: '读取运营工作台「热点雷达」里用户打开的那一批素材。',
  ops_add_link: '按链接往热点雷达批次里加一条素材。',
  photos_context: '按 id 读取照片的真实拍摄信息：拍摄时间、位置、机型等。',
  article_propose_draft: '把写完的文章存成一篇新的本地草稿。',
  list_articles: '列出用户本地文章工作区里的文章：标题、分类、标签、字数与摘要。',
  read_article: '读取一篇文章的正文与素材；长正文可分段续读。',
  read_conversation: '按 Session ID 读取本地数据库里一条历史 AI 对话的原始消息；长会话可分段续读。',
  library_search_assets: '在用户的本地资源库里检索素材：按时间、关键词、相机、标签筛选。',
  library_list: '列出用户登记过的资源库，以及当前打开的是哪一个。',
  get_current_datetime: '读取用户本机的当前日期、时间、星期与时区。',
  run_command: '在文章工作区里跑一条 shell 命令；每次调用都要用户在审批条上点允许。',
  ask_user_question: '在 AI 回复里内联显示一张提问卡片向用户提问，最多五个问题，等他点选或填完再继续。',
  generate_image: '生成一张图片并作为独立消息放进对话；只在生图模式下生效，每轮最多一张。',
  social_list_platforms: '列出社媒平台清单：slug、名称、接入方式，以及账号 ID / 主页地址的填写格式。',
  social_list_accounts: '列出「社媒平台 · 账号管理」里的账号清单；可按平台或关键词筛选，并可附带检测登录态。',
  social_save_account: '新建或修改一条社媒账号记录（只存资料、不建立登录态；写入前按权限档位确认）。',
  social_delete_account: '按 id 删除一条社媒账号记录，并清掉它在本机的登录态（不删平台上的账号；删除前按权限档位确认）。',
  social_login_account: '真实登录并新增一个社媒账号：在对话内显示登录卡片（平台登录页嵌在卡片里，扫码 / 验证码 / 密码都在卡片中完成），用户确认账号后创建。',

  // editor：写文档时的读写与草稿
  editor_status: '列出应用里当前挂载的编辑器，以及各自的可用能力。',
  editor_open_document: '在编辑器里打开一篇叙事，并等它就绪。',
  editor_get_state: '读取编辑器现状：正文、正文格式与结构化内容。',
  editor_get_format_state: '读取光标处或选区的格式状态：块类型、标题级别、行内样式。',
  editor_set_content: '一次性替换编辑器全文。',
  editor_type_text: '通过编辑器输入通道打字，让 Markdown 输入规则照常生效。',
  editor_press_key: '向编辑器发送一个按键或快捷键。',
  editor_set_selection: '把选区定位到文档里的某个位置。',
  editor_apply_format: '对当前选区执行一条格式命令。',
  editor_list_metrics: '读取每个列表项的文本、层级，以及计算后的字号与字体。',
  draft_get: '按 key 从本地草稿库读取一份草稿。',
  draft_wait_saved: '等到草稿的保存时间晚于给定的基线。',
  draft_restore: '把一份完整的草稿快照写回本地草稿库。',
  editor_compare_draft: '比对编辑器正文与已保存的草稿，给出双方内容与差异。',

  // zine：影集跨页
  zine_read_spread: '读取用户当前打开的影集跨页：页面、槽位、版式与几何。',
  zine_operations_guide: '返回影集编辑器接受的操作说明：类型、必填字段与单位。',
  zine_submit_operations: '为当前跨页提交恰好一批操作。',
}

/**
 * 界面上显示的工具说明：优先中文短句，未收录时回落到工具自身的英文描述。
 *
 * @param tool.name 工具名，例如 `editor_get_state`
 * @param tool.description 从 Go 侧带过来的英文原文，可能为空
 */
export function builtinMcpToolSummary(tool: { name: string; description?: string }): string {
  return BUILTIN_MCP_TOOL_SUMMARIES[tool.name] ?? tool.description ?? ''
}
