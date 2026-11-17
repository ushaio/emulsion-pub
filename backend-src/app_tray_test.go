package main

import "testing"

// resetTray 把包级托盘复位，避免用例之间互相影响。
func resetTray(t *testing.T) {
	t.Helper()
	previous := appTray
	appTray = nil
	t.Cleanup(func() { appTray = previous })
}

// 只有英文单独一套文案，其余语言（含空值与未知值）都走中文 —— 应用的主语言。
func TestTrayLabelsForLanguage(t *testing.T) {
	english := trayLabelsFor("en")
	if english.show != "Show Emulsion" || english.quit != "Quit Emulsion" {
		t.Fatalf("英文托盘文案不对: %+v", english)
	}

	for _, language := range []string{"", "zh", "zh-CN", "fr"} {
		labels := trayLabelsFor(language)
		if labels.show != "显示主窗口" || labels.quit != "退出程序" {
			t.Fatalf("语言 %q 应回落到中文托盘文案，得到: %+v", language, labels)
		}
	}
}

// 托盘还没建起来时（例如初始化失败）这几个入口都不能 panic。
func TestTrayEntriesWithoutTrayDoNotPanic(t *testing.T) {
	resetTray(t)

	app := &App{}
	app.showMainWindow()
	app.HideToTray()
	app.SetUiLanguage("en")
	app.relabelTray()
}

// 托盘菜单的「退出程序」不再问用户：守卫没武装（前端没挂上）时直接放行退出。
func TestQuitFromTrayFallsBackToDirectQuit(t *testing.T) {
	resetTray(t)
	resetCloseGuard(t)

	(&App{}).quitFromTray()

	if !appCloseApproved.Load() {
		t.Fatal("守卫未武装时，托盘的退出应直接放行")
	}
}

// 守卫武装着但没有可发事件的窗口（窗口已销毁）：同样直接放行，不去碰 nil 窗口。
func TestQuitFromTrayWithArmedGuardButNoWindowQuitsDirectly(t *testing.T) {
	resetTray(t)
	resetCloseGuard(t)
	appCloseGuardArmed.Store(true)

	(&App{}).quitFromTray()

	if !appCloseApproved.Load() {
		t.Fatal("没有窗口时，托盘的退出应直接放行")
	}
}
