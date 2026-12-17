# 代码地图

按「日志里看到什么 → 去哪看」组织。行号会变，优先按函数名搜。

## 公众号

### 会话与 Web 客户端

`backend-src/services/official/wechat_web.go`

- `CheckAuth` — 拉后台首页、解析 token / user_name / ticket / svr_time
- `PublishDraft` — `operate_appmsg` 建/更新草稿；`BuildWeChatDraftForm` 组表单
- `weChatDraftSaveError` / `ErrWeChatDraftStale` / `IsWeChatDraftStale` — 320002/320003 映射
- `ErrWeChatFreqControl` / `IsWeChatFreqControl` — 200013
- `ListPublished` / `fetchPublishedPage` — 已发表列表
- `ListDraftPage` / `ListDrafts` / `SearchDrafts` / `DraftExists` — 草稿箱分页、标题搜索与检查（`appmsg?action=list&type=77&item_show_type=0`，搜索带 `query`）
- `UploadImageMaterial` — 封面/正文图上传（`filetransfer?action=upload_material`）
- `ListAccountArticles` / `SearchOfficialAccounts` — 后台文章索引/账号搜索

### 发布控制器

`backend-src/app_wechat_web.go`

- `publish` — 只建草稿入口，含请求日志与进度事件
- `publishSession` — `CheckAuth` + 账号一致性
- `createWechatArticleDraft` — 封面上传、正文图片替换、`PublishDraft`
- `CheckWechatDraft` — 新的只读草稿箱检查绑定
- `ListWechatPublishedArticles` / `LoadWechatPublishedArticles`

`backend-src/app_wechat_publish.go`

- `StartWeChatPublish` / `runWeChatPublish` — 完整发表流程、4 分钟超时、取消/超时终态
- `wechatReadProbe` — 调用 `wechat_publish_page.js` 并记录 `publish.probe`
- `wechatWaitPublishPage` — 等待草稿编辑页就绪（30 秒）
- `CancelWeChatPublish` — 用户停止

`backend-src/wechat_publish_page.js`

- `inspectWechatPublication` — 页面探针/点击：发表、群发通知、二次确认、验证二维码
- `sendButton` / `massDialog` / `doubleDialog` / `verifyDialog` / `readQr` — 页面结构识别与二维码读取

### Python 桥

`backend-src/wechat_python.go`

- `callWechatPython` / `runWechatPython` — stdio JSON 桥，`python.start/end` 日志
- `pythonDraftOrPublish` — 账号校验 → profile/publish；`validateWechatAccountIdentity` 开关

`backend-src/runtime/wechat/worker.py`

- `read_profile` — 从首页 HTML 读 token/ticket/账号
- `run` — draft 或 publish 循环；`skipIdentity` 可跳过身份比对
- `host("ready"/"open"/"start"/"confirm"/"observe")` — 与 Go 的 `pythonDraftOrPublish` 协作

### 日志

`backend-src/services/official/wechat_web_log.go`

- `logWechatRequest` / `wechatResponseLog` — 请求开始/结束、ret、errMsg、响应体前 64KB（不写完整 body）

`backend-src/services/core/wechat_log.go`（若存在）

- `WithWeChatTrace` / `LogWeChat` / `ObserveWeChat` — trace 字段、脱敏、按会话写 `wechat.log`

## 渲染层（发布助手）

`renderer/src/lib/article-sync/platform-mounts.ts`

- `PlatformMount` / `PublishRecord`
- `platformMountsOf` / `publishRecordsOf` / `updateDraftMounts` / `updateDraftPublishState`
- `platformPublishedRecord` — 判断当前草稿是否有平台回执
- `markMountManuallyPublished` / `undoMountManuallyPublished`

`renderer/src/components/publish-assistant/PublishAssistantPanel.tsx`

- `publishOne` — 发布主流程（步骤注释在函数开头）
- `prepareWechat` — 校验资料、计算内容 hash、必要时保存/更新草稿
- `wechatPublishPreflight` — 已发布 / 草稿不存在 / 内容不一致检查
- `resetWechatDraftIdentity` — 用户确认后清旧草稿身份，保留发布记录
- `recordPublished` — 写 `publishRecords` 与挂载状态
- `confirmWechatGuard` / `wechatGuardCopy` — 确认弹窗

`renderer/src/components/publish-assistant/PublishPreviewPane.tsx`

- 右上角 `History` 图标 → 当前挂载 + `publishRecords` 历史
- 已发布后的「重新发布（新建草稿）」入口

`renderer/src/components/publish-assistant/PublishDraftCard.tsx`

- 状态徽标、`publishedCount` 提示、重新发布入口

## Electron / 内嵌网页

`electron/main.cjs`

- `platformDebugSend` — Go ↔ `webContents.debugger` 的 CDP 桥
- `resolvePlatformWebContents` — 按 key 找平台 webContents
- `emulsion:pane:register` — 平台 webview 登记（同时通知诊断捕获）
- `emulsion:platform-capture:*` — 诊断捕获 IPC（status/start/stop/export）
- `emulsion:platform-capture:track` — 文章只读 webview 的捕获登记

`electron/platform-capture.cjs`

- `start` / `stop` / `status` / `exportLast` — 捕获会话与导出
- `track` / `attach` — 目标登记与 `Network/Runtime/Log/Page` enable
- `redactUrl` / `redactHeaders` / `redactBody` / `redactJson` — 脱敏
- `handle` — `network.*` / `console` / `exception` / `navigate` 事件落盘

`electron/preload.cjs`

- `window.__EMULSION__.platformCapture` — status/start/stop/export/trackGuest

`renderer/src/pages/OpsAccountPage.tsx`

- 「账号打码」右侧「更多」菜单：开始/停止捕获、导出
- `platform-web:capture` 事件更新捕获状态

`renderer/src/components/webview/ArticleWebPane.tsx`

- 文章只读 webview；`trackGuest` 只登记诊断捕获，不参与平台页签/CDP target

## 小红书 / 其它平台

- `backend-src/app_xhs_draft.go` — CDP 填图文编辑页、保存/发布
- `backend-src/app_xhs_api.go` — 页面签名、图片上传、`web_api/sns/v2/note`
- `backend-src/app_platform_*.go` — 平台登录/刷新/适配器
- `backend-src/platformweb/` — 内嵌平台窗口/捕获/媒体读取

这些平台的请求不进 `wechat.log`，优先用 `platform-web` 捕获。
