package main

import (
	"errors"
	"fmt"
	"log"
	"net"
	"time"
)

// 浏览器扩展集成的设置页接口。
//
// 与前端的契约（frontend/src/pages/settings/browser-extension）：
//   - GetBrowserBridgeStatus 返回是否启用、端口、配对码与已配对设备
//   - SetBrowserBridgeEnabled 开关集成；开启后立即监听，关闭则释放端口
//   - RotateBrowserBridgePairCode 重新生成配对码
//   - RevokeBrowserBridgePairing 解除某个扩展的配对

type BrowserBridgeStatus struct {
	Enabled bool `json:"enabled"`
	// Running 表示服务确实在监听（Enabled 为真但启动失败时为 false）
	Running bool   `json:"running"`
	Port    int    `json:"port"`
	BaseURL string `json:"baseUrl"`
	// PairCode 为空表示当前没有有效配对码（已过期或已用掉）
	PairCode      string                `json:"pairCode"`
	PairExpiresAt string                `json:"pairExpiresAt"`
	Pairings      []BrowserBridgeDevice `json:"pairings"`
}

type BrowserBridgeDevice struct {
	ExtensionID string `json:"extensionId"`
	Origin      string `json:"origin"`
	PairedAt    string `json:"pairedAt"`
}

func (a *App) GetBrowserBridgeStatus() (BrowserBridgeStatus, error) {
	status := BrowserBridgeStatus{Enabled: a.cfg.BrowserBridge.Enabled}

	if a.browserBridge == nil || a.browserBridge.listener == nil {
		return status, nil
	}

	status.Running = true
	status.Port = a.browserBridge.listener.Addr().(*net.TCPAddr).Port
	status.BaseURL = fmt.Sprintf("http://127.0.0.1:%d", status.Port)

	code, expires := a.browserBridge.PairCode()
	status.PairCode = code
	if !expires.IsZero() {
		status.PairExpiresAt = expires.UTC().Format(time.RFC3339)
	}

	a.browserBridge.mu.Lock()
	for _, p := range a.browserBridge.pairings {
		status.Pairings = append(status.Pairings, BrowserBridgeDevice{
			ExtensionID: p.Extension,
			Origin:      p.Origin,
			PairedAt:    p.PairedAt,
		})
	}
	a.browserBridge.mu.Unlock()

	return status, nil
}

// SetBrowserBridgeEnabled 开关集成。
func (a *App) SetBrowserBridgeEnabled(enabled bool) (BrowserBridgeStatus, error) {
	if a.cfg.BrowserBridge.Enabled == enabled {
		return a.GetBrowserBridgeStatus()
	}

	a.cfg.BrowserBridge.Enabled = enabled
	if err := a.cfg.Save(""); err != nil {
		return BrowserBridgeStatus{}, err
	}

	if enabled {
		a.startBrowserBridge()
		if a.browserBridge == nil {
			return BrowserBridgeStatus{}, errors.New("启动本地桥失败，请检查端口是否被占用")
		}
	} else {
		a.stopBrowserBridge()
	}

	return a.GetBrowserBridgeStatus()
}

// RotateBrowserBridgePairCode 重新生成配对码。
func (a *App) RotateBrowserBridgePairCode() (BrowserBridgeStatus, error) {
	if a.browserBridge == nil {
		return BrowserBridgeStatus{}, errors.New("浏览器扩展集成未启用")
	}
	code := a.browserBridge.rotatePairCode()
	if code == "" {
		return BrowserBridgeStatus{}, errors.New("生成配对码失败")
	}
	log.Printf("browser bridge: 已生成新的配对码")
	return a.GetBrowserBridgeStatus()
}

// RevokeBrowserBridgePairing 解除配对。origin 为空表示解除全部。
func (a *App) RevokeBrowserBridgePairing(origin string) (BrowserBridgeStatus, error) {
	if a.browserBridge == nil {
		return BrowserBridgeStatus{}, errors.New("浏览器扩展集成未启用")
	}

	a.browserBridge.mu.Lock()
	if origin == "" {
		a.browserBridge.pairings = nil
	} else {
		kept := a.browserBridge.pairings[:0]
		for _, p := range a.browserBridge.pairings {
			if p.Origin != origin {
				kept = append(kept, p)
			}
		}
		a.browserBridge.pairings = kept
	}
	a.browserBridge.mu.Unlock()

	if err := a.browserBridge.savePairings(); err != nil {
		return BrowserBridgeStatus{}, err
	}
	return a.GetBrowserBridgeStatus()
}
