# Emulsion 发布说明

面向用户的版本说明。发布流程（`build/release-metadata.mjs`）从这里读取版本号与正文：
第一条 `## vX.Y.Z` 标题就是发布版本，其下到下一个同级标题之间的内容就是 Release 正文。

> 桌面端发行版本以根 `package.json` 的 `version` 为准，必须与这里的标题一致。

## v0.9.4

- Electron 版首个可分发包：Windows NSIS 安装包、macOS arm64 DMG/ZIP。
- 前端原样复用旧桌面端 React 界面，后端以 Go sidecar 运行。
- macOS 侧社媒平台内嵌网页/发布链路仍是骨架（暂不可用）。
