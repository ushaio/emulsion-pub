package ops

import (
	"os"
	"path/filepath"
	"testing"
)

func TestAccountCustomNamePersistsWithoutChangingPlatformName(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ops-accounts.json")
	service := &OpsAccountService{path: path}
	created, err := service.Create(OpsPlatformAccount{ID: "account", Platform: "wechat_mp", DisplayName: "平台原名", Connected: true})
	if err != nil {
		t.Fatal(err)
	}
	created.CustomName = "  工作号  "
	saved, err := service.Save(*created)
	if err != nil {
		t.Fatal(err)
	}
	if saved.CustomName != "工作号" || saved.DisplayName != "平台原名" || !saved.Connected {
		t.Fatalf("unexpected saved account: %+v", saved)
	}
	loaded := &OpsAccountService{path: path}
	if err := loaded.load(); err != nil {
		t.Fatal(err)
	}
	account := loaded.List()[0]
	if account.CustomName != "工作号" {
		t.Fatal("custom name did not survive reload")
	}
	// 与 RefreshAccountInfo 相同：从现有记录更新平台资料，客户端别名独立保留。
	account.DisplayName = "平台新名"
	account.Handle = "remote-handle"
	if _, err := loaded.Save(account); err != nil {
		t.Fatal(err)
	}
	updated := loaded.List()[0]
	if updated.CustomName != "工作号" || updated.DisplayName != "平台新名" {
		t.Fatalf("profile refresh lost alias: %+v", updated)
	}
	updated.CustomName = "   "
	if _, err := loaded.Save(updated); err != nil {
		t.Fatal(err)
	}
	if err := service.load(); err != nil {
		t.Fatal(err)
	}
	cleared := service.List()[0]
	if cleared.CustomName != "" || cleared.DisplayName != "平台新名" || cleared.Handle != "remote-handle" {
		t.Fatalf("clearing alias changed platform info: %+v", cleared)
	}
}

func TestLegacyAccountWithoutCustomNameLoads(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ops-accounts.json")
	if err := os.WriteFile(path, []byte(`[{"id":"legacy","platform":"xiaohongshu","displayName":"原始名称","bindMethod":"manual"}]`), 0600); err != nil {
		t.Fatal(err)
	}
	service := &OpsAccountService{path: path}
	if err := service.load(); err != nil {
		t.Fatal(err)
	}
	account := service.List()[0]
	if account.CustomName != "" || account.DisplayName != "原始名称" {
		t.Fatalf("legacy account changed: %+v", account)
	}
}
