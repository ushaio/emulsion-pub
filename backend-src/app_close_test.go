package main

import (
	"testing"
	"time"
)

// resetCloseGuard 把包级状态复位，避免用例之间互相影响。
func resetCloseGuard(t *testing.T) {
	t.Helper()
	appCloseGuardArmed.Store(false)
	appCloseApproved.Store(false)
	appCloseWindow = nil
	appQuitStarted.Store(false)
	appShutdownMu.Lock()
	appShutdownDone = false
	appShutdownMu.Unlock()
	stopQuitFallback()
	t.Cleanup(func() {
		appCloseGuardArmed.Store(false)
		appCloseApproved.Store(false)
		appCloseWindow = nil
		appQuitStarted.Store(false)
		appShutdownMu.Lock()
		appShutdownDone = false
		appShutdownMu.Unlock()
		stopQuitFallback()
	})
}

// stopQuitFallback 把上一轮用例留下的兜底计时器停掉，免得它在后面的用例里突然退出。
func stopQuitFallback() {
	if timer := appQuitFallback.Swap(nil); timer != nil {
		timer.Stop()
	}
}

// 守卫默认不武装：前端还没挂载时关窗必须放行，否则前端加载失败就只能杀进程。
func TestShouldDeferCloseDefaultsToFalse(t *testing.T) {
	resetCloseGuard(t)

	if shouldDeferClose() {
		t.Fatal("前端未挂载时不应拦住关窗")
	}
}

func TestShouldDeferCloseTracksArmedAndApproved(t *testing.T) {
	resetCloseGuard(t)

	appCloseGuardArmed.Store(true)
	if !shouldDeferClose() {
		t.Fatal("守卫已武装且未确认时应拦住关窗")
	}

	// 用户确认退出后这次关闭必须放行，否则窗口永远关不掉。
	appCloseApproved.Store(true)
	if shouldDeferClose() {
		t.Fatal("确认退出后不应再拦住关窗")
	}

	// 前端卸载守卫（armed=false）同样要放行。
	appCloseApproved.Store(false)
	appCloseGuardArmed.Store(false)
	if shouldDeferClose() {
		t.Fatal("守卫卸载后不应拦住关窗")
	}
}

// 守卫还没武装时，标题栏关闭按钮应当直接退出（没有窗口也没有 Wails 实例也不能 panic）。
func TestRequestCloseWithoutGuardQuitsDirectly(t *testing.T) {
	resetCloseGuard(t)

	app := &App{}
	app.RequestClose()

	if !appCloseApproved.Load() {
		t.Fatal("守卫未武装时 RequestClose 应直接放行退出")
	}
}

// 武装了但手上还没有窗口（例如窗口已销毁）：同样直接放行，避免调用到 nil 窗口。
func TestRequestCloseWithArmedButNoWindowQuitsDirectly(t *testing.T) {
	resetCloseGuard(t)

	appCloseGuardArmed.Store(true)
	(&App{}).RequestClose()

	if !appCloseApproved.Load() {
		t.Fatal("没有窗口时 RequestClose 应直接放行退出")
	}
}

// ConfirmAppQuit 是唯一的正常退出入口：置位后放行，且 wails 实例为 nil 时不能 panic。
func TestConfirmAppQuitMarksApproved(t *testing.T) {
	resetCloseGuard(t)

	appCloseGuardArmed.Store(true)
	(&App{}).ConfirmAppQuit()

	if !appCloseApproved.Load() {
		t.Fatal("ConfirmAppQuit 之后应放行关闭")
	}
	if shouldDeferClose() {
		t.Fatal("ConfirmAppQuit 之后不应再拦住关窗")
	}
}

// 前端按正常路径确认退出后，兜底计时器必须被停掉：否则它会在几秒后再退出一次（那时应用
// 早就关了），或者在一个已经取消的退出流程里把进程带走。
func TestConfirmAppQuitStopsQuitFallback(t *testing.T) {
	resetCloseGuard(t)

	appQuitFallback.Store(time.AfterFunc(time.Hour, func() {}))
	(&App{}).ConfirmAppQuit()

	if appQuitFallback.Load() != nil {
		t.Fatal("ConfirmAppQuit 之后兜底计时器应已停掉")
	}
}
