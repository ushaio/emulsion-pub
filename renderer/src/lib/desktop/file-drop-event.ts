/**
 * 原生文件投放的统一事件契约（Go 侧 `app_file_drop.go` 的 FileDropEvent / fileDropPayload）。
 *
 * 为什么不是 Wails 自带的 `common:WindowFilesDropped`：beta.34 里那条事件只回调 Go 侧
 * `OnWindowEvent` 监听者（`pkg/application/webview_window.go` 的
 * `handleDragAndDropMessage` 从不调用 `dispatchWindowEvent`），JS 的 `Events.On(...)`
 * 收不到；官方 drag-n-drop 示例也是在 Go 里自己 `Emit` 一个自定义事件。桌面端因此
 * 在 Go 侧桥接成 `app:files-dropped`，上传页与本地资源库导入都听这一个。
 *
 * 另一条约束在前端 runtime 里：投放的指针位置必须落在带 `data-file-drop-target` 的
 * 元素内，否则 Go 连消息都不会收到（`handlePlatformFileDrop` 先做
 * `elementFromPoint().closest()`）。
 */
export const FILE_DROP_EVENT = 'app:files-dropped'

/** 事件载荷（字段名沿用 Wails 的 droppedFiles）。 */
export interface FileDropEventPayload {
  droppedFiles?: unknown
  x?: number
  y?: number
}

/** 从事件载荷里取出磁盘路径；非字符串项直接丢掉。 */
export function fileDropPaths(payload: FileDropEventPayload | undefined): string[] {
  return Array.isArray(payload?.droppedFiles)
    ? payload.droppedFiles.filter((path): path is string => typeof path === 'string')
    : []
}

/**
 * 本机 WebView2 是否具备「把投放的文件路径交给 Go」的通道。Windows 上 Wails 依赖
 * `chrome.webview.postMessageWithAdditionalObjects`（WebView2 111+）；没有它时投放会被
 * 静默吞掉、界面看着什么都没发生——调用方要显式提示，而不是等用户去猜。
 */
export function hasNativeFileDropChannel(): boolean {
  const chromium = (window as unknown as {
    chrome?: { webview?: { postMessageWithAdditionalObjects?: unknown } }
  }).chrome
  return typeof chromium?.webview?.postMessageWithAdditionalObjects === 'function'
}
