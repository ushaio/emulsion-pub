package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"mo-gallery-desktop/articles"
	"mo-gallery-desktop/db"
)

func xhsTestPNG(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestXhsPrepareImagesAcceptsCloudURLsAndCleansOnlyStaging(t *testing.T) {
	data := xhsTestPNG(t)
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if !strings.HasPrefix(r.UserAgent(), "Mozilla/5.0") {
			http.Error(w, "unsupported client", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(data)
	}))
	defer server.Close()
	workspace := t.TempDir()
	keep := filepath.Join(workspace, "keep.txt")
	if err := os.WriteFile(keep, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	urls := []string{server.URL + "/image/0", server.URL + "/image/0"}
	for i := 1; i < 20; i++ {
		urls = append(urls, fmt.Sprintf("%s/image/%d", server.URL, i))
	}
	files, skipped, cleanup, err := xhsPrepareImages(context.Background(), urls, workspace)
	defer cleanup()
	if err != nil || len(files) != 18 || skipped != 2 || requests.Load() != 18 {
		t.Fatalf("files=%d skipped=%d requests=%d err=%v", len(files), skipped, requests.Load(), err)
	}
	for _, file := range files {
		if !strings.Contains(file, string(filepath.Separator)+".tmp"+string(filepath.Separator)) || filepath.Ext(file) != ".png" {
			t.Fatalf("invalid staged path %s", file)
		}
		got, err := os.ReadFile(file)
		if err != nil || !bytes.Equal(got, data) {
			t.Fatalf("invalid staged bytes: %v", err)
		}
	}
	cleanup()
	if _, err := os.Stat(files[0]); !os.IsNotExist(err) {
		t.Fatal("staged files not removed")
	}
	if _, err := os.Stat(keep); err != nil {
		t.Fatal("cleanup touched workspace content")
	}
}

func TestXhsPrepareImagesReusesLocalArticleAsset(t *testing.T) {
	workspace := t.TempDir()
	store := articles.New(workspace)
	prev := db.DraftsStore
	db.DraftsStore = store
	t.Cleanup(func() { db.DraftsStore = prev })
	const key = "story_editor_xhs_test"
	if _, err := store.Save(key, map[string]json.RawMessage{"title": json.RawMessage(`"test"`)}); err != nil {
		t.Fatal(err)
	}
	name, err := store.PutAsset(key, "image", "test.png", xhsTestPNG(t))
	if err != nil {
		t.Fatal(err)
	}
	files, skipped, cleanup, err := xhsPrepareImages(context.Background(), []string{"/__articles/" + key + "/" + name}, workspace)
	if err != nil || len(files) != 1 || skipped != 0 {
		t.Fatalf("files=%v skipped=%d err=%v", files, skipped, err)
	}
	cleanup()
	if _, err := os.Stat(files[0]); err != nil {
		t.Fatal("cleanup removed the original article asset")
	}
}

func TestXhsPrepareImagesFailureRemovesPartialDownloads(t *testing.T) {
	data := xhsTestPNG(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/bad" {
			http.Error(w, "not an image", http.StatusNotFound)
			return
		}
		_, _ = w.Write(data)
	}))
	defer server.Close()
	workspace := t.TempDir()
	_, _, cleanup, err := xhsPrepareImages(context.Background(), []string{server.URL + "/good", server.URL + "/bad"}, workspace)
	defer cleanup()
	if err == nil || !strings.Contains(err.Error(), "第 2 张") {
		t.Fatalf("expected specific image failure, got %v", err)
	}
	entries, _ := os.ReadDir(filepath.Join(workspace, ".tmp"))
	if len(entries) != 0 {
		t.Fatal("failed operation left partial images")
	}
}

func TestXhsDraftWithoutImagesReturnsBeforeOpeningWindow(t *testing.T) {
	app := &App{}
	for _, publish := range []func(string, xhsDraftInput) (*xhsDraftResult, error){app.PublishXhsDraft, app.PublishXhsNoteViaApi} {
		result, err := publish("test", xhsDraftInput{Title: "title", Body: "body"})
		if result != nil || err == nil || !strings.Contains(err.Error(), "至少要一张图") {
			t.Fatalf("expected preflight failure, result=%v err=%v", result, err)
		}
	}
}

func TestXhsPrepareImagesCancelsDownload(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() }))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	_, _, cleanup, err := xhsPrepareImages(ctx, []string{server.URL}, t.TempDir())
	defer cleanup()
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected deadline, got %v", err)
	}
}
