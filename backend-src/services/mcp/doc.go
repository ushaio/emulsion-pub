// Package mcp 是给外部 CLI Agent（Claude Code / Codex / opencode）的 MCP 协议层：
// zine 场景与 desktop 场景共用同一台 stdio / 回环 HTTP 协议机，差别只在场景说明与工具目录。
//
// 依赖方向：mcp → core。
package mcp
