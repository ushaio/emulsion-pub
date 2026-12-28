/**
 * 社媒平台 · 账号管理的 AI 工具（平台清单 / 账号清单 / 保存 / 删除）。
 *
 * 与 `ops.ts` / `article.ts` 一样的「一副定义两副面孔」：
 *
 * - 内建桌面模型：`buildSocialAccountTools()` 把工具塞进工具循环（`editor-ai-local.ts`）；
 * - 外部 CLI / Mastra：同名工具由 Go 侧 desktop MCP server 声明（catalog.json），
 *   `agent-tools/executors/desktop.ts` 在渲染层回答。
 *
 * 写操作（保存 / 删除）都走 `SaveOpsAccount` / `DeleteOpsAccount`，由 Agent 业务权限
 * 闸门统一处理（confirm 档弹审批卡、read-only 拒绝）。工具本身只存人可读的资料，不会
 * 建立登录态 —— 真正的登录 / 添加账号走 `social_login_account`：它在当前 AI 对话里打开
 * 「添加社媒账号」卡片（与社媒平台页「添加账号」同一套流程：选平台 → 登录接入 / 手动登记 →
 * 登录卡片或手动表单），打开后立即返回、不等待登录结果，卡片一直留在对话里等用户操作
 * （没有超时），自带确认环节（注册表 mutation = user-confirmed），只读档仍被拒绝。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'

import {
  CheckOpsAccountLogins,
  DeleteOpsAccount,
  ListOpsAccounts,
  ListOpsPlatforms,
  LogoutPlatformAccount,
  SaveOpsAccount,
} from '@/../bindings/mo-gallery-desktop/app'
import { hasAccountConnectSurface, openAccountConnectCard } from '@/lib/ai-assistant/chat/account-connect'
import { usePlatformWebViews } from '@/store/platform-webviews'
import { OpsPlatformAccount, type OpsPlatformDescriptor } from '@/types/service-models'

/** 工具名：与 Go 侧 MCP 目录（services/mcp/catalog.json）一致。 */
export const SOCIAL_LIST_PLATFORMS_TOOL = 'social_list_platforms'
export const SOCIAL_LIST_ACCOUNTS_TOOL = 'social_list_accounts'
export const SOCIAL_SAVE_ACCOUNT_TOOL = 'social_save_account'
export const SOCIAL_DELETE_ACCOUNT_TOOL = 'social_delete_account'
export const SOCIAL_LOGIN_ACCOUNT_TOOL = 'social_login_account'

const BIND_METHODS = ['manual', 'login', 'oauth'] as const

/** 账号记录里可以保存的绑定方式；不在这三者里的值一律按 manual 处理（与 Go 侧一致）。 */
type BindMethod = typeof BIND_METHODS[number]

export const SOCIAL_LIST_PLATFORMS_DESCRIPTION = [
  'List the social platforms the Emulsion social accounts page (社媒平台 · 账号管理) knows.',
  'Each entry carries the platform slug, display name, how it can be connected (pkce / server / manual) with a short hint, and what to type into the account ID and profile URL fields.',
  'Call this before creating or filtering by a platform so you use the exact slug and ID format. Read-only.',
].join(' ')

export const SOCIAL_LIST_PLATFORMS_INPUT_SCHEMA = {
  type: 'object',
  properties: {},
  additionalProperties: false,
}

export const SOCIAL_LIST_ACCOUNTS_DESCRIPTION = [
  'List the user\'s social platform accounts (社媒平台 · 账号管理): the accounts content is to be published to.',
  'Each account carries id, platform, displayName, customName, group, handle, profileUrl, bindMethod (manual / login / oauth), connected, note, avatarUrl and timestamps. It never includes cookies, tokens or secrets.',
  'Pass platform (slug or Chinese name, e.g. "xiaohongshu" or "小红书") to keep one platform only, and query to filter by name / handle / group / note.',
  'Pass includeLoginStatus true to also check each account\'s live login state (logged_in / logged_out / no_login / unknown) — it reads the account\'s persistent browser partition and opens no window, but may take several seconds per account.',
  'Read-only. Use the returned ids for social_save_account and social_delete_account — never guess an id.',
].join(' ')

