package media_capture

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCaptureFolderCollisionSourceAndCancel(t *testing.T) {
	dir := t.TempDir()
	source := filepath.Join(t.TempDir(), "input.png")
	if err := os.WriteFile(source, []byte("fixture-content"), 0o600); err != nil {
		t.Fatal(err)
	}
	hash, _ := HashFile(source)
	meta := Source{PageURL: CleanPageURL("https://user:password@example.test/page?token=secret#private"), SHA256: hash}
	name := Filename("../image", hash, ".png")
	if err := os.WriteFile(filepath.Join(dir, name), []byte("different"), 0o600); err != nil {
		t.Fatal(err)
	}
	path, duplicate, err := SaveToFolder(context.Background(), source, dir, name, meta)
	if err != nil || duplicate || path == filepath.Join(dir, name) {
		t.Fatalf("collision %s %v %v", path, duplicate, err)
	}
	data, err := os.ReadFile(path + ".source.json")
	if err != nil {
		t.Fatal(err)
	}
	var stored Source
	if err = json.Unmarshal(data, &stored); err != nil {
		t.Fatal(err)
	}
	if stored.PageURL != "https://example.test/page" || strings.Contains(string(data), "secret") {
		t.Fatal("source leaked auth")
	}
	again, duplicate, err := SaveToFolder(context.Background(), source, dir, name, meta)
	if err != nil || !duplicate || again != path {
		t.Fatal("full hash duplicate not recognized")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err = CopyExclusive(ctx, source, filepath.Join(dir, "cancel.png")); err == nil {
		t.Fatal("cancel ignored")
	}
	if _, err = os.Stat(filepath.Join(dir, "cancel.png")); !os.IsNotExist(err) {
		t.Fatal("partial file left behind")
	}
}

func TestCapturePublishCollisionExhaustionAndFallback(t *testing.T) {
	dir := t.TempDir()
	source := filepath.Join(t.TempDir(), "source.png")
	if err := os.WriteFile(source, []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	hash, err := HashFile(source)
	if err != nil {
		t.Fatal(err)
	}
	attempts := 0
	path, duplicate, err := publishFile(context.Background(), source, dir, "media.png", hash, func(string, string) error {
		attempts++
		return os.ErrExist
	})
	if err == nil || path != "" || duplicate || attempts != 10 {
		t.Fatalf("reported an unpublished file: path=%q duplicate=%v attempts=%d err=%v", path, duplicate, attempts, err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 0 {
		t.Fatalf("failed publication wrote files: %v %v", entries, err)
	}
	path, duplicate, err = publishFile(context.Background(), source, dir, "media.png", hash, func(string, string) error {
		return errors.New("hard links unsupported")
	})
	if err != nil || duplicate {
		t.Fatalf("exclusive-copy fallback: %q %v %v", path, duplicate, err)
	}
	actual, err := HashFile(path)
	if err != nil || actual != hash {
		t.Fatalf("fallback lost bytes: %s %v", actual, err)
	}
}

func TestCaptureSourceFailureRetainsSavedPath(t *testing.T) {
	dir := t.TempDir()
	source := filepath.Join(t.TempDir(), "source.png")
	if err := os.WriteFile(source, []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	hash, _ := HashFile(source)
	path := filepath.Join(dir, "media.png")
	if err := os.WriteFile(path+".source.json", []byte("existing record"), 0o600); err != nil {
		t.Fatal(err)
	}
	saved, duplicate, err := SaveToFolder(context.Background(), source, dir, "media.png", Source{SHA256: hash})
	if err == nil || duplicate || saved != path {
		t.Fatalf("source failure lost actual path: %q %v %v", saved, duplicate, err)
	}
	actual, readErr := HashFile(saved)
	if readErr != nil || actual != hash {
		t.Fatalf("completed media was lost: %s %v", actual, readErr)
	}
	record, readErr := os.ReadFile(path + ".source.json")
	if readErr != nil || string(record) != "existing record" {
		t.Fatalf("existing source record overwritten: %q %v", record, readErr)
	}
}
