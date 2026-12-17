# 日志与状态字段

## 1. `wechat.log`

JSONL，一行一个事件。不是所有事件都带全部字段。

### 公共字段

| 字段 | 说明 |
|---|---|
| `time` | RFC3339，通常带 `+08:00` |
| `sessionId` | 一次操作链路（draft / publish / preview / list_published / draft_check） |
| `accountId` | 公众号账号 id |
| `operation` | `list_published` / `draft` / `publish` / `preview` / `draft_check` |
| `appMsgId` | 草稿 id（有的话） |
| `event` | 事件名 |

### HTTP

`request.start`

| 字段 | 说明 |
|---|---|
| `requestId` | Go 侧自增请求号 |
| `method` / `path` | 请求方法与路径 |
| `sub` | 微信接口子操作，如 `update` / `create` / `list` |
| `action` | 部分接口的 action，如 `upload_material` |

`request.end`

| 字段 | 说明 |
|---|---|
| `status` | 上游 HTTP 状态 |
| `durationMs` | 耗时 |
| `responseBytes` | 响应字节数 |
| `bodyTruncated` | 是否只记录了前 64KB |
| `ret` | 微信返回码（`base_resp.ret` 或顶层 `ret`） |
| `errMsg` / `apiMessage` | 微信错误文案，可能为空 |
| `X-Wechat-Upstream-Status` | 账号网页代理看到的微信原始状态，如 302 |
| `X-Wechat-Redirect-Path` | 被重定向到的路径，如 `/cgi-bin/home` |
| `error` | 请求层错误 |

注意：`request.start/end` 的 `requestId` 是 **Go 侧**编号；`platform-web` 的 `requestId` 是 **CDP** 编号，两者不能直接 join，按时间 + URL 对齐。

### Python 桥

`python.start` / `python.end`

| 字段 | 说明 |
|---|---|
| `mode` | `profile`（读账号首页）/ `draft` / `publish` |
| `phase` | 结束阶段：`done` / `error` / `read` / 某个 action |
| `exitCode` | 0 成功；1 失败 |
| `durationMs` | 进程耗时 |
| `error` | 失败原因；取消时可能是 `公众号 Python 通信中断：EOF` |
| `cancellation` | `context canceled` 表示上层主动取消（用户停止 / 关窗） |
| `stderr` | 最多 8KB |

### 草稿

| 事件 | 关键字段 |
|---|---|
| `draft.start` | `appMsgId`（更新已有草稿时） |
| `draft.progress` | `stage`、`message`（封面 / 正文第 N 张图 / 保存到草稿箱） |
| `draft.ready` | 新建或确认后的 `appMsgId` |
| `draft.end` | `success`、`error` |

### 发表

| 事件 | 关键字段 |
|---|---|
| `publish.start` | `groupSend`（是否群发）、`preview` |
| `publish.state` | `state`、`stage`、`message`、`qrPresent` |
| `publish.probe` | 页面 DOM 快照，见下表 |
| `publish.rejected` | 同一账号已有发布任务时 |

`publish.state.state`：

- `draft_created` 已建/已有草稿，准备提交
- `publishing` 已点发表，等待确认
- `scanning` 需要扫码
- `published` 成功
- `failed` / `canceled` / `timeout` 终态

`publish.probe`：

| 字段 | 说明 |
|---|---|
| `step` | `ready`（等页面）/ `start`（点发表）/ `confirm` / `observe` |
| `official` | 当前页面是否 mp.weixin.qq.com 的 appmsg 页 |
| `pagePath` | 当前路径，正常应为 `/cgi-bin/appmsg` |
| `publishReady` | 是否识别到「发表」按钮 |
| `dialog` | `none` / `group_send` / `double_confirm` / `verification` / `unknown` |
| `dialogText` | 弹窗可见文字（截断） |
| `action` | 本次 probe 实际点了什么：`Send` / `MassSend` / `Continue` / `GroupSendOff` 等 |
| `clicked` | 本轮是否点击了按钮 |
| `scanned` | 微信验证弹窗是否显示已扫码（注意旧版本误报） |
| `qrPresent` | 是否识别到二维码 |
| `published` | 页面是否出现发表成功提示 |
| `failure` | 页面上的失败文案（封面、权限、上限、二维码过期等） |
| `notice` | toast / alert 文本 |
| `suppressed` | 与上一条相同的 probe 被折叠的次数 |