export const SOCIAL_LIST_ACCOUNTS_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    platform: {
      type: 'string',
      description: 'Optional platform slug or Chinese name to filter by, e.g. "xiaohongshu" or "小红书". Omit to list every platform.',
    },
    query: {
      type: 'string',
      description: 'Optional keyword matched against the account name, alias, handle, group and note.',
    },
    includeLoginStatus: {
      type: 'boolean',
      description: 'Also check each account\'s live login state (default false). Slower — it reads each account\'s persisted login cookies.',
    },
  },
  additionalProperties: false,
}

export const SOCIAL_SAVE_ACCOUNT_DESCRIPTION = [
  'Create a new social platform account record, or update an existing one (社媒平台 · 账号管理).',
  'Pass id (the exact id from social_list_accounts) to update; omit id to create. On update, only the fields you pass are changed.',
  'platform accepts a slug from social_list_platforms or its Chinese name (required when creating); displayName is the account name (required when creating). customName is a local alias, group a free-form client grouping (e.g. 品牌号 / 矩阵号), handle the platform ID (微信号, 小红书号, UID, @handle), profileUrl the profile page, note a free note.',
  'bindMethod: manual (default; a record only, no login state — use this when the user just wants to register an account here), login or oauth only when the user explicitly says the account already has local login state.',
  'This records profile metadata only: it never stores cookies or tokens and cannot sign an account in. When the user wants to actually log in / bind an account (扫码登录 / 验证码 / 账号密码), use social_login_account instead — it opens the 添加社媒账号 card inside this conversation (same flow as the 社媒平台 page).',
  'Writes the account list, so it follows the Agent permission mode: confirm mode waits for the user\'s approval, read-only refuses. Returns JSON {"ok":true,"account":{...}} or {"ok":false,"reason":"..."} — report the real outcome.',
].join(' ')

export const SOCIAL_SAVE_ACCOUNT_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    id: {
      type: 'string',
      description: 'The exact account id returned by social_list_accounts to update an existing account. Omit to create a new one.',
    },
    platform: {
      type: 'string',
      description: 'Platform slug from social_list_platforms or its Chinese name, e.g. "xiaohongshu" or "小红书". Required when creating; omit on update to keep the current platform.',
    },
    displayName: {
      type: 'string',
      description: 'The account name shown in the list. Required when creating; omit on update to keep it.',
    },
    customName: {
      type: 'string',
      description: 'Optional local alias used only in this app (leave empty to clear).',
    },
    group: {
      type: 'string',
      description: 'Optional client-side group, e.g. 品牌号 / 矩阵号 (leave empty to clear).',
    },
    handle: {
      type: 'string',
      description: 'Optional platform ID: 微信号, 小红书号, UID, @handle (leave empty to clear).',
    },
    profileUrl: {
      type: 'string',
      description: 'Optional profile page URL (leave empty to clear).',
    },
    note: {
      type: 'string',
      description: 'Optional free-form note (leave empty to clear).',
    },
    bindMethod: {
      type: 'string',
      enum: ['manual', 'login', 'oauth'],
      description: 'How the record was added. Defaults to manual for new accounts; omit on update to keep the current value.',
    },
  },
  additionalProperties: false,
}

export const SOCIAL_DELETE_ACCOUNT_DESCRIPTION = [
  'Delete one social platform account record by its exact id (from social_list_accounts).',
  'This removes the account from the user\'s list and clears the local login state / saved credential for it; it does not delete the account on the platform itself.',
  'Confirm with the user which account they mean before calling. Delete operation, so it follows the Agent permission mode: confirm mode waits for approval, read-only refuses.',
  'Returns JSON {"ok":true,"id":...} or {"ok":false,"reason":"..."}.',
].join(' ')

export const SOCIAL_DELETE_ACCOUNT_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    id: {
      type: 'string',
      description: 'The exact account id returned by social_list_accounts. Never guess an id.',
    },
  },
  required: ['id'],
  additionalProperties: false,
}

