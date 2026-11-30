package editorai

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDataLayoutImagesArePersistentAssets(t *testing.T) {
	root := t.TempDir()
	t.Setenv("EMULSION_DATA_DIR", root)
	s := &EditorAiService{}
	file, err := s.saveImageToTemp("layout-image", []byte("fixture"), "image/png")
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(root, "data", "assets", "ai-images", "layout-image.png")
	if file != want {
		t.Fatalf("image stored at %q, want %q", file, want)
	}
	if err := validateAiImagePath(file); err != nil {
		t.Fatal(err)
	}
	if err := validateAiImagePath(filepath.Join(root, "data", ".tmp", "outside.png")); err == nil {
		t.Fatal("accepted image outside assets")
	}
	if data, err := os.ReadFile(file); err != nil || string(data) != "fixture" {
		t.Fatal("image content changed")
	}
}
