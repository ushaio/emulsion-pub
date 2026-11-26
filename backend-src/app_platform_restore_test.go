package main

import (
	"os"
	"path/filepath"
	"testing"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/platformweb"
	"mo-gallery-desktop/services/ops"
)

func restoreTestApp(t *testing.T) (*App, string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join("..", ".tmp"), 0755); err != nil {
		t.Fatal(err)
	}
	dir, err := os.MkdirTemp(filepath.Join("..", ".tmp"), "platform-restore-")
	if err != nil {
		t.Fatal(err)
	}
	dir, err = filepath.Abs(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("APPDATA", dir)
	t.Setenv("HOME", dir)
	if err := os.MkdirAll(config.ConfigDir(), 0755); err != nil {
		t.Fatal(err)
	}
	previous := electronPanePages
	electronPanePages = make(map[string]platformweb.Page)
	t.Cleanup(func() { electronPanePages = previous })
	a := &App{OpsAccounts: ops.NewOpsAccountService()}
	account, err := a.OpsAccounts.Create(ops.OpsPlatformAccount{Platform: "xiaohongshu", DisplayName: "Isolated fixture", BindMethod: "manual"})
	if err != nil {
		t.Fatal(err)
	}
	return a, "xiaohongshu#" + account.ID
}

func TestRestorePlatformPagesAndCloseGroup(t *testing.T) {
	a, key := restoreTestApp(t)
	pages := []platformweb.Page{
		{Key: key, AccountKey: key, URL: "https://example.test/account", Title: "Saved root"},
		{Key: key + "/page-test", AccountKey: key, URL: "https://example.test/article#saved", Title: "Saved child"},
	}
	restored, err := a.RestorePlatformWebPages(pages)
	if err != nil || len(restored) != 2 {
		t.Fatalf("restore = %v, %v", restored, err)
	}
	electronPaneAttach(key, "https://example.test/home", 0, 0, 0, 0)
	root, _ := electronPaneGet(key)
	if root.URL != pages[0].URL || root.Title != pages[0].Title {
		t.Fatalf("attach overwrote restored page: %+v", root)
	}
	pages[0].URL = "https://example.test/different"
	if _, err := a.RestorePlatformWebPages(pages); err != nil {
		t.Fatal(err)
	}
	root, _ = electronPaneGet(key)
	if root.URL == pages[0].URL {
		t.Fatal("restoring twice navigated an existing page")
	}
	electronPaneDelete(key + "/page-test")
	if len(electronPaneList()) != 1 {
		t.Fatal("closing child removed root")
	}
	if _, err := a.RestorePlatformWebPages(pages); err != nil {
		t.Fatal(err)
	}
	electronPaneDelete(key)
	if len(electronPaneList()) != 0 {
		t.Fatal("closing root retained child pages")
	}
}

func TestRestorePlatformPagesRejectsInvalidBatch(t *testing.T) {
	a, key := restoreTestApp(t)
	valid := platformweb.Page{Key: key, AccountKey: key, URL: "https://example.test/"}
	for _, invalid := range []platformweb.Page{
		{Key: "xiaohongshu#missing", AccountKey: "xiaohongshu#missing", URL: "https://example.test/"},
		{Key: "other#account/page-1", AccountKey: key, URL: "https://example.test/"},
		{Key: key + "/page-1", AccountKey: key, URL: "javascript:alert(1)"},
	} {
		if _, err := a.RestorePlatformWebPages([]platformweb.Page{valid, invalid}); err == nil {
			t.Fatalf("accepted invalid page: %+v", invalid)
		}
		if len(electronPaneList()) != 0 {
			t.Fatal("invalid batch was partially restored")
		}
	}
}
