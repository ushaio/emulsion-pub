package main

import "github.com/wailsapp/wails/v3/pkg/application"

// 原生文件对话框的统一封装（Electron 版自包含后端；上游 emulsion-desktop-v3 不含此改动）。
//
// 同一份业务代码既要跑在 Wails 原生壳里，也要跑在 Electron sidecar 里。调用点（13 处）
// 统一是 `a.openFileDialog(&options{...}).PromptForSingleSelection()` 这种链式写法，所以
// 这里把返回值收敛成 desktopFileDialog，两种运行模式共用同一套调用点：
//   - Wails 模式（a.wails != nil）：走 Wails 原生对话框，并挂到当前窗口。
//   - Electron sidecar 模式（a.wails == nil）：把请求经 -electron-callback /dialog 转给
//     Electron 主进程，由它弹系统原生对话框，再把选择结果回传。
type desktopFileDialog struct {
	app      *App
	openOpts *application.OpenFileDialogOptions
	saveOpts *application.SaveFileDialogOptions
}

func (a *App) openFileDialog(options *application.OpenFileDialogOptions) *desktopFileDialog {
	return &desktopFileDialog{app: a, openOpts: options}
}

func (a *App) saveFileDialog(options *application.SaveFileDialogOptions) *desktopFileDialog {
	return &desktopFileDialog{app: a, saveOpts: options}
}

func (d *desktopFileDialog) PromptForSingleSelection() (string, error) {
	if d.saveOpts != nil {
		if d.app.wails != nil {
			dlg := d.app.wails.Dialog.SaveFileWithOptions(d.saveOpts)
			if owner := d.app.wails.Window.Current(); owner != nil {
				dlg.AttachToWindow(owner)
			}
			return dlg.PromptForSingleSelection()
		}
		return d.app.electronSaveFile(d.saveOpts)
	}

	if d.app.wails != nil {
		dlg := d.app.wails.Dialog.OpenFileWithOptions(d.openOpts)
		if owner := d.app.wails.Window.Current(); owner != nil {
			dlg.AttachToWindow(owner)
		}
		return dlg.PromptForSingleSelection()
	}

	paths, err := d.app.electronOpenFile(d.openOpts)
	if err != nil {
		return "", err
	}
	if len(paths) == 0 {
		return "", nil
	}
	return paths[0], nil
}

func (d *desktopFileDialog) PromptForMultipleSelection() ([]string, error) {
	if d.app.wails != nil {
		dlg := d.app.wails.Dialog.OpenFileWithOptions(d.openOpts)
		if owner := d.app.wails.Window.Current(); owner != nil {
			dlg.AttachToWindow(owner)
		}
		return dlg.PromptForMultipleSelection()
	}
	return d.app.electronOpenFile(d.openOpts)
}
