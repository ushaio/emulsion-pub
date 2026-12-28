/**
 * desktop 场景的执行器（当前打开的页面 / 联网 / 决策 / 运营热点雷达 / 照片 / 草稿）。
 *
 * 这些函数原地来自 `lib/ai-assistant/tools/*`——本轮只换「谁来派发」，不重写工具本体。
 * 因此每条执行器必须逐字保留原桥里的分支语义：
 *   - 读不到页面、正文不可编辑时按**失败**回（模型要知道读不到，而不是拿到一句提示当正文）；
 *   - 与页面无关的工具（web_search / decide / ops_* / photos_context）直接给出结构化载荷，
 *     套一层 JSON 只会多一层转义；
 *   - 需要用户确认的工具（page_apply_edit / article_propose_draft）会一直挂着等浮窗，
 *     Go 侧的 `ZineMCPCallTimeout` 是 120s 的上限。
 */
import { registerAgentTools } from '../registry'
import { errorEnvelope } from '../payload'
import { hasArticlePageContext, hasArticlePageWriter } from '@/lib/ai-assistant/page/context'
import {
  PAGE_APPLY_EDIT_TOOL,
  PAGE_READ_CONTEXT_TOOL,
  executePageApplyEdit,
  executePageReadContext,
} from '@/lib/ai-assistant/tools/page'
import { WEB_SEARCH_TOOL, executeWebSearch } from '@/lib/ai-assistant/tools/web-search'
import { DECIDE_TOOL, executeDecide } from '@/lib/ai-assistant/tools/decision'
import {
  OPS_ADD_LINK_TOOL,
  OPS_READ_RADAR_TOOL,
  executeOpsAddLink,
  executeOpsReadRadar,
} from '@/lib/ai-assistant/tools/ops'
import { PHOTOS_CONTEXT_TOOL, executePhotosContext } from '@/lib/ai-assistant/tools/photos'
import { LIBRARY_READ_VIEW_TOOL, LIBRARY_UPDATE_VIEW_TOOL, executeLibraryReadView, executeLibraryUpdateView } from '@/lib/ai-assistant/tools/library-view'
import { ARTICLE_PROPOSE_DRAFT_TOOL, executeArticleProposeDraft } from '@/lib/ai-assistant/tools/article-draft'
import {
  LIST_ARTICLES_TOOL,
  READ_ARTICLE_TOOL,
  executeListArticles,
  executeReadArticle,
} from '@/lib/ai-assistant/tools/article'
import {
  READ_CONVERSATION_TOOL,
  executeReadConversation,
} from '@/lib/ai-assistant/tools/conversation'
import {
  LIBRARY_LIST_TOOL,
  LIBRARY_SEARCH_TOOL,
  executeLibraryList,
  executeLibrarySearchAssets,
} from '@/lib/ai-assistant/tools/library'
import { CURRENT_DATETIME_TOOL, readCurrentDateTime } from '@/lib/ai-assistant/tools/datetime'
import {
  SOCIAL_DELETE_ACCOUNT_TOOL,
  SOCIAL_LIST_ACCOUNTS_TOOL,
  SOCIAL_LIST_PLATFORMS_TOOL,
  SOCIAL_LOGIN_ACCOUNT_TOOL,
  SOCIAL_SAVE_ACCOUNT_TOOL,
  executeSocialDeleteAccount,
  executeSocialListAccounts,
  executeSocialListPlatforms,
  executeSocialLoginAccount,
  executeSocialSaveAccount,
} from '@/lib/ai-assistant/tools/social-accounts'
import { RUN_COMMAND_TOOL, executeRunCommand } from '@/lib/ai-assistant/tools/run-command'
import { USER_QUESTION_TOOL, executeUserQuestion } from '@/lib/ai-assistant/tools/user-question'
import { activeAgentConversationId, hasAgentConversationSurface } from '@/lib/ai-assistant/chat/active-surface'
import { currentAgentTurn, noteImageGenerated } from '@/lib/ai-assistant/chat/current-turn'
import { ensureAiPort } from '@/lib/ai-assistant/chat/utils'
import { GENERATE_IMAGE_TOOL, executeGenerateImage } from '@/lib/ai-assistant/tools/image-generation'
import { useAiConfigStore } from '@/store/ai-config'

