/**
 * 公众号「发表」的前端访问层（比 `wechat-web.ts` 多一层：发起 → 扫码 → 结果）。
 *
 * 旧版只会「建草稿」；真正发表要在网页里点「发表」并扫码确认。现在 Go 侧把整段做成会话
 * （`app_wechat_publish.go`）：`StartWeChatPublish` 建草稿 → 打开后台 → 点发表 → 把平台弹出的
 * 二维码取出来经 `wechat:publish` 事件推给前端弹窗。前端只负责把要发的一篇交过去、把二维码
 * 显示出来，**不碰 cookie、不碰文件系统**。
 */
import {
  CancelWeChatPublish,
  GetWeChatPublishState,
  StartWeChatPublish,
} from '@/../bindings/mo-gallery-desktop/app'
import type { wechatPublishSnapshot } from '@/../bindings/mo-gallery-desktop/models'

export type { wechatPublishSnapshot }
export { CancelWeChatPublish, GetWeChatPublishState, StartWeChatPublish }