export const SOCIAL_LOGIN_ACCOUNT_DESCRIPTION = [
  'Open the "添加社媒账号" (add / sign in a social account) card inside this AI conversation. The card is part of the conversation message stream and replaces the 社媒平台 · 账号管理 page interaction for adding an account — the same flow as that page: pick a platform (platform tiles), then pick how to add it (登录接入 sign-in, or 手动登记 manual record), then for sign-in the platform\'s real login page (QR scan / verification code / password) opens right inside the conversation and the same card turns into the account confirmation form (optional custom name / group / note) before the account is created; for manual entry a short form saves a profile record. After it finishes the card stays as a one-line result until the user closes it.',
  'The tool returns IMMEDIATELY after showing the card — the turn ends there, and the card stays in the conversation waiting for the user with NO timeout (do not wait for the login result and do not poll it). Then briefly tell the user to continue in the card (e.g. 「在回复里的卡片中选择平台」).',
  'Call it whenever the user wants to log in to / add / bind a social account (登录账号 / 添加账号 / 登录接入 / 扫码登录 / 验证码登录 / 绑定账号). platform is optional: pass the platform slug from social_list_platforms (or its Chinese name) when the user already named the platform — the card starts at the entry-method step for that platform; omit it to let the user pick the platform in the card.',
  'Do NOT use ask_user_question to ask which platform or which entry method — the card handles all of that. Do NOT call social_login_account a second time for the same request: the card opened for it is still in the conversation. Never ask the user to type passwords or QR codes in the chat. Read-only permission mode refuses; other modes rely on the card\'s own confirmation step.',
  'Returns JSON {"ok":true,"shown":true,"step":"platform"|"method","platform":"..."} — report that the card is shown; do not claim an account was created (the user completes it in the card).',
].join(' ')

export const SOCIAL_LOGIN_ACCOUNT_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    platform: {
      type: 'string',
      description: 'Optional platform slug from social_list_platforms or its Chinese name, e.g. "xiaohongshu" or "小红书". When omitted the card starts by letting the user pick a platform; when given the card starts at the entry-method step (登录接入 / 手动登记) for that platform.',
    },
  },
  additionalProperties: false,
}

/** 注入本轮用户消息尾部的提示：说明工具在手边、以及「只存资料、不能登录」这条边界。 */
export const SOCIAL_ACCOUNT_TOOLS_HINT = [
  'The user\'s social platform accounts (社媒平台 · 账号管理) are available through social_list_platforms, social_list_accounts, social_save_account, social_delete_account and social_login_account.',
  'Call social_list_accounts whenever the request refers to their social accounts (我的账号 / 有哪些号 / 哪个号掉线了) instead of asking them to list anything, and take ids from its result — never guess an id.',
  'social_save_account saves profile records only (no login state). When the user wants to log in to / add / bind a social account (登录账号 / 添加账号 / 扫码登录 / 验证码登录), call social_login_account: it shows the「添加社媒账号」card inside this conversation and returns at once — the card walks the user through the same flow as the 社媒平台 page (选平台 → 登录接入 / 手动登记 → 扫码登录并确认账号 / 填资料保存) and stays there with no timeout. Then end your reply with a short sentence pointing the user to the card. Never use ask_user_question for choosing the platform, and never ask the user to type passwords or QR codes in the chat.',
].join(' ')

function failure(reason: string): string {
  return JSON.stringify({ ok: false, reason })
}

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback
}

/** 平台入参既接受 slug 也接受中文名；匹配不到返回 null。 */
function resolvePlatform(raw: string, platforms: OpsPlatformDescriptor[]): OpsPlatformDescriptor | null {
  const needle = raw.trim().toLowerCase()
  if (!needle) return null
  return platforms.find(platform => platform.slug.toLowerCase() === needle)
    ?? platforms.find(platform => platform.name.trim().toLowerCase() === needle)
    ?? null
}

function platformChoices(platforms: OpsPlatformDescriptor[]): string {
  return platforms.map(platform => `${platform.slug}（${platform.name}）`).join('、')
}

function basePlatform(raw: string | undefined): string {
  return (raw ?? '').split('#')[0] ?? ''
}

