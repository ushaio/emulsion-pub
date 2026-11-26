package main

import (
	"errors"
	"fmt"
	"net/url"
	"strings"

	"mo-gallery-desktop/platformweb"
)

func (a *App) RestorePlatformWebPages(pages []platformweb.Page) ([]platformweb.Page, error) {
	if a.wails != nil {
		return nil, errors.New("网页恢复仅支持 Electron 桌面端")
	}
	accounts := make(map[string]bool)
	for _, account := range a.ListOpsAccounts() {
		accounts[account.Platform+"#"+account.ID] = true
	}
	for _, page := range pages {
		if !accounts[page.AccountKey] {
			return nil, fmt.Errorf("网页所属账号不存在：%s", page.AccountKey)
		}
		if page.Key != page.AccountKey && !strings.HasPrefix(page.Key, page.AccountKey+"/page-") {
			return nil, errors.New("网页页签标识无效")
		}
		parsed, err := url.Parse(page.URL)
		if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
			return nil, errors.New("仅支持恢复 HTTP(S) 网页")
		}
	}
	electronPaneMu.Lock()
	for _, page := range pages {
		if _, exists := electronPanePages[page.Key]; exists {
			continue
		}
		page.Ready = true
		page.ParentKey = ""
		if page.Key != page.AccountKey {
			page.ParentKey = page.AccountKey
		}
		electronPanePages[page.Key] = page
	}
	electronPaneMu.Unlock()
	return electronPaneList(), nil
}
