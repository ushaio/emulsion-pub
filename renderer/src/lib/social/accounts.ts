import { ListOpsAccounts } from '@/../bindings/mo-gallery-desktop/app'
import { ListWeChatWebAccounts } from '@/lib/wechat-web'
import type { MountPlatform } from '@/lib/article-sync/platform-mounts'

interface AccountNames {
  customName?: string
  displayName?: string
  handle?: string
}

/** 仅用于客户端展示；平台资料和对外内容不使用本地自定义名称。 */
export function socialAccountName(account: AccountNames | null | undefined, fallback = ''): string {
  return account?.customName?.trim() || account?.displayName?.trim() || account?.handle?.trim() || fallback
}

/** 一次「账号登录状态检测」的结果（对应 Go 侧 CheckOpsAccountLogins）。 */
export interface OpsAccountLoginStatus {
  accountId: string
  platform: string
  /** logged_in | logged_out | no_login | unknown */
  status: 'logged_in' | 'logged_out' | 'no_login' | 'unknown' | string
  message?: string
  checkedAt?: string
}

export interface PublishAccountOption {
  platform: MountPlatform
  accountId: string
  accountHandle: string
  name: string
  /** 平台内容预览使用真实平台名称，不能用客户端别名冒充。 */
  socialName: string
  avatarUrl?: string
  ready: boolean
}

/** 发布助手与挂载选择共用账号名、平台原名、会话可用性的合并口径。 */
export async function loadPublishAccounts(): Promise<PublishAccountOption[]> {
  const [opsResult, wechatResult] = await Promise.allSettled([ListOpsAccounts(), ListWeChatWebAccounts()])
  const accounts = opsResult.status === 'fulfilled' ? opsResult.value ?? [] : []
  const wechat = wechatResult.status === 'fulfilled' ? wechatResult.value ?? [] : []
  const result: PublishAccountOption[] = wechat.map((item) => {
    const account = accounts.find((entry) => entry.platform === 'wechat_mp' && entry.id === item.accountId)
    const socialName = account?.displayName || item.nickName || item.userName || '公众号账号'
    return {
      platform: 'wechat_mp', accountId: item.accountId, accountHandle: item.userName?.trim() ?? '',
      name: socialAccountName(account, socialName), socialName,
      avatarUrl: item.avatarUrl || account?.avatarUrl || undefined,
      ready: Boolean(item.bound && item.userName?.trim()),
    }
  })
  for (const account of accounts) {
    if (account.platform !== 'xiaohongshu') continue
    const socialName = account.displayName || account.handle || '小红书账号'
    result.push({
      platform: 'xiaohongshu', accountId: account.id, accountHandle: account.handle?.trim() ?? '',
      name: socialAccountName(account, socialName), socialName,
      avatarUrl: account.avatarUrl || undefined, ready: Boolean(account.handle?.trim()),
    })
  }
  return result
}
