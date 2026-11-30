package storage_plugins

import (
	"fmt"
	"strconv"
	"strings"
)

// Node 运行时的信任模型
//
// 旧模型要求随包运行时带一份 Ed25519 签名的 runtime-manifest.json（公钥由 release 的
// -ldflags 注入）。自 0.8.6 起改成「就地解析 + 官方归档 SHA-256 钉死」：
//
//  1. 随包运行时：<exe 目录>/resources/runtimes/node/<platform>/node[.exe]（打包时若准备了就用）；
//  2. 应用自带的 Electron 可执行文件：它把 Node 编在同一个二进制里，带
//     ELECTRON_RUN_AS_NODE=1 启动就是一份完整的 Node（路径由 Electron 主进程经
//     EMULSION_ELECTRON_BINARY 注入）。它跟着应用版本与代码签名走，不需要下载；
//  3. 应用自己下载的官方运行时：<配置目录>/runtimes/node-<版本>/<platform>/node[.exe]，
//     下载时用 nodejs.org 的 SHASUMS256.txt 哈希校验归档；
//  4. 系统 PATH 上的 Node：默认关闭，用户在设置里显式开启后才参与解析。
//
// 版本门槛是 MinimumNodeRuntimeVersion（22.19.0，依赖树 undici / @earendil-works/*
// 声明的下限）。BundledNodeRuntimeVersion（22.23.2）现在只表示「下载哪一份、界面推荐哪一版」，
// 不再要求运行时版本与之完全相等——只要 >= 门槛即可。Electron 那一档同样过这道门槛：
// Electron 33 里的 Node 是 20.18.1，undici v7 在它上面连加载都会失败，所以会被拒掉并
// 继续回落到官方下载；Electron 39 起内置 Node 22.20.0，这一档才会真正命中。
const (
	// nodeRuntimeDownloadBaseURL 是唯一的下载来源：官方发布，不做自建镜像。
	nodeRuntimeDownloadBaseURL = "https://nodejs.org/dist"
)

// nodeRuntimeArchive 描述某个平台下载哪一份官方归档、以及官方公布的哈希。
//
// 哈希取自 https://nodejs.org/dist/v22.23.2/SHASUMS256.txt：归档行给出压缩包哈希，
// 额外的 <dir>/node(.exe) 行给出可执行文件自身的哈希（只有 Windows 发布该行）。
type nodeRuntimeArchive struct {
	Version   string
	FileName  string
	Directory string
	// Executable 是归档内可执行文件相对 Directory 的路径。
	Executable       string
	ArchiveSHA256    string
	ExecutableSHA256 string
}

var nodeRuntimeArchives = map[string]nodeRuntimeArchive{
	"windows-amd64": {
		Version:          "22.23.2",
		FileName:         "node-v22.23.2-win-x64.zip",
		Directory:        "node-v22.23.2-win-x64",
		Executable:       "node.exe",
		ArchiveSHA256:    "1177b4137ba5adaa56354ae40f1080c7450e8ae09cecb47da459d1c52ac99f97",
		ExecutableSHA256: "0d0f5e39f9f3d9587bc19f73eab3c2c9c4903fd02d6dbf9c853dd81b3d95fad4",
	},
	"darwin-amd64": {
		Version:       "22.23.2",
		FileName:      "node-v22.23.2-darwin-x64.tar.gz",
		Directory:     "node-v22.23.2-darwin-x64",
		Executable:    "bin/node",
		ArchiveSHA256: "58e99022c2ff89395576cc7fd4d98cea24bb68081475d5f88b801ee8729fb026",
	},
	"darwin-arm64": {
		Version:       "22.23.2",
		FileName:      "node-v22.23.2-darwin-arm64.tar.gz",
		Directory:     "node-v22.23.2-darwin-arm64",
		Executable:    "bin/node",
		ArchiveSHA256: "61130f394c1630d211dd50aecc4353d379480f36d3ac913cd85dbba1aed585c6",
	},
	"linux-amd64": {
		Version:       "22.23.2",
		FileName:      "node-v22.23.2-linux-x64.tar.gz",
		Directory:     "node-v22.23.2-linux-x64",
		Executable:    "bin/node",
		ArchiveSHA256: "b294a556e639d64338823920e5866c21c02741742d2e1529ee1a225c1ec9252a",
	},
	"linux-arm64": {
		Version:       "22.23.2",
		FileName:      "node-v22.23.2-linux-arm64.tar.gz",
		Directory:     "node-v22.23.2-linux-arm64",
		Executable:    "bin/node",
		ArchiveSHA256: "013b59cfd2819703a6f4a14ab891fc46fc2a4e3f5bcd92de3fb4929b43e35b30",
	},
}

