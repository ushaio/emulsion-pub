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

// 删除必须幂等：残留一条已经从服务端消失的账号时，点「删除 / 退出」不应再报
// 「账号不存在」把用户卡住，而是当作已删除（界面随后刷新即可清掉这条残留）。
func TestDeleteAccountIsIdempotent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ops-accounts.json")
	service := &OpsAccountService{path: path}
	if _, err := service.Create(OpsPlatformAccount{ID: "a", Platform: "weibo", DisplayName: "占位账号"}); err != nil {
		t.Fatal(err)
	}
	if err := service.Delete("a"); err != nil {
		t.Fatalf("首次删除失败: %v", err)
	}
	if err := service.Delete("a"); err != nil {
		t.Fatalf("重复删除同一账号应幂等成功，实际报错: %v", err)
	}
	if err := service.Delete("ghost"); err != nil {
		t.Fatalf("删除不存在的账号应幂等成功，实际报错: %v", err)
	}
	if len(service.List()) != 0 {
		t.Fatalf("删除后列表应为空，实际 %+v", service.List())
	}
}

// 接入方式要能区分「登录接入 / OAuth / 手动登记」：login 必须被保留（否则登录建号会被降级成
// 手动登记，界面就显示错、且无法区分是否能用自动能力），未知值才回落到 manual。
func TestBindMethodLoginPreserved(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ops-accounts.json")
	service := &OpsAccountService{path: path}
	created, err := service.Create(OpsPlatformAccount{ID: "a", Platform: "weibo", DisplayName: "登录号", BindMethod: OpsBindMethodLogin})
	if err != nil {
		t.Fatal(err)
	}
	if created.BindMethod != OpsBindMethodLogin {
		t.Fatalf("login 接入方式应保留，实际 %q", created.BindMethod)
	}
	created.CustomName = "别名"
	saved, err := service.Save(*created)
	if err != nil {
		t.Fatal(err)
	}
	if saved.BindMethod != OpsBindMethodLogin {
		t.Fatalf("编辑保存后 login 应保留，实际 %q", saved.BindMethod)
	}
	legacy, err := service.Create(OpsPlatformAccount{ID: "b", Platform: "weibo", DisplayName: "旧值", BindMethod: "wechat"})
	if err != nil {
		t.Fatal(err)
	}
	if legacy.BindMethod != OpsBindMethodManual {
		t.Fatalf("未知接入方式应回落 manual，实际 %q", legacy.BindMethod)
	}
}
