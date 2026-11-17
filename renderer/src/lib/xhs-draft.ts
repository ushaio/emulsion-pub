/**
 * 小红书的「填入草稿」入口（与 `lib/wechat-web.ts` 对称，一个平台一个文件）。
 *
 * 公众号能直接调接口建草稿，小红书没有开放接口：真正的工作在 Go 侧
 * （`app_xhs_draft.go`）—— 在该账号自己的 WebView2 实例上用 CDP 打开图文发布页、
 * 传图、填标题与正文、点「暂存离开」。前端只负责把「要发的那一篇」交过去，
 * 再按返回结果写挂载状态；**不碰文件系统、不碰 cookie**。
 *
 * 图片传草稿里的文章素材地址或 HTTP(S) 图片：Go 侧先直读原文件或下载到文章工作区
 * `.tmp`，准备好 `<input type=file>` 所需的路径后才开窗口，结束清理下载文件。
 */
import { ProbeXhsApi, PublishXhsDraft, PublishXhsNoteViaApi } from '@/../bindings/mo-gallery-desktop/app'
import { xhsDraftInput } from '@/../bindings/mo-gallery-desktop/models'
import type { xhsApiProbe, xhsDraftResult } from '@/../bindings/mo-gallery-desktop/models'

export type { xhsDraftResult, xhsApiProbe }
export { PublishXhsDraft, PublishXhsNoteViaApi, ProbeXhsApi, xhsDraftInput }

/** 一次「填入草稿」的入参（与 Go 侧 `xhsDraftInput` 一一对应）。 */
export interface XhsDraftPayload {
  title: string
  body: string
  /** 草稿里的文章素材或 HTTP(S) 图片地址，按正文出现顺序。 */
  images: string[]
}
