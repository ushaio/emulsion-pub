//go:build windows

package main

import _ "embed"

// icon 是 Windows 的窗口图标与托盘图标（Wails 用它生成 WM_SETICON 的大/小图标，任务栏
// 按钮、Alt-Tab 与标题栏都读这一份）。
//
// 这里放的是 build/appicon-rounded.png（满幅白底 + 圆角），不是母版 build/appicon.png：
// 后者是四角不透明的方图，直接嵌进来任务栏里就是一块直角白方块。圆角由
// build/make-app-icons.py 生成，改了标志才需要重跑它。
//
//go:embed build/appicon-rounded.png
var icon []byte