### 返回码

| ret | 含义 | 处理 |
|---|---|---|
| `0` | 成功 | — |
| `200013` | 频率控制 | 立即停止后续请求，等几分钟；`ErrWeChatFreqControl` |
| `320002` / `320003` | 更新原草稿被拒（常见于已发表/已删除/不可再改） | `ErrWeChatDraftStale`；用户确认后新建草稿，不继续 update |
| 其它 | 微信原始错误 | 按 `errMsg` 和接口上下文判断 |

`wechat_web.go` 的 `weChatDraftSaveError` 只把 **更新已有草稿**（`appMsgID != ""`）的 320002/320003 视为失效；新建草稿遇到它们是普通失败。

## 2. `platform-web/*.jsonl`

内嵌平台网页的诊断捕获，默认关闭。所有事件带 `at`（UTC ISO）和 `type`。

| type | 字段 |
|---|---|
| `capture.start` | `appVersion`、`platform`、`startedAt`、`targets: [{target, platform, kind, url}]` |
| `target.attach` | `target`、`platform`、`kind`、`url` |
| `target.unavailable` | `target`、`reason`（如 debugger 被 DevTools 占用） |
| `network.request` | `target`、`requestId`、`frameId`、`url`、`method`、`resourceType`、`headers`、`postData` |
| `network.response` | `target`、`requestId`、`status`、`mimeType`、`fromCache`、`headers` |
| `network.body` | `target`、`requestId`、`mimeType`、`body` |
| `network.failed` | `target`、`requestId`、`errorText`、`canceled` |
| `console` | `target`、`level`、`text`、`url` |
| `exception` | `target`、`text`、`url`、`line` |
| `log` | `target`、`level`、`source`、`text`、`url` |
| `navigate` | `target`、`url`、`name` |
| `navigate.in-page` | `target`、`url` |
| `capture.error` | `target`、`method`、`message` |
| `capture.truncated` | `bytes`（达到 20MB） |
| `capture.stop` | `reason`、`durationMs`、`bytes`、`events` |

`target` 是 `t1` / `t2` 编号，真实账号不会写入日志；平台名在 `platform` 字段。`capture.start` 只列出开始捕获时已存在的目标；之后出现的目标看各自的 `target.attach`。

请求 / 响应 / 响应体用 `requestId` 关联。请求体最多 16KB，响应体最多 32KB，超过截断并标记 `[truncated]`。

## 3. 本地状态

`data/db/drafts.db` → `LocalDraft` 行：

- `metadataJson` 是 JSON 文本，含：
  - `platformMounts[]`：`platform`、`accountHandle`、`status`、`remoteId`（草稿 id / 小红书 note URL）、`wechatDraftHash`（微信内容 hash）、`publishedAt`、`publishedSource`、`message`、`wechatFields`
  - `publishRecords[]`：`platform`、`accountHandle`、`accountName`、`title`、`publishedAt`、`source`（`platform` / `manual`）、`draftId`、`publishedAppMsgId`、`link`
- `WechatPublishedArticle` 表：已发表文章缓存（`appMsgId`、`title`、`link`、`publishedAt`、`cover`）。

`status`：`mounted` 待发布、`draft` / `awaiting_confirm` / `manual` 待确认、`published` 已发布、`failed` 失败。

判读：

- `platformMounts.remoteId` 指向的草稿可能已不存在——用 `CheckWechatDraft` 或微信后台确认。
- `publishRecords` 里 `source:platform` 才代表 Emulsion 扫码发布回执；`source:manual` 是用户手点「已发布」。
- `publishRecords` 是历史；重新发布不会删除。当前挂载被重置后，旧记录仍在。
