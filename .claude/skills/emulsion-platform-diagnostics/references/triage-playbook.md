# 排查手册

按现象查。每条先给最可能的根因，再给证据位置和动作。不要在日志不足时硬下结论。

## 公众号

### 1. 存草稿失败：`ret=320002` / `ret=320003`

- **根因**：正在更新一份微信侧已不可改的草稿——常见于已发表、已删除、后台已不认这份 id。`operate_appmsg?sub=update` 返回这两个内部码，`err_msg` 通常为空。
- **证据**：
  - `request.end`：`path=/cgi-bin/operate_appmsg`、`sub=update`、`ret=320002/320003`、`appMsgId` 有值。
  - 本地 `platformMounts.remoteId` 就是那个旧草稿 id；`publishRecords` 可能有同 id 的平台回执。
  - `CheckWechatDraft`（`draft_check`）返回 `exists:false` 时更确定。
- **动作**：不要继续 update。让用户确认后清掉 `remoteId` / `wechatDraftHash`，新建草稿；旧发布记录保留在 `publishRecords`。代码：`wechat_web.go` 的 `weChatDraftSaveError` / `ErrWeChatDraftStale`，发布助手的 `draft-stale` guard。
- **验证**：新一次 `sub=create` 应返回新 `appMsgId`；历史记录仍在预览右上角。

### 2. `ret=200013` / 频率控制

- **根因**：公众号后台接口限频（按会话/IP）。连续刷新、连续建草稿最容易触发。
- **证据**：`request.end.ret=200013`，或 `ErrWeChatFreqControl` 文案。
- **动作**：立刻停止该账号后续请求，等几分钟；不要继续 force refresh。代码：`ErrWeChatFreqControl` / `IsWeChatFreqControl`；已发表列表和文章索引有节流逻辑。

### 3. 发布在扫码阶段被取消

- **证据**：`publish.state state:canceled`，`message:"已停止等待..."`；`python.end` 同时有 `cancellation:"context canceled"`、`error:"公众号 Python 通信中断：EOF"`。
- **根因**：用户点了「停止等待」/关窗，或上层 context 被取消；EOF 是 `exec.CommandContext` 杀 Python 的副作用，不是崩溃。
- **动作**：确认用户是否在取消后又在手机上扫码；若是，去「已发表」列表核对，文章可能已经发出。不要仅凭 canceled 判断没发。

### 4. 扫码二维码不出现 / 一直等

- 看 `publish.probe`：
  - `step:"ready"` 且 `official:false` / `pagePath` 不是 `/cgi-bin/appmsg`：草稿编辑页没打开或登录态失效。检查 `wechatWaitPublishPage`（30 秒）、`Page.navigate` 的 URL、账号登录。
  - `step:"ready"` 且 `publishReady:false`：没识别到「发表」按钮，选择器/页面结构可能改版。看 `wechat_publish_page.js` 的 `sendButton`。
  - `step:"start"` 且 `clicked:false`：按钮存在但点击没生效，或页面在提交前变化。
  - `dialog:"verification"` 但 `qrPresent:false`：验证弹窗出现但二维码没识别到；看 `readQr` 的 `img/canvas` 过滤和 `.preview_qrcode_img`。
  - `dialog:"unknown"`：弹窗结构/文案改版；用 `dialogText` 对照 `wechat_publish_page.js` 的分类。
- **动作**：先用 platform-web 捕获同一时间窗口的页面请求与 console，确认是选择器还是接口问题；再改 `wechat_publish_page.js` 或 `app_wechat_publish.go`。

### 5. 页面返回失败文案

- **证据**：`publish.probe.failure` 或 `notice` 命中「发表失败 / 无发表权限 / 已达到发表上限 / 请先设置封面 / 二维码过期 / 管理员取消」。
- **动作**：按原文处理：补封面/资料、换管理员账号、等额度、重新生成二维码。不要重试同一份已过期的二维码。

### 6. 账号不一致 / 登录失效

- **证据**：
  - `python.end.error` 含 `后台当前账号与所选公众号不一致`；
  - `request.end` 首页 302 到登录页；
  - `校验公众号登录态失败` / `未返回可确认的账号信息`。
