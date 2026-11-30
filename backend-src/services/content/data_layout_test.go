package content

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDataLayoutInspirationRetainsBookmarkState(t *testing.T) {
	root := t.TempDir()
	t.Setenv("EMULSION_DATA_DIR", root)
	s := NewInspirationService()
	if _, err := s.MergeItems([]InspirationFeedItem{{ID: "layout-item", Title: "Fixture", Bookmarked: true}}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "data", "state", "inspiration-items.json")); err != nil {
		t.Fatal(err)
	}
	loaded := NewInspirationService()
	items := loaded.ListFeedItems()
	if len(items) != 1 || !items[0].Bookmarked {
		t.Fatalf("bookmark lost: %v", items)
	}
}
