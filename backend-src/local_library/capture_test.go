package local_library

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"mo-gallery-desktop/media_capture"
)

func TestCaptureImportFixedSessionAndDuplicate(t *testing.T) {
	m, session := newIndexedTestLibrary(t, nil)
	identity, err := m.CaptureIdentity()
	if err != nil {
		t.Fatal(err)
	}
	source := filepath.Join(t.TempDir(), "source.jpg")
	writeJPEGFixture(t, source, 10, 10)
	hash, _ := media_capture.HashFile(source)
	name := media_capture.Filename("image", hash, ".jpg")
	metadata := media_capture.Source{Title: "fixture", PageURL: "https://example.test/", SHA256: hash}
	result, err := m.ImportCapturedFile(context.Background(), identity, source, "采集箱", name, metadata)
	if err != nil || result.Status != "imported" {
		t.Fatalf("import %+v %v", result, err)
	}
	result, err = m.ImportCapturedFile(context.Background(), identity, source, "采集箱", name, metadata)
	if err != nil || result.Status != "duplicate" {
		t.Fatalf("duplicate %+v %v", result, err)
	}
	if err = m.Close(); err != nil {
		t.Fatal(err)
	}
	other := t.TempDir()
	if _, err = m.Create(other, "second", true); err != nil {
		t.Fatal(err)
	}
	if _, err = m.ImportCapturedFile(context.Background(), identity, source, "采集箱", name, metadata); err == nil {
		t.Fatal("stale session imported into different library")
	}
	if _, err = os.Stat(filepath.Join(other, "采集箱")); !os.IsNotExist(err) {
		t.Fatal("new library was touched")
	}
	if _, err = os.Stat(filepath.Join(session.root, "采集箱", name)); err != nil {
		t.Fatal("completed file lost")
	}
}

func TestCaptureImportReportsPostCopyFailures(t *testing.T) {
	for _, phase := range []string{"reconcile", "notes"} {
		t.Run(phase, func(t *testing.T) {
			m, session := newIndexedTestLibrary(t, nil)
			identity, err := m.CaptureIdentity()
			if err != nil {
				t.Fatal(err)
			}
			trigger := `CREATE TRIGGER capture_failure BEFORE INSERT ON assets BEGIN SELECT RAISE(FAIL, 'fixture reconcile failure'); END`
			if phase == "notes" {
				trigger = `CREATE TRIGGER capture_failure BEFORE UPDATE OF notes ON assets WHEN NEW.notes <> '' BEGIN SELECT RAISE(FAIL, 'fixture notes failure'); END`
			}
			if _, err = session.store.db.ExecContext(context.Background(), trigger); err != nil {
				t.Fatal(err)
			}
			source := filepath.Join(t.TempDir(), "source.jpg")
			writeJPEGFixture(t, source, 10, 10)
			hash, _ := media_capture.HashFile(source)
			name := media_capture.Filename("image", hash, ".jpg")
			result, err := m.ImportCapturedFile(context.Background(), identity, source, ".", name, media_capture.Source{SHA256: hash})
			if result.Destination == "" || (err == nil && result.Error == "") {
				t.Fatalf("lost partial save: %+v %v", result, err)
			}
			actual, readErr := media_capture.HashFile(filepath.Join(session.root, filepath.FromSlash(result.Destination)))
			if readErr != nil || actual != hash {
				t.Fatalf("post-copy failure lost completed bytes: %s %v", actual, readErr)
			}
			if phase == "notes" && (err == nil || !strings.Contains(err.Error(), "来源备注失败")) {
				t.Fatalf("metadata failure silently successful: %+v %v", result, err)
			}
		})
	}
}

func TestCaptureCanceledImportCreatesNoInbox(t *testing.T) {
	m, session := newIndexedTestLibrary(t, nil)
	identity, err := m.CaptureIdentity()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err = m.ImportCapturedFile(ctx, identity, "unused", "采集箱", "unused.jpg", media_capture.Source{})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel not propagated: %v", err)
	}
	if _, err = os.Stat(filepath.Join(session.root, "采集箱")); !os.IsNotExist(err) {
		t.Fatalf("canceled import touched target directory: %v", err)
	}
}
