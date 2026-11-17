//go:build !windows && !darwin

package main

import _ "embed"

// icon 是非发布平台（Linux / FreeBSD 等本地开发构建）的兜底图标，与 Windows
// 共用同一张满幅圆角盘 build/appicon-rounded.png（由 build/make-app-icons.py 生成）。
// 桌面端只发布 Windows 与 macOS，这些平台不再单独维护图标。
//
//go:embed build/appicon-rounded.png
var icon []byte
