/**
 * 公众号「网页会话复用」的前端访问层。
 *
 * 公众号与其它平台完全同构：
 *  - 登录窗口走 `OpenPlatformWindow('wechat_mp', 账号ID)`（platformweb 原生窗口，每个账号独立 profile）；
 *  - 退出走通用的 `LogoutPlatformAccount('wechat_mp', 账号ID)`；
 *  - 这里只剩「按账号读登录态 / 发草稿 / 读草稿箱」三件事，会话与发布都在 Go 侧（app_wechat_web.go）。
 *
 * 前端永远拿不到、也不需要任何 cookie。
 */
import {
  CheckWechatDraft,
  ListWeChatWebAccounts,
  ListWechatDrafts,
  ListWechatPublishedArticles,
  LoadWechatPublishedArticles,
  PublishWeChatWebDraft,
  SearchWechatDrafts,
} from '@/../bindings/mo-gallery-desktop/app'
import { wechatWebPublishInput } from '@/../bindings/mo-gallery-desktop/models'
import type { wechatDraftCheck, wechatDraftPage, wechatWebPublishResult, wechatWebStatus } from '@/../bindings/mo-gallery-desktop/models'

export interface WechatPublishedArticle {
  appMsgId: number
  title: string
  link: string
  cover?: string
  publishedAt: number
  readNum: number
  likeNum: number
}

export type { wechatDraftCheck, wechatDraftPage, wechatWebStatus, wechatWebPublishResult }
export {
  CheckWechatDraft,
  ListWeChatWebAccounts,
  ListWechatDrafts,
  ListWechatPublishedArticles,
  LoadWechatPublishedArticles,
  PublishWeChatWebDraft,
  SearchWechatDrafts,
  wechatWebPublishInput,
}
