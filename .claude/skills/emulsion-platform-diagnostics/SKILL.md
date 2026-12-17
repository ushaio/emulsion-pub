---
name: emulsion-platform-diagnostics
description: Diagnose Emulsion social-platform communication failures from app logs — WeChat MP draft/publish (320002/320003/200013), QR verification, Xiaohongshu/Weibo page automation, CDP probe failures, and embedded-web API/parameter changes captured in platform-web JSONL. Use for 公众号/小红书/社媒平台登录、存草稿、发布、扫码验证失败，或平台接口/参数改版后的排查。
---

# Emulsion 社媒平台通信排查

## 何时使用

- 公众号存草稿 / 发表 / 扫码验证失败，或界面状态不对
- 小红书 / 微博 / 其它平台的内嵌网页登录、填草稿、发布异常
- 平台接口或参数疑似改版，需要看内嵌网页实际发了什么
- 已有 `wechat.log` / `platform-web/*.jsonl` / 本地挂载记录，需要给结论

先读日志，再改代码。日志不足时明确说不足，不要猜。

## 证据来源

日志根目录（`app.getPath('userData')/data/logs`）：

- Windows: `%APPDATA%\Emulsion\data\logs\`
- macOS: `~/Library/Application Support/Emulsion/data/logs/`
- Linux: `~/.config/Emulsion/data/logs/`

| 层 | 文件 / 位置 | 内容 |
|---|---|---|
| Go 侧公众号日志 | `wechat.log` | JSONL：HTTP 请求、Python 进程、草稿、发表状态、CDP probe |
| 内嵌网页捕获 | `platform-web/platform-web-*.jsonl` | 手动开启后：Network / console / exception / 导航，已脱敏 |
| 应用日志 | `app-YYYYMMDD.log` | 启动、库扫描、Electron RPC 等 |
| 本地状态 | `data/db/drafts.db` | `LocalDraft.metadataJson` 里的 `platformMounts`、`publishRecords`；已发表文章缓存 |
| 代码 | 见 `references/code-map.md` | Go 客户端、Python worker、CDP 页面脚本、发布助手 |

时间：`wechat.log` 是带时区的 RFC3339（通常 `+08:00`）；`platform-web` 是 UTC ISO（`...Z`）。对时间窗口前先换算。

## 10 分钟排查顺序

1. **定位操作**：按时间、账号、`appMsgId`、`operation` 找出一次完整链路。
2. **扫错误**：
   - `request.end` 的 `ret` 非 `0` / `status` 非 200
   - `python.end` 的 `exitCode` 非 0、`error`、`cancellation`
   - `draft.end` 的 `success:false`
   - `publish.state` 的 `failed` / `canceled` / `timeout`
   - `publish.probe` 的 `failure` / `error` / 异常 `pagePath`
3. **看内嵌网页**（需要时）：在相同时间窗口打开 `platform-web` 文件，按 `requestId` 关联 request → response → body，重点看失败请求、console error、exception。
4. **核对本地状态**：`platformMounts` 的 `status`、`remoteId`、`wechatDraftHash`、`publishedAt`，以及 `publishRecords` 里有没有平台回执。
5. **套用 `references/triage-playbook.md`** 的签名表，给出根因和代码位置。
6. **报告**：症状 → 证据行 → 根因 → 修复点（`file:line`）→ 验证方式。

## 已知失败签名（速查）

| 现象 | 日志签名 | 常见原因 |
|---|---|---|
| 存草稿失败 | `ret=320002` / `ret=320003`，`sub=update` | 原草稿已发表 / 已删除，不能继续 update；需确认后新建草稿 |
| 接口频繁失败 | `ret=200013` / `ErrWeChatFreqControl` | 后台限频；停止连续请求，等几分钟 |
| 发布被取消 | `python.end cancellation:"context canceled"`、`error:"...EOF"` | 用户点了停止 / 关窗；EOF 是杀进程的副作用，不是崩溃 |
| 扫码二维码不出现 | `publish.probe` 的 `pagePath` 不是 `/cgi-bin/appmsg`、`dialog:none`、`publishReady:false` | 草稿编辑页未就绪、选择器改版、登录态失效 |
| 二维码弹窗识别不到 | `publish.probe` 的 `dialog:"unknown"` / `failure` | `wechat_publish_page.js` 的弹窗文案/结构变化 |
| 账号不一致 | `后台当前账号与所选公众号不一致` | 登录态串号；重新登录，或检查身份校验开关 |
| 封面/正文图失败 | `request.end` path `/cgi-bin/filetransfer` 且 `ret` 非 0 | 图片 URL 不可下载、格式/大小不符、素材接口改版 |
| 发表被微信拒绝 | `publish.probe.failure` 命中封面/权限/上限/二维码过期 | 按页面原文修资料或权限 |
| 草稿箱检查失败 | `CheckWechatDraft` / `draft_check` 报错 | `action=list&type=77` 字段变化、登录失效、200013 |

## 使用内嵌网页捕获

入口：社媒平台页「账号打码」右侧「更多」→ **网页诊断捕获**；发布助手页头也有同一个入口。

1. 勾选开始（默认关闭，仅本机记录）。
2. 复现一次问题；不要反复刷真实账号（项目规则：避免触发平台风控）。
3. 取消勾选停止；在提示里点「导出」，或用「导出网页诊断日志」。
4. 用 `scripts/summarize_capture.py` 先看时间线，再把 JSONL 交给 AI。

事件类型：`capture.start`、`target.attach`、`network.request`、`network.response`、`network.body`、`network.failed`、`console`、`exception`、`log`、`navigate`、`capture.stop`。`target` 是 `t1/t2` 编号，映射在 `capture.start`；`requestId` 关联同一请求。

详细字段、脱敏范围和 AI 分析提示词见 `references/capture-workflow.md`。

## 常用命令

在本 skill 目录下运行（`python -I` 避免工作目录里的模块遮蔽）：

```bash
python -I scripts/scan_wechat_log.py "<.../logs/wechat.log>" --errors
python -I scripts/scan_wechat_log.py "<.../logs/wechat.log>" --since "2026-12-06 18:50" --account "<accountId>"
python -I scripts/summarize_capture.py "<.../platform-web/*.jsonl>" --errors
python -I scripts/summarize_capture.py "<.../platform-web/*.jsonl>" --filter "appmsg" --body
```

脚本只读文件，不改日志，不上传。

## 安全边界

- `wechat.log` 不记录 cookie；`platform-web` 会打码 token / ticket / cookie / sessionid / fakeid 等，但请求/响应体仍可能包含文章正文，导出前抽查。
- 不要把原始 cookie、二维码图片、完整响应体贴到外部服务；交给 AI 时只给脱敏后的 JSONL。
- 不做自动兜底重试：320002/320003、内容不一致、草稿不存在都应让用户确认后新建，不静默 update。
- 真实账号测试尽量少；优先用日志和已脱敏捕获定位。

## 输出模板

```
**症状**：...
**证据**：wechat.log 行号/事件 + platform-web requestId（时间、ret、status、pagePath、dialog）
**根因**：...
**修复点**：file:line
**验证**：需要重跑哪一步、看哪个字段/日志
```

## 参考

- `references/log-schema.md` — `wechat.log`、`platform-web` 字段与事件
- `references/triage-playbook.md` — 症状 → 原因 → 代码路径
- `references/code-map.md` — Go / Python / 渲染层 / Electron 关键文件
- `references/capture-workflow.md` — 捕获、导出、脱敏、给 AI 的提示词

## 脚本

- `scripts/scan_wechat_log.py` — 按时间/账号过滤，汇总错误与关键事件
- `scripts/summarize_capture.py` — 按 `requestId` 合并请求/响应/响应体，列出失败与 console 错误
