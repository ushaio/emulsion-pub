# Emulsion Desktop

MO Gallery 桌面管理客户端（Go + Wails v3.1.0 + React/Vite）。从 mo-gallery-web 仓库拆分而来，版本独立演进。

## 开发

依赖 Go 1.26+、Node 24+、pnpm 11+、Task、Wails CLI v3.1.0。

```bash
pnpm install                  # 安装 frontend 与 packages/* 依赖
wails3 dev                    # 本地开发（按 build/config.yml 启动）
wails3 task generate:bindings # 重新生成 Wails v3 bindings
wails3 task build             # 构建当前平台桌面应用
wails3 task package           # 构建并打包当前平台
```

前端单独构建：

```bash
pnpm build                    # frontend 的 tsc + vite build
```

## 结构

- `frontend/` — React/Vite 前端（Wails 前端目录）
- `packages/plugin-sdk` — 存储插件 TypeScript SDK
- `storage_plugins/` — 存储插件运行时（构建时签名打包 Node 运行时）

## MCP 场景

桌面内置三个 MCP 场景，外部 CLI Agent（Claude Code / Codex / opencode）按使用场景各拿一份：

| 场景 | stdio 参数 | 做什么 |
|---|---|---|
| `zine` | `--zine-mcp` | 读当前跨页快照、提交操作批次（校验 → 模拟 → 可撤销改动集） |
| `desktop` | `--desktop-mcp` | 读用户当前打开的文章、按原文定位改写（带差异确认）、联网检索、照片事实、成文落稿 |
| `editor` | `--editor-mcp` | 直接驱动 TipTap 编辑器：实时状态、选区、打字、快捷键、真实工具栏、草稿库 |

三者共用同一台协议机与回环桥（`services/mcp/`），工具执行都落在渲染层。

## 共享包

根目录 `packages/*` 下有 `@mo-gallery/api-client`、`@mo-gallery/ai-agent`、`@mo-gallery/milkdown`、`@mo-gallery/tiptap-editor` 的 workspace 副本（pnpm workspace 成员，以 `workspace:*` 引用），源在 [mo-gallery-shared](https://github.com/ushaio/mo-gallery-shared)。在 shared 仓库运行 `pnpm sync` 即可把改动单向同步到这里的 `packages/*`；请勿直接编辑镜像文件（有漂移检测），更新方式见该仓库 README。

## 发版

版本号需要同时维护在以下位置（必须一致，CI 会逐一校验）：`package.json`（Go 侧 `desktopAppVersion()` 在编译期嵌入它）、`frontend/package.json`、`build/config.yml`、`build/windows/info.json`、`build/windows/installer/wails_tools.nsh`、`build/darwin/Info.plist`。发版说明写在 `RELEASE.md`。本仓库的 GitHub 工作流**全部手动触发**（Actions 页 → Release → Run workflow，分支选 master）：`.github/workflows/release.yml` 出 Windows NSIS 安装包并发版，推送到 master 本身不再自动发版。版本流程参考 mo-gallery-web 仓库的 `mo-release` 约定。
