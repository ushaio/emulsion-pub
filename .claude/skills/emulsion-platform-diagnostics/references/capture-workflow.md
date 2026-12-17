# 内嵌网页捕获流程

## 开启与导出

1. 打开「社媒平台」页（账户页签），在「账号打码」右侧点「更多」。
2. 勾选 **网页诊断捕获**。发布助手页头也有同一个入口。
3. 复现问题；捕获会覆盖所有已打开/之后打开的内嵌平台网页：平台 pane、登录页、平台窗口、公众号发布隐藏页、文章只读页。
4. 取消勾选停止。提示里的「导出」或菜单里的「导出网页诊断日志」会打开系统保存对话框。
5. 文件也保留在 `data/logs/platform-web/platform-web-*.jsonl`，可直接给 AI。

默认关闭；捕获期间按钮有红点。单次上限 20MB，达到后自动停止。

## 事件怎么读

- `capture.start`：应用版本、开始时间、当时的目标列表（`target` 编号 → 平台/类型/URL）。
- `target.attach`：捕获开始后才出现的目标；`target.unavailable` 表示 debugger 被占用（通常是该页 DevTools 开着）。
- `network.request` → `network.response` → `network.body`：按同一个 `requestId` 关联。`method`、`url`、`headers`、`postData` 看请求；`status`、`mimeType`、`headers` 看响应；`body` 是脱敏截断后的响应体。
- `network.failed`：请求失败/取消。
- `console` / `exception` / `log`：页面报错和浏览器日志。
- `navigate` / `navigate.in-page`：页面跳转。
- `capture.stop`：结束原因、耗时、事件数。

`target` 是 `t1/t2` 编号；账号名/ID 不落盘。`at` 是 UTC；与 `wechat.log` 的 `+08:00` 对照时先换算。

## 适合看什么

- **接口参数改版**：同一路径的请求体字段新增/改名/类型变化；`network.body` 里的错误结构变化。
- **接口失败**：非 2xx、业务错误码、空响应；配合 `console`/`exception`。
- **页面逻辑变化**：点「发表」后没有预期的 XHR；弹窗/验证接口没出现；轮询接口一直失败。
- **登录/风控**：passport、验证码、风控挑战接口；页面跳转到登录/验证页。
- **小红书**：`web_api/sns/v2/note` 等请求的签名/上传/发布响应；406、old channel closed 等。

## 脱敏范围

已打码（不落原文）：

- URL 与请求/响应头里的 `Cookie` / `Set-Cookie` / `Authorization` / Bearer
- `token` / `access_token` / `refresh_token` / `ticket` / `pass_ticket`
- `sessionid` / `session_id` / `slave_sid` / `slave_user` / `uin` / `wxuin`
- `key` / `sign` / `signature` / `secret` / `password` / `csrf` / `xsrf`
- `fakeid` / `__biz`；小红书 `x-s` / `x-t` / `x-s-common`
- `data:image/...` 内联图片

不记录：图片/视频/二维码等二进制响应体；`text/css`、JS bundle、event-stream。

仍可能包含：文章正文、标题、评论、页面 HTML 文本。导出给外部 AI 前抽查；不要把原始 cookie 或二维码图片贴出去。

## 给 AI 的分析提示词（可直接复用）

```
这是 Emulsion 的内嵌平台网页诊断捕获（JSONL，已脱敏）。每行一个事件：
network.request / network.response / network.body 用 requestId 关联；
target 是 t1/t2 编号，映射在 capture.start；at 是 UTC。

背景：操作是 <登录 / 存草稿 / 发表 / 扫码 / 小红书填草稿>，平台是 <公众号 / 小红书 / ...>，
时间窗口是 <本地时间，+08:00>，症状是 <错误文案 / 哪一步没反应>。

请：
1) 按 requestId 还原关键请求的方法、URL、请求体字段、状态、响应体错误；
2) 找出与平台旧行为不一致的字段（新增/改名/缺失/类型变化）；
3) 关联 console/exception，判断是接口问题还是页面脚本/选择器问题；
4) 只基于日志给结论，标注证据行；信息不足时列出还缺哪一条。
```

## 与 wechat.log 对照

- `wechat.log` 记录 Go 侧调用：`operate_appmsg`、`filetransfer`、`appmsgpublish`、首页/草稿箱等。
- `platform-web` 记录页面自己发的请求：编辑器、发表确认、验证、轮询、登录。
- 两者 `requestId` 不同，按**时间 + URL** 对齐；同一操作通常先看到 Go 请求，再看到页面请求（或反过来）。
- 公众号发表失败时，两边一起看：Go 侧看 ret/status，页面侧看弹窗/验证/控制台。
