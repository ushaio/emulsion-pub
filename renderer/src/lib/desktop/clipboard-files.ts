/**
 * 系统剪贴板里「复制的文件」在渲染层的落点。
 *
 * Chromium 只在 `paste` 事件里给出文件本体（`clipboardData.files`），而 Electron 32 起
 * `File.path` 已被移除 —— 要拿磁盘路径只有一条路：主进程侧的 `webUtils.getPathForFile`，
 * 由 preload 以 `__EMULSION__.getPathForFile` 暴露（见 electron/preload.cjs）。
 *
 * 截图、网页里拖出来的 blob 这类**纯内存文件**没有路径，这里返回空串；调用方需要
 * 自己决定是落成临时文件还是提示（详见本地资源库工作台的粘贴处理）。
 *
 * 浏览器预览（非 Electron）没有这个桥，返回空数组 —— 那里本来也没有系统文件剪贴板。
 */
export function pastedFilePaths(event: ClipboardEvent): string[] {
  const resolve = typeof window === 'undefined' ? undefined : window.__EMULSION__?.getPathForFile
  if (!resolve) return []
  const paths: string[] = []
  for (const file of Array.from(event.clipboardData?.files ?? [])) {
    try {
      const path = resolve(file)
      if (path) paths.push(path)
    } catch {
      // 内存文件读不到路径，按「没有路径」处理。
    }
  }
  return paths
}

/** 剪贴板事件真正带来的文件（不含纯文本），`File` 可能是内存文件。 */
export function pastedFiles(event: ClipboardEvent): File[] {
  return Array.from(event.clipboardData?.files ?? [])
}
