// Package agent 是本地 Agent 的运行服务层：`/ai/agent/run` 的流式端点
// （agent_http.go）、外部 CLI Agent 的工作区解析、图片暂存与本轮请求组装。底层
// 子进程与常驻服务（外部 CLI、mastra sidecar、事件类型）在 services/agent_runtime。
//
// 依赖方向：agent → core / editorai / agent_runtime。
package agent
