package official

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDataLayoutRetainsInstallationIdentity(t *testing.T) {
	root := t.TempDir()
	state := filepath.Join(root, "state")
	if err := os.MkdirAll(state, 0700); err != nil {
		t.Fatal(err)
	}
	want := "d6798496-1f21-4da3-bd43-a8f58047fca1"
	if err := os.WriteFile(filepath.Join(state, "installation-id"), []byte(want), 0600); err != nil {
		t.Fatal(err)
	}
	got, err := loadOrCreateInstallationID(root)
	if err != nil || got != want {
		t.Fatalf("identity changed: %q %v", got, err)
	}
	if _, err := os.Stat(filepath.Join(root, "installation-id")); !os.IsNotExist(err) {
		t.Fatal("created root-level identity")
	}
}