/** 工具执行体：平台清单。 */
export async function executeSocialListPlatforms(): Promise<string> {
  try {
    const platforms = (await ListOpsPlatforms()) ?? []
    return JSON.stringify({
      count: platforms.length,
      platforms: platforms.map(platform => ({ ...platform })),
    })
  } catch (cause) {
    return JSON.stringify({ error: errorMessage(cause, '读取社媒平台清单失败') })
  }
}

/** 工具执行体：账号清单（可选按平台/关键词过滤，可选附带登录态检测）。 */
export async function executeSocialListAccounts(args: unknown): Promise<string> {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  const platformInput = typeof value.platform === 'string' ? value.platform.trim() : ''
  const query = typeof value.query === 'string' ? value.query.trim().toLowerCase() : ''
  const includeLoginStatus = value.includeLoginStatus === true
  try {
    const [platforms = [], accounts = []] = await Promise.all([ListOpsPlatforms(), ListOpsAccounts()])
    let platformFilter = ''
    if (platformInput) {
      const resolved = resolvePlatform(platformInput, platforms)
      platformFilter = resolved ? resolved.slug : platformInput.toLowerCase()
      if (!resolved) {
        // 没对上的按其 slug 试一次；一条也筛不到时把可选平台带回去，省得模型反复猜。
        const anyMatch = accounts.some(account => basePlatform(account.platform).toLowerCase() === platformFilter)
        if (!anyMatch) {
          return JSON.stringify({
            error: `未知平台「${platformInput}」。可选平台：${platformChoices(platforms)}。`,
          })
        }
      }
    }

    const platformName = new Map(platforms.map(platform => [platform.slug, platform.name]))
    const matched = accounts.filter((account) => {
      const slug = basePlatform(account.platform).toLowerCase()
      if (platformFilter && slug !== platformFilter) return false
      if (!query) return true
      const haystack = [
        account.displayName,
        account.customName,
        account.handle,
        account.group,
        account.note,
        account.remoteName,
        platformName.get(slug),
      ].filter(Boolean).join(' ').toLowerCase()
      return haystack.includes(query)
    })

    const loginStatuses = new Map<string, { status: string; message?: string; checkedAt?: string }>()
    if (includeLoginStatus) {
      const statuses = (await CheckOpsAccountLogins()) ?? []
      for (const status of statuses) {
        if (!status?.accountId) continue
        loginStatuses.set(status.accountId, {
          status: status.status,
          message: status.message,
          checkedAt: status.checkedAt,
        })
      }
    }

    return JSON.stringify({
      count: matched.length,
      total: accounts.length,
      ...(platformInput ? { platform: platformFilter } : {}),
      ...(query ? { query } : {}),
      accounts: matched.map((account) => {
        const slug = basePlatform(account.platform)
        const status = loginStatuses.get(account.id)
        return {
          ...account,
          platform: slug,
          platformName: platformName.get(slug) ?? slug,
          ...(status ? { loginStatus: status } : {}),
        }
      }),
    })
  } catch (cause) {
    return JSON.stringify({ error: errorMessage(cause, '读取社媒账号列表失败') })
  }
}