/**
 * 桥上这条调用本身有 100 秒上限（Go 侧 `desktopMCPCallTimeout`）。审批与命令要一起装进
 * 这个预算：审批 70 秒、命令最多 25 秒，留几秒给往返与 MCP 收尾。宁可早一点回
 * 「没批准 / 超时」，也别让整次调用先崩成一句 transport error——那样模型什么也学不到。
 * 需要跑更久的命令，就让用户在应用里自己跑，或在回复里给出命令。
 */
const BRIDGE_APPROVAL_TIMEOUT_MS = 70_000
const BRIDGE_INTERACTIVE_TIMEOUT_MS = 85_000
const BRIDGE_COMMAND_MAX_SECONDS = 25

/** 交互式工具要投哪张卡：用户此刻看着的那个对话（见 chat/active-surface.ts）。 */
function bridgeConversationId(): string | null {
  return activeAgentConversationId()
}

/** 界面开着但还没建会话，或干脆没开对话：两种都说清楚，别让模型以为是它参数写错了。 */
function missingSurfaceEnvelope(tool: string): string {
  return errorEnvelope(hasAgentConversationSurface()
    ? `${tool} 需要一张弹在对话里的卡片，但当前对话还没有建立（是一条新对话的空状态）。请直接在正文里说明，或先发一句话把对话建起来再调用。`
    : `${tool} 需要一张弹在对话里的卡片，但应用里现在没有打开任何 AI 对话。请直接在不依赖这个工具的情况下继续，或者让用户打开 AI 对话后再试。`)
}

