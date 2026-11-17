package main

import (
	"log"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// FileDropEvent 是前端统一的「原生文件投放」事件名。
//
// 为什么不由 Wails 直接广播：v3 beta.34 的 Go 侧把投放做成
//
//	DOM drop → webview postMessageWithAdditionalObjects("file:drop:x:y")
//	→ Go InitiateFrontendDropProcessing → 回前端 window._wails.handlePlatformFileDrop()
//	→ 前端把 targets/坐标发回 Go（WindowFilesDropped=50）
//	→ handleDragAndDropMessage() 只回调 **Go 侧** OnWindowEvent 监听者，
//	  从不调用 dispatchWindowEvent()，所以 `Events.On('common:WindowFilesDropped')`
//	  在 JS 里永远收不到（见 pkg/application/webview_window.go 的
//	  handleDragAndDropMessage 与 dispatchWindowEvent 的调用点）。
//
// 官方 drag-n-drop / dnd-npm-runtime 两个示例同样是「Go 侧监听 + 自己 Emit 一个
// 自定义事件给前端」，这里照办，并让两个消费方（上传页、本地资源库导入）共用
// 这一个事件名。等到 Wails 自己补上 dispatch 时，本桥接也不会变成重复投递：
// 前端只听 app:files-dropped，不听 common:WindowFilesDropped。
const FileDropEvent = "app:files-dropped"

// fileDropPayload 与前端消费方约定的载荷形状（字段名沿用 Wails 的 droppedFiles）。
type fileDropPayload struct {
	DroppedFiles []string `json:"droppedFiles"`
	X            int      `json:"x"`
	Y            int      `json:"y"`
}

// installFileDropBridge 把原生文件投放转成前端事件。
//
// 只在投放确实落在 `data-file-drop-target` 元素内时 Go 才会收到消息（判定在前端
// runtime 的 handlePlatformFileDrop 里），所以这里不必再筛坐标；但没有投放面时
// 事件根本不会到达，这与「拖了没反应」是两件事——后者见前端投放面的覆盖范围。
func (a *App) installFileDropBridge(window *application.WebviewWindow) {
	if window == nil {
		return
	}
	window.OnWindowEvent(events.Common.WindowFilesDropped, func(event *application.WindowEvent) {
		ctx := event.Context()
		files := ctx.DroppedFiles()
		if len(files) == 0 {
			return
		}
		payload := fileDropPayload{DroppedFiles: files}
		// 坐标用来让前端判断「这次投放落在哪个投放面/哪个文件夹行上」；缺了也不影响
		// 上传页（它的投放面就是整页）。
		if details := ctx.DropTargetDetails(); details != nil {
			payload.X = details.X
			payload.Y = details.Y
		}
		// 开发期留一行日志：用户报「拖进去没反应」时，先看这一行有没有出现——
		// 有 → 问题在前端消费方；没有 → 问题在 WebView2/DOM 那一侧（投放面没命中）。
		if isDevBuild {
			log.Printf("[FileDrop] %d 个文件 @ (%d,%d)", len(files), payload.X, payload.Y)
		}
		a.emitEvent(FileDropEvent, payload)
	})
}
