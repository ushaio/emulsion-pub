package ops

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDataLayoutAccountsPersistInConfig(t *testing.T) {
	root := t.TempDir()
	t.Setenv("EMULSION_DATA_DIR", root)
	s := NewOpsAccountService()
	if _, err := s.Create(OpsPlatformAccount{ID: "layout-test", Platform: "wechat_mp", DisplayName: "Fixture"}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "data", "config", "ops-accounts.json")); err != nil {
		t.Fatal(err)
	}
	if len(NewOpsAccountService().List()) != 1 {
		t.Fatal("account did not survive reload")
	}
}