/** 工具执行体：新建 / 更新账号记录。返回 JSON 字符串，成功失败都带可读原因。 */
export async function executeSocialSaveAccount(args: unknown): Promise<string> {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  const id = typeof value.id === 'string' ? value.id.trim() : ''
  try {
    const [platforms = [], accounts = []] = await Promise.all([ListOpsPlatforms(), ListOpsAccounts()])
    const existing = id ? accounts.find(account => account.id === id) : undefined
    if (id && !existing) {
      return failure(`没有找到 id 为「${id}」的账号。请先用 social_list_accounts 查准确的 id，不要凭记忆传。`)
    }
    const base: Partial<OpsPlatformAccount> = existing ? { ...existing } : {}

    let platform = typeof value.platform === 'string' ? value.platform.trim() : ''
    if (platform) {
      const descriptor = resolvePlatform(platform, platforms)
      if (!descriptor) {
        return failure(`未知平台「${platform}」。可选平台：${platformChoices(platforms)}。`)
      }
      platform = descriptor.slug
    } else {
      platform = base.platform ?? ''
    }
    if (!platform) {
      return failure(`缺少 platform：新建账号时请传入平台（可用 social_list_platforms 查看，可选：${platformChoices(platforms)}）。`)
    }

    let displayName = base.displayName ?? ''
    if (typeof value.displayName === 'string') {
      displayName = value.displayName.trim()
      if (!displayName) return failure('displayName 不能为空。')
    }
    if (!displayName) {
      return failure('缺少 displayName：请给账号一个名称。')
    }

    // 可选字段：传了字符串就按它覆盖（空串 = 清空），没传就保留原值。
    const pick = (key: 'customName' | 'group' | 'handle' | 'profileUrl' | 'note'): string => {
      const raw = value[key]
      if (typeof raw === 'string') return raw.trim()
      return typeof base[key] === 'string' ? (base[key] as string) : ''
    }
    const customName = pick('customName')
    const group = pick('group')
    const handle = pick('handle')
    const profileUrl = pick('profileUrl')
    const note = pick('note')

    let bindMethod: BindMethod = BIND_METHODS.includes((base.bindMethod ?? '') as BindMethod)
      ? (base.bindMethod as BindMethod)
      : 'manual'
    if (typeof value.bindMethod === 'string' && value.bindMethod.trim()) {
      const next = value.bindMethod.trim().toLowerCase()
      if (!BIND_METHODS.includes(next as BindMethod)) {
        return failure('bindMethod 只能是 manual（手动登记，默认）、login 或 oauth。')
      }
      bindMethod = next as BindMethod
    }

    const saved = await SaveOpsAccount(OpsPlatformAccount.createFrom({
      ...base,
      id,
      platform,
      displayName,
      customName,
      group,
      handle,
      profileUrl,
      note,
      bindMethod,
    }))
    if (!saved) return failure('保存失败：后端没有返回账号记录。')
    return JSON.stringify({ ok: true, account: { ...saved } })
  } catch (cause) {
    return failure(errorMessage(cause, '保存社媒账号失败'))
  }
}

/** 工具执行体：按 id 删除账号记录（同时清本机登录态，与界面的「删除账号」一致）。 */
export async function executeSocialDeleteAccount(args: unknown): Promise<string> {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  const id = typeof value.id === 'string' ? value.id.trim() : ''
  if (!id) return failure('缺少 id：请先用 social_list_accounts 查到要删除的账号 id。')
  try {
    const accounts = (await ListOpsAccounts()) ?? []
    const existing = accounts.find(account => account.id === id)
    if (!existing) {
      return failure(`没有找到 id 为「${id}」的账号。请先用 social_list_accounts 查准确的 id。`)
    }
    const platform = basePlatform(existing.platform) || 'other'
    try {
      // 与界面「删除账号」一致：先清该账号的独立 profile（登录态），失败不阻断删除。
      await LogoutPlatformAccount(platform, id)
    } catch {
      /* 清理失败不阻断删除 */
    }
    usePlatformWebViews.getState().markClosed(`${platform}#${id}`)
    await DeleteOpsAccount(id)
    return JSON.stringify({
      ok: true,
      id,
      deleted: {
        platform,
        name: existing.customName?.trim() || existing.displayName || existing.handle || '',
      },
    })
  } catch (cause) {
    return failure(errorMessage(cause, '删除社媒账号失败'))
  }
}

/**
 * 工具执行体：在 AI 回复里打开「添加社媒账号」卡片（social_login_account）。
 *
 * 它不等待登录结果：打开卡片后立刻返回，模型这一轮到此结束；之后用户在卡片里按「社媒平台」
 * 页同一套流程操作（选平台 → 登录接入 / 手动登记 → 扫码或填资料 → 结果行），卡片一直留在
 * 对话里等用户、没有超时。platform 传了就从「录入方式」开始，没传就由用户在卡片里选平台。
 */