func nodeRuntimeArchiveFor(platform string) (nodeRuntimeArchive, bool) {
	archive, ok := nodeRuntimeArchives[platform]
	return archive, ok
}

// DownloadURL 是官方归档地址（同一版本的所有平台都在同一个 dist 目录下）。
func (a nodeRuntimeArchive) DownloadURL() string {
	return nodeRuntimeDownloadBaseURL + "/v" + a.Version + "/" + a.FileName
}

// parseNodeRuntimeVersion 解析 "v22.23.2" / "22.23.2" / "22.23.2-rc.1" 这样的版本号。
// 只取 major.minor.patch；缺省的部分按 0 处理（"22.23" 视为 22.23.0）。
func parseNodeRuntimeVersion(version string) ([3]int, bool) {
	trimmed := strings.TrimPrefix(strings.TrimSpace(version), "v")
	if index := strings.IndexAny(trimmed, "-+"); index >= 0 {
		trimmed = trimmed[:index]
	}
	parts := strings.Split(strings.TrimSpace(trimmed), ".")
	if len(parts) < 2 {
		return [3]int{}, false
	}
	var parsed [3]int
	for index := 0; index < len(parsed) && index < len(parts); index++ {
		value, err := strconv.Atoi(strings.TrimSpace(parts[index]))
		if err != nil || value < 0 {
			return [3]int{}, false
		}
		parsed[index] = value
	}
	return parsed, true
}

// compareNodeRuntimeVersions 返回 -1 / 0 / 1；任一侧解析失败时按「无法比较」返回 0。
func compareNodeRuntimeVersions(left, right string) int {
	parsedLeft, okLeft := parseNodeRuntimeVersion(left)
	parsedRight, okRight := parseNodeRuntimeVersion(right)
	if !okLeft || !okRight {
		return 0
	}
	for index := range parsedLeft {
		switch {
		case parsedLeft[index] < parsedRight[index]:
			return -1
		case parsedLeft[index] > parsedRight[index]:
			return 1
		}
	}
	return 0
}

func nodeRuntimeVersionAtLeast(version, minimum string) bool {
	return compareNodeRuntimeVersions(version, minimum) >= 0
}

// validateNodeRuntimeVersion 检查运行时版本是否满足最低门槛；label 用于错误文案。
func validateNodeRuntimeVersion(version, label string) error {
	trimmed := strings.TrimSpace(version)
	if trimmed == "" {
		return &PluginError{Code: ErrorRuntimeMissing, Message: fmt.Sprintf("%s无法报告版本号", label)}
	}
	if _, ok := parseNodeRuntimeVersion(trimmed); !ok {
		return &PluginError{Code: ErrorRuntimeMissing, Message: fmt.Sprintf("%s版本号无法识别：%s", label, trimmed)}
	}
	if !nodeRuntimeVersionAtLeast(trimmed, MinimumNodeRuntimeVersion) {
		return &PluginError{
			Code:    ErrorRuntimeMissing,
			Message: fmt.Sprintf("%s版本过低（%s），需要 Node %s 及以上", label, trimmed, MinimumNodeRuntimeVersion),
		}
	}
	return nil
}