registerAgentTools('desktop', {
  [LIBRARY_READ_VIEW_TOOL]: async invocation => JSON.stringify(executeLibraryReadView(invocation.arguments ?? {})),
  [LIBRARY_UPDATE_VIEW_TOOL]: async invocation => JSON.stringify(await executeLibraryUpdateView(invocation.arguments ?? {})),
  [PAGE_READ_CONTEXT_TOOL]: async invocation => {
    if (!hasArticlePageContext()) {
      return errorEnvelope('当前应用里没有打开可读的页面（用户可能不在文章编辑页）。')
    }
    return await executePageReadContext(invocation.arguments)
  },

  [PAGE_APPLY_EDIT_TOOL]: async invocation => {
    if (!hasArticlePageWriter()) {
      return errorEnvelope('当前正文不可编辑（用户可能不在文章编辑页，或那是只读视图）。')
    }
    return await executePageApplyEdit(invocation.arguments)
  },

  // 与页面无关：不管用户开着哪一页都能搜。结果是结构化数据，直接回 JSON。
  [WEB_SEARCH_TOOL]: async invocation =>
    JSON.stringify(await executeWebSearch(invocation.arguments)),

  // 概率、选项、等级下标都要按字段取；降级时靠 degraded/note 让模型知道结论未经校验。
  [DECIDE_TOOL]: async invocation => JSON.stringify(await executeDecide(invocation.arguments)),

  // 素材列表本来就是给模型读的，回纯文本即可。
  [OPS_READ_RADAR_TOOL]: async invocation => await executeOpsReadRadar(invocation.arguments),

  // ok/reason 是模型判断「真加进去了还是被抓取挡了」的唯一依据，所以原样回 JSON。
  [OPS_ADD_LINK_TOOL]: async invocation => await executeOpsAddLink(invocation.arguments),

  // 逐张可引用的事实单，纯文本，不套信封。
  [PHOTOS_CONTEXT_TOOL]: async invocation => await executePhotosContext(invocation.arguments),

  // 与 page_apply_edit 同一个等待语义：确认卡要等用户点「存为文章」。conversationId
  // 桥这边拿不到，记空串。
  [ARTICLE_PROPOSE_DRAFT_TOOL]: async invocation =>
    await executeArticleProposeDraft(invocation.arguments, undefined),

  // 以下五条与「打开着哪一页」无关：问的是用户自己有什么（文章、资源库、现在几点）。
  // 它们原先只装在内建模型的循环里，换个后端就消失；挂进目录后三条桥与 Mastra 都能用。
  // 一律回结构化 JSON：模型按字段取（key / bodyOffset / items / date），不是读一段散文。
  [LIST_ARTICLES_TOOL]: async invocation =>
    JSON.stringify(await executeListArticles(invocation.arguments)),

  [READ_ARTICLE_TOOL]: async invocation =>
    JSON.stringify(await executeReadArticle(invocation.arguments)),

  // 按 Session ID 读取本地 editor-ai.db 里的历史会话（只读）：返回会话元数据与分页消息。
  [READ_CONVERSATION_TOOL]: async invocation =>
    JSON.stringify(await executeReadConversation(invocation.arguments)),

  // 输出里的 kind 就是工具名：对话里的缩略图网格按它认这条结果（library-result.ts）。
  [LIBRARY_SEARCH_TOOL]: async invocation =>
    JSON.stringify(await executeLibrarySearchAssets(invocation.arguments)),

  [LIBRARY_LIST_TOOL]: async invocation => JSON.stringify(await executeLibraryList()),

  // 时钟只有一个来源：用户本机。桥这条路仍然由渲染层读，避免 Go 与 Node 各算一份。
  [CURRENT_DATETIME_TOOL]: async () => JSON.stringify(readCurrentDateTime()),

  // 社媒平台 · 账号管理：与页面无关的账号清单。读接口直接回 JSON；写接口（保存 / 删除）
  // 的审批由 Agent 业务权限闸门统一处理（见下方 mutations）。
  [SOCIAL_LIST_PLATFORMS_TOOL]: async () => await executeSocialListPlatforms(),
  [SOCIAL_LIST_ACCOUNTS_TOOL]: async invocation => await executeSocialListAccounts(invocation.arguments),
  [SOCIAL_SAVE_ACCOUNT_TOOL]: async invocation => await executeSocialSaveAccount(invocation.arguments),
  [SOCIAL_DELETE_ACCOUNT_TOOL]: async invocation => await executeSocialDeleteAccount(invocation.arguments),
  // 添加 / 登录社媒账号：在用户此刻看着的对话里打开「添加社媒账号」卡片（与 ask_user_question
  // 同一个 surface 约定）。卡片打开后立即返回（模型这一轮到此结束），用户后续在卡片里完成
  // 选平台 → 登录接入 / 手动登记，卡片一直等用户、没有超时。
  [SOCIAL_LOGIN_ACCOUNT_TOOL]: async invocation => {
    const conversationId = bridgeConversationId()
    if (!conversationId) return missingSurfaceEnvelope(SOCIAL_LOGIN_ACCOUNT_TOOL)
    return await executeSocialLoginAccount(invocation.arguments, {
      conversationId,
      toolCallId: invocation.id,
    })
  },

  // 两条交互式工具：审批条与提问卡都长在对话里，而 MCP 调用不带会话身份。
  // 会话从 active-surface 取（用户此刻看着的那个对话）；没有对话就直接说明，
  // 而不是挂在那里等满 100 秒让整条桥超时。
  [RUN_COMMAND_TOOL]: async invocation => {
    const conversationId = bridgeConversationId()
    if (!conversationId) return missingSurfaceEnvelope(RUN_COMMAND_TOOL)
    return JSON.stringify(await executeRunCommand(
      invocation.arguments,
      { toolCallId: invocation.id },
      conversationId,
      { approvalTimeoutMs: BRIDGE_APPROVAL_TIMEOUT_MS, maxTimeoutSeconds: BRIDGE_COMMAND_MAX_SECONDS },
    ))
  },

  [USER_QUESTION_TOOL]: async invocation => {
    const conversationId = bridgeConversationId()
    if (!conversationId) return missingSurfaceEnvelope(USER_QUESTION_TOOL)
    return JSON.stringify(await executeUserQuestion(
      invocation.arguments,
      { toolCallId: invocation.id },
      conversationId,
      { timeoutMs: BRIDGE_INTERACTIVE_TIMEOUT_MS },
    ))
  },

  // 生图：工具本体与内建循环是同一个（POST /ai/generate，图片作为独立助手消息落库），
  // 差别只在「这一轮算不算生图模式」和「有没有参考图」—— 两件事都在渲染层，见
  // chat/current-turn.ts。Mastra 的 MCP 工具表是静态的，没法按轮次增删工具，
  // 所以不在生图模式时由这里拒绝，而不是让目录里凭空少一条。
  [GENERATE_IMAGE_TOOL]: async invocation => {
    const conversationId = bridgeConversationId()
    if (!conversationId) return missingSurfaceEnvelope(GENERATE_IMAGE_TOOL)
    const turn = currentAgentTurn(conversationId)
    if (!turn?.imageMode) {
      return errorEnvelope(
        '这一轮不是生图模式：用户没有切到生图，聊天里不该突然出图。'
        + '不要在这里画；如果确实需要，告诉他打开输入框上方的生图开关后再说一次。',
      )
    }
    if (turn.imagesGenerated > 0) {
      return errorEnvelope(
        '本轮已经生成过一张图片。每调一次都花用户的钱，不要自己再画第二张；'
        + '如果需要重做或换方案，先说清哪里不对、问一句要不要重来。',
      )
    }
    const port = await ensureAiPort()
    const config = useAiConfigStore.getState().config ?? await useAiConfigStore.getState().refresh()
    const result = await executeGenerateImage(
      invocation.arguments,
      undefined,
      {
        conversationId,
        // 与内建同一个入口：executeGenerateImage 会去掉末尾的 /v1 再拼 /ai/generate。
        endpointBaseURL: port ? `http://127.0.0.1:${port}/v1` : '',
        imageModel: config?.default_image_model?.trim() || undefined,
        // 参考图＝本轮附件（或上一轮附件，槽位问答会把一次生图拆成两轮，见 current-turn）。
        images: turn.images,
        // 槽位门（`PLACE: [optional]`）只有内建循环能算：它手上有 Skill 原文。
        // 桥上这段原文在模型上下文里，只能靠描述约束，所以这里不传 userSlots。
      },
      { succeeded: false },
    )
    if ((result as { status?: string } | null)?.status === 'succeeded') noteImageGenerated(conversationId)
    return JSON.stringify(result)
  },
}, {
  // 这两条要用户当场点确认才落盘：写回正文是字级差异浮窗，存草稿是预览卡。
  [PAGE_APPLY_EDIT_TOOL]: 'user-confirmed',
  [ARTICLE_PROPOSE_DRAFT_TOOL]: 'user-confirmed',
  // 命令执行按「每次都要用户点允许」对待：审批条对 execute 不提供记住。
  [RUN_COMMAND_TOOL]: 'user-confirmed',
  // 添加运营素材会抓取网页、生成摘要并写进当前批次，调用即提交。
  [OPS_ADD_LINK_TOOL]: 'commits-directly',
  // 生图要花钱，且图片以独立消息落库：内建那边是「工具调用即提交」，这里同口径。
  [GENERATE_IMAGE_TOOL]: 'commits-directly',
  // 保存 / 删除社媒账号记录会直接落盘（confirm 档由权限闸门先弹审批卡）。
  [SOCIAL_SAVE_ACCOUNT_TOOL]: 'commits-directly',
  [SOCIAL_DELETE_ACCOUNT_TOOL]: 'commits-directly',
  // 登录卡片本身就是确认环节（用户在卡片里扫码、再点「确认创建」才落库），confirm 档
  // 不再叠第二张卡；只读档仍由权限闸门直接拒绝。
  [SOCIAL_LOGIN_ACCOUNT_TOOL]: 'user-confirmed',
})