export async function executeSocialLoginAccount(
  args: unknown,
  context: {
    conversationId: string
    anchorMessageId?: string
    toolCallId?: string
  },
): Promise<string> {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  const raw = typeof value.platform === 'string' ? value.platform.trim() : ''
  if (!context.conversationId) {
    return failure('当前没有可用的 AI 对话，账号卡片无处显示。请让用户在 社媒平台 → 账号管理 里手动完成。')
  }
  if (!hasAccountConnectSurface()) {
    return failure('当前界面没有挂载账号接入卡片（可能不在 AI 对话页）。请让用户在 社媒平台 → 账号管理 里手动完成。')
  }
  let platform = ''
  if (raw) {
    try {
      const platforms = (await ListOpsPlatforms()) ?? []
      const descriptor = resolvePlatform(raw, platforms)
      if (!descriptor) {
        return failure(`未知平台「${raw}」。可选平台：${platformChoices(platforms)}。`)
      }
      platform = descriptor.slug
    } catch (cause) {
      return failure(errorMessage(cause, '读取社媒平台清单失败'))
    }
  }

  const card = openAccountConnectCard({
    id: context.toolCallId || `account-connect-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    conversationId: context.conversationId,
    ...(context.anchorMessageId ? { anchorMessageId: context.anchorMessageId } : {}),
    ...(platform ? { platform } : {}),
  })
  return JSON.stringify({
    ok: true,
    shown: true,
    step: card.step,
    ...(platform ? { platform } : {}),
    message: platform
      ? '已在 AI 回复里显示「添加账号」卡片（从录入方式开始）：用户会在卡片里选择「登录接入」或「手动登记」并继续操作。这一轮到此结束——用一句话告诉用户在卡片里继续即可；不要再调用 social_login_account，也不要用 ask_user_question 去问平台或录入方式。'
      : '已在 AI 回复里显示「添加社媒账号」卡片（从选择平台开始）：用户会在卡片里选择平台，再选「登录接入」或「手动登记」并继续操作。这一轮到此结束——用一句话告诉用户在卡片里选平台即可；不要再调用 social_login_account，也不要用 ask_user_question 去问用户选哪个平台。',
  })
}

/**
 * 给内建模型装社媒账号管理工具（与页面无关，始终摆在模型面前）。
 *
 * 真实账号接入（social_login_account）需要知道在哪个对话里显示「添加社媒账号」卡片，以及卡片挂在
 * 哪条助手消息下（anchorMessageId，没有时由宿主挂在消息流末尾），所以没有 conversationId 时不装这条
 * （模型从工具清单里就知道这条路此刻不可走）。
 */
export function buildSocialAccountTools(input?: {
  conversationId?: string
  anchorMessageId?: string
}): Record<string, EditorAiRuntimeTool> {
  const conversationId = input?.conversationId ?? ''
  const anchorMessageId = input?.anchorMessageId ?? ''
  return {
    [SOCIAL_LIST_PLATFORMS_TOOL]: {
      description: SOCIAL_LIST_PLATFORMS_DESCRIPTION,
      inputSchema: SOCIAL_LIST_PLATFORMS_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async () => executeSocialListPlatforms(),
    },
    [SOCIAL_LIST_ACCOUNTS_TOOL]: {
      description: SOCIAL_LIST_ACCOUNTS_DESCRIPTION,
      inputSchema: SOCIAL_LIST_ACCOUNTS_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executeSocialListAccounts(value),
    },
    [SOCIAL_SAVE_ACCOUNT_TOOL]: {
      description: SOCIAL_SAVE_ACCOUNT_DESCRIPTION,
      inputSchema: SOCIAL_SAVE_ACCOUNT_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executeSocialSaveAccount(value),
    },
    [SOCIAL_DELETE_ACCOUNT_TOOL]: {
      description: SOCIAL_DELETE_ACCOUNT_DESCRIPTION,
      inputSchema: SOCIAL_DELETE_ACCOUNT_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executeSocialDeleteAccount(value),
    },
    ...(conversationId
      ? {
          [SOCIAL_LOGIN_ACCOUNT_TOOL]: {
            description: SOCIAL_LOGIN_ACCOUNT_DESCRIPTION,
            inputSchema: SOCIAL_LOGIN_ACCOUNT_INPUT_SCHEMA as unknown as Record<string, unknown>,
            execute: async (value: unknown, context?: { signal?: AbortSignal; toolCallId?: string }) => executeSocialLoginAccount(value, {
              conversationId,
              ...(anchorMessageId ? { anchorMessageId } : {}),
              toolCallId: context?.toolCallId,
            }),
          } satisfies EditorAiRuntimeTool,
        }
      : {}),
  }
}