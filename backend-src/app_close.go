package main

import (
	"log"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// AppCloseEvent 是「用户想关窗口、但前端还没确认」时发给前端的事件名。
const AppCloseEvent = "desktop:close-requested"

// AppQuitEvent 是「用户已经明确要退出」（托盘菜单的「退出程序」、macOS 的 ⌘Q）时发给前端
// 的事件名：前端照旧先把没落盘的正文写进文件，但不再弹确认框，落完盘直接退出。
const AppQuitEvent = "desktop:quit-requested"

// appQuitFallbackTimeout 是明确退出时留给前端落盘的时间，到点还没等到 ConfirmAppQuit 就
// 直接退出。窗口藏进托盘之后，托盘图标是用户唯一的退出入口 —— 渲染层卡住时不能让他只剩
// 任务管理器一条路。
const appQuitFallbackTimeout = 3 * time.Second

// appQuitFallback 是上面那个兜底计时器：前端按正常路径确认退出时会被停掉。
var appQuitFallback atomic.Pointer[time.Timer]

// appCloseGuardArmed 表示前端的未保存内容守卫已经挂载。
//
// 前端加载失败（或还没加载完）时必须放行关闭：否则窗口会关不掉，只能去任务管理器
// 杀进程。所以「守卫装好了」由前端挂载后主动上报，而不是默认开启。
var appCloseGuardArmed atomic.Bool

// appCloseApproved 表示前端已经处理完未保存内容并确认退出，这一次关闭直接放行。
var appCloseApproved atomic.Bool

// appCloseWindow 是挂了关闭守卫的主窗口（单实例，见 main.go 的 SingleInstance）。
var appCloseWindow *application.WebviewWindow

// appQuitStarted 保证退出链路只启动一次：确认框的「退出程序」与托盘兜底计时器有可能
// 先后都调到 ConfirmAppQuit，重复进 beginAppQuit 会把 Quit 投递两遍。
var appQuitStarted atomic.Bool

// appShutdownMu 让重清理只跑一遍：正常退出时 beginAppQuit 先在后台跑完，Wails 随后在
// 主线程调 ServiceShutdown 时只剩一次 TryLock 就返回。
var appShutdownMu sync.Mutex

// appShutdownDone 表示重清理已经执行过（由 appShutdownMu 保护）。
var appShutdownDone bool

// appShutdownGrace 是后台清理的等待上限：某项清理真卡住时，到点也要把退出推进下去 ——
// 不能把「窗口已经藏起来」变成「进程挂在后台、用户只能去任务管理器」。
const appShutdownGrace = 8 * time.Second

// appQuitWatchdog 是退出流程的硬保险：无论后台清理还是 Wails 的窗口销毁/teardown 卡在哪一步，
// 到点都强制结束进程，绝不留一个「窗口没了、进程还在」的僵尸让用户去任务管理器收拾。
const appQuitWatchdog = 12 * time.Second

// shouldDeferClose 判断这次关窗要不要先问前端：守卫装好了、用户也还没确认过。
//
// 抽成函数是为了能直接测：窗口钩子本身要真窗口才能跑，但「拦不拦」这个判断
// 决定了用户会不会被困在一个关不掉的窗口里，值得有测试盯着。
func shouldDeferClose() bool {
	return appCloseGuardArmed.Load() && !appCloseApproved.Load()
}

// installCloseGuard 拦住主窗口的关闭，先给前端一次「把没落盘的正文写进文件 + 问用户」
// 的机会，前端确认后调用 ConfirmAppQuit 才真正退出。
//
// 为什么必须拦在 Go 这一层：标题栏关闭按钮、Alt+F4、任务栏关闭走的是同一套
// WM_CLOSE，WebView 的 beforeunload 在窗口关闭时并不可靠（确认框不会弹、异步的
// 保存也来不及走完）；而窗口一旦销毁，编辑器里那 2 秒还没自动保存的改动就再也
// 拿不回来了。
func (a *App) installCloseGuard(window *application.WebviewWindow) {
	if window == nil {
		return
	}
	appCloseWindow = window
	window.RegisterHook(events.Common.WindowClosing, func(event *application.WindowEvent) {
		if !shouldDeferClose() {
			return
		}
		// 先撤回这次关闭，再问前端；Wails 自己的关闭监听在钩子之后才跑，
		// 看到 Cancel 就不会真正销毁窗口。
		event.Cancel()
		application.InvokeAsync(func() {
			window.EmitEvent(AppCloseEvent)
		})
	})
}

// RequestClose 是标题栏关闭按钮的入口：让界面上的关闭和系统关窗（Alt+F4、任务栏）
// 走同一条守卫，而不是像以前那样直接 Application.Quit() 把窗口事件整条绕过去。
func (a *App) RequestClose() {
	if a.wails == nil {
		// Electron sidecar：守卫已武装就把关闭请求转给前端（先落盘再确认）；否则直接退出。
		if appCloseGuardArmed.Load() {
			a.emitEvent(AppCloseEvent, nil)
		} else {
			electronQuit()
		}
		return
	}
	if !appCloseGuardArmed.Load() || appCloseWindow == nil {
		a.ConfirmAppQuit()
		return
	}
	application.InvokeAsync(func() {
		appCloseWindow.EmitEvent(AppCloseEvent)
	})
}

// SetCloseGuardArmed 由前端的未保存内容守卫在挂载时调用（armed=true）与卸载时调用
// （armed=false）。
func (a *App) SetCloseGuardArmed(armed bool) {
	appCloseGuardArmed.Store(armed)
}

// ConfirmAppQuit 由前端在「未保存内容已落盘」之后调用，是唯一的正常退出入口：标题栏关闭
// 要用户点过确认框才走到这里，托盘菜单与 ⌘Q 则是落完盘直接走。它只置位并转到
// beginAppQuit，**不在这里同步调 Wails 的 Quit**（原因见 beginAppQuit）。
func (a *App) ConfirmAppQuit() {
	appCloseApproved.Store(true)
	// 走到这里说明前端已经落完盘（或本来就没拦），兜底计时器不再需要。
	if timer := appQuitFallback.Swap(nil); timer != nil {
		timer.Stop()
	}
	if a.wails == nil {
		// Electron sidecar：清理交给 Electron 的 before-quit（会先杀 sidecar）。
		electronQuit()
		return
	}
	a.beginAppQuit()
}

// beginAppQuit 把退出拆成三步：先藏窗口，再在后台跑重清理，最后走「原生关窗」让进程退出。
//
// 为什么不能在前端这次 RPC 调用栈里同步调 Wails 的 Quit：Wails v3 的 Quit 会同步切回主线程
// 执行 cleanup → shutdownServices → App.ServiceShutdown，而本应用清理项很重（每个存储插件
// 进程最多等 5s、三条 MCP、SQLite 关库），整条都压在同一个主线程上同步跑，窗口既不销毁也不
// 响应，用户看到的就是「点了退出、窗口卡死」。
//
// 更关键的一点（真机实测确认）：只要 Quit 时主窗口还活着，cleanup 就会在持有 windowsLock 的
// 情况下把窗口一起关掉，再往下走 systray / single-instance / destroy 整套 teardown；主线程卡在
// 其中任何一步，进程就永远退不出去 —— 窗口被 Hide 了、任务管理器里却一直留着 emulsion.exe。
//
// 所以这里改成博客文档推荐的「原生关窗」路径：重清理在后台跑完后，直接 Close 主窗口（等同点
// 右上角 X），由 Wails 的 unregisterWindow 在「最后一个窗口关闭」时 PostQuitMessage，让 Run()
// 正常返回、进程退出，从而完全绕开 App.Quit() → cleanup() 这条会卡死的链路。
func (a *App) beginAppQuit() {
	// 硬保险：先挂上，之后无论清理还是窗口销毁卡在哪一步，都能兜底退出。
	if a.wails != nil {
		time.AfterFunc(appQuitWatchdog, func() {
			log.Printf("退出流程超过 %s 仍未完成，强制结束进程", appQuitWatchdog)
			os.Exit(0)
		})
	}
	// 1. 先把窗口藏起来，让后续清理的耗时不再表现为「界面卡住」。
	if appCloseWindow != nil {
		appCloseWindow.Hide()
	}
	if a.wails == nil {
		return
	}
	// 退出链路只启动一次：确认框与托盘兜底计时器可能先后都调到。
	if !appQuitStarted.CompareAndSwap(false, true) {
		return
	}
	wailsApp := a.wails
	// 2. 后台跑重清理，跑完（或超时）再关窗退出；调用方（前端 RPC）立即返回。
	go func() {
		done := make(chan struct{})
		go func() {
			defer close(done)
			defer func() {
				if r := recover(); r != nil {
					log.Printf("退出清理 panic: %v", r)
				}
			}()
			appShutdownMu.Lock()
			defer appShutdownMu.Unlock()
			if !appShutdownDone {
				a.stopPlatformCapture()
				// Browser completion/stream cleanup needs the UI message pump.
				// Only this background quit path may wait for capture workers.
				a.waitPlatformCapture()
				a.shutdownHeavy()
				appShutdownDone = true
			}
		}()
		select {
		case <-done:
		case <-time.After(appShutdownGrace):
			// 清理还没完：不阻塞退出，直接推进到关窗。
			log.Printf("退出清理超过 %s 仍未完成，跳过等待直接退出", appShutdownGrace)
		}
		// 3. 原生关窗 → unregisterWindow → PostQuitMessage → Run() 返回、进程退出。
		application.InvokeAsync(func() {
			if appCloseWindow != nil {
				appCloseWindow.Close()
				return
			}
			// 没有主窗口时退回 Quit（正常不会走到这里）。
			wailsApp.Quit()
		})
	}()
}
