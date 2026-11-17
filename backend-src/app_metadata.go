package main

import (
	_ "embed"
	"encoding/json"
)

// 桌面版本以根 package.json 为准
// （发布流程校验它与 RELEASE.md 一致），这里在编译期嵌入并读取。
//
//go:embed package.json
var packageMetadata []byte

func desktopAppVersion() string {
	var metadata struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(packageMetadata, &metadata); err != nil || metadata.Version == "" {
		return "0.0.0"
	}
	return metadata.Version
}