- **根因**：持久分区里登录的是另一个号，或 cookie/token 失效。
- **动作**：到「社媒平台」重新登录该账号；确认后台右上角账号。发布流程的身份校验开关在 `wechat_python.go` 的 `validateWechatAccountIdentity`，默认开启。

### 7. 封面 / 正文图片失败

- **证据**：`request.end` path `/cgi-bin/filetransfer`、`action:"upload_material"`、`ret` 非 0；或 `正文第 N 张图片未能保存`。
- **根因**：图片 URL 不可下载（403/404/防盗链）、不是 HTTP(S)、格式/大小不符合微信、素材接口改版。
- **动作**：先在浏览器直接打开图片 URL；看 `wechat_web.go` 的 `UploadImageMaterial` 和 `createWechatArticleDraft` 的正文图逻辑；再用 platform-web 捕获看微信素材接口的响应。

### 8. 草稿箱检查本身失败（`draft_check`）

- **证据**：`operation:"draft_check"` 的 `request.end` 非 0 / 200013 / 解析失败。
- **根因**：登录态失效、限频、`appmsg?action=list&type=77&item_show_type=0` 返回结构变化。
- **动作**：先排除登录与 200013；若结构变化，用 platform-web 捕获或 `ListDraftPage` 的日志确认字段（当前按 `app_msg_info.item[].app_id` 解析；搜索看 `query` + `search_cnt`），再调整 `wechat_web.go`。

### 9. 内容已修改但微信草稿还是旧内容

- **证据**：`platformMounts.wechatDraftHash` 与当前准备发布的 hash 不同；发布助手会弹「文章内容已修改」。
- **根因**：本地文章改过，但还没有重建/更新微信草稿。
- **动作**：用户确认后新建草稿（当前设计不做自动 update）；旧草稿/旧发布记录保留。

## 小红书 / 其它平台

`wechat.log` 只覆盖公众号。其它平台优先用 `platform-web` 捕获 + `app-YYYYMMDD.log`。

- **登录**：看 `platform-web` 是否有 passport / 登录接口失败、console 异常；看 `app_platform_login*.go`。
- **填草稿**：小红书走 CDP 填图文编辑页（`app_xhs_draft.go`），不是开放接口。捕获会记录编辑页的 XHR；若页面选择器变了，`Runtime.evaluate` 结果会失败，日志里看 `publish`/`draft` 相关错误。
- **一键发布**：`app_xhs_api.go` 的签名/上传/发布链路；platform-web 里看 `web_api/sns/v2/note` 等请求的状态和响应。签名或 cookie 失效时通常返回 406 / old channel closed。
- **接口改版**：先用捕获对比「旧版成功请求」和「新版失败请求」的 URL、方法、query/body 字段、响应码；再改对应 Go 的请求体常量或页面脚本。

## 内嵌网页捕获相关

- **`target.unavailable`**：debugger 被 DevTools 占用。关闭该页 DevTools 后重新开始捕获。
- **只有 `capture.start` 没有 `network.*`**：目标在捕获开始后才创建，或页面没有发 XHR；看 `target.attach` 和 `navigate`。
- **没有响应体**：mime 不是 JSON/text/form，或被 32KB/4MB 限制截断；图片/二维码不会记录。
- **账号信息不见**：设计如此；target 用 `t1/t2`，账号名/ID 不落盘，URL 里的 `fakeid`/`__biz` 等已打码。

## 通用原则

- 先确认是「本地状态问题」还是「平台响应问题」：`request.end` 有 ret/status 就是以平台响应为准。
- 不要把 `request.start` 当成功；看对应的 `request.end`。
- 不要把 `python.start` 当成功；看 `python.end.exitCode` 和 `publish.state` 终态。
- 不要用 `scanned:true` 单独判断已扫码：旧版本可能把「需管理员验证通过」误判为已扫码，以 `published` / 发表记录为准。
- 修复时优先改根因，不加静默兜底或自动重试；用户确认后再重建草稿。
