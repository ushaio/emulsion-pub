package main

import (
	"context"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/core"
	agent_runtime "mo-gallery-desktop/services/agent_runtime"
)

// DSH sidecar 的自解压接线。
//
// 0.8.13 之前安装器把 DSH 运行时逐个文件写进安装目录（prune 后仍有约 1.27 万个
// 文件、146 MB），安装慢的根源是"每个文件一次 CreateFile + 一次杀软扫描"，而不是
// 字节数本身。现在安装包只带一个 dsh-runtime.tar，由应用首次启动时解到 AppData，
// 并发写盘把逐文件开销摊到多核（实测 4.4 s，原来的目录复制要 60 s 以上）。
//
// 解压放在后台 goroutine，不阻塞 ServiceStartup；Agent 真正要拉起 DSH 时
// agent_runtime 会走同一个单飞入口等待同一次解压结束。
func (a *App) prepareDSHPayload() {
	ctx := a.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	root, err := agent_runtime.EnsureDSHPayloadOnce(ctx, config.ConfigDir(), isDevBuild)
	if err != nil {
		a.Logger.Error(core.LogCategorySystem, "dsh_payload_prepare_failed", "DSH 运行时解压失败，DSH Agent 暂不可用", err.Error())
		return
	}
	if root == "" {
		// 没有随包载荷：开发流程（直接跑 build/bin 里的目录树）或旧安装包。
		return
	}
	a.Logger.Info(core.LogCategorySystem, "dsh_payload_ready", "DSH 运行时已就绪", root)
}
