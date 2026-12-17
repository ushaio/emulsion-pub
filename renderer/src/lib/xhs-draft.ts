/**
 * 小红书的「填入草稿」入口（与 `lib/wechat-web.ts` 对称，一个平台一个文件）。
 *
 * 公众号能直接调接口建草稿，小红书没有开放接口：真正的工作在 Go 侧
 * （`app_xhs_draft.go`）—— 在该账号自己的 WebView2 实例上用 CDP 打开图文发布页、
 * 传图、填标题与正文、点「暂存离开」。前端只负责把「要发的那一篇」交过去，
 * 再按返回结果写挂载状态；**不碰文件系统、不碰 cookie**。
 *
 * 发布资料（话题 / 地点 / 合集 / 活动）的只读选项也走 Go 侧：借账号页面里的
 * 签名函数调创作平台接口（`app_xhs_read.go`），cookie 同样不出本机。
 */
import {
  ListXhsActivities,
  ListXhsCollections,
  ListXhsPostedNotes,
  ListXhsTopics,
  ProbeXhsApi,
  PublishXhsDraft,
  PublishXhsNoteViaApi,
  SearchXhsPoi,
} from '@/../bindings/mo-gallery-desktop/app'
import { xhsDraftInput } from '@/../bindings/mo-gallery-desktop/models'
import type {
  xhsActivityOption,
  xhsApiProbe,
  xhsCollectionOption,
  xhsDraftResult,
  xhsPoiOption,
  xhsPostedNote,
  xhsTopicOption,
} from '@/../bindings/mo-gallery-desktop/models'

export type {
  xhsActivityOption,
  xhsApiProbe,
  xhsCollectionOption,
  xhsDraftResult,
  xhsPoiOption,
  xhsPostedNote,
  xhsTopicOption,
}
export {
  ListXhsActivities,
  ListXhsCollections,
  ListXhsPostedNotes,
  ListXhsTopics,
  ProbeXhsApi,
  PublishXhsDraft,
  PublishXhsNoteViaApi,
  SearchXhsPoi,
  xhsDraftInput,
}

/** 一次「填入草稿」的入参（与 Go 侧 `xhsDraftInput` 一一对应）。 */
export interface XhsDraftPayload {
  title: string
  body: string
  /** 草稿里的文章素材或 HTTP(S) 图片地址，按正文出现顺序。 */
  images: string[]
}
