package main

import (
	_ "embed"
	"encoding/json"
	"strings"
)

// desktopVersion 由构建入口（scripts/build-backend.mjs）用
// -ldflags "-X main.desktopVersion=<根 package.json 的 version>" 注入，
// 让后端上报的桌面版本与安装包版本同源。
var desktopVersion string

// 桌面版本以根 package.json 为准
// （发布流程校验它与 RELEASE.md 一致）。下面的嵌入副本只作兜底：直接用
// `go build` / `wails3 dev` 起后端、没走 Electron 构建脚本时，仍能读到一个版本号。
//
//go:embed package.json
var packageMetadata []byte

func desktopAppVersion() string {
	if injected := strings.TrimSpace(desktopVersion); injected != "" {
		return injected
	}
	var metadata struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(packageMetadata, &metadata); err != nil || metadata.Version == "" {
		return "0.0.0"
	}
	return metadata.Version
}
