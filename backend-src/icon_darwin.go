//go:build darwin

package main

import _ "embed"

// icon 是 macOS 的应用图标与托盘图标。Wails 会用它在启动时调
// NSApplication.setApplicationIconImage —— 这会**盖掉** bundle 里由 icons.icns 提供的
// Dock 图标，所以嵌入的必须是符合 Apple 图标网格的那一张：build/darwin/appicon-macos.png
// （1024²、四周 100 透明留白 + 824² 白色圆角盘 + 放大居中的标志），而不是满幅方图母版
// build/appicon.png —— 否则 Dock 里就是一块铺满画布的白方块。
//
// 两个文件都由 build/make-app-icons.py 生成，改了标志才需要重跑它。
//
//go:embed build/darwin/appicon-macos.png
var icon []byte
