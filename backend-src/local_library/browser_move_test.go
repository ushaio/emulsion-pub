package local_library

import (
	"os"
	"path/filepath"
	"testing"
)

func TestBrowserAssetMoveKeepsIdentityAndHandlesConflict(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	if _, err := manager.CreateFolder("", "target"); err != nil {
		t.Fatal(err)
	}
	id, source := seedLibraryImage(t, session, "photo.jpg", 10, 10)
	_, destination := seedLibraryImage(t, session, "target/photo.jpg", 12, 12)
	before, err := os.ReadFile(destination)
	if err != nil {
		t.Fatal(err)
	}
	plan, err := manager.PlanAssetMove(session.sessionID, []AssetID{id}, "target", "skip")
	if err != nil || plan.ConflictCount != 1 {
		t.Fatalf("conflict plan: %+v %v", plan, err)
	}
	if _, err := manager.ExecuteAssetMovePlan(session.sessionID, plan.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(source); err != nil {
		t.Fatal("conflicting source was removed")
	}
	after, err := os.ReadFile(destination)
	if err != nil || string(after) != string(before) {
		t.Fatal("destination overwritten")
	}
	plan, err = manager.PlanAssetMove(session.sessionID, []AssetID{id}, "target", "rename")
	if err != nil {
		t.Fatal(err)
	}
	result, err := manager.ExecuteAssetMovePlan(session.sessionID, plan.ID)
	if err != nil || len(result.Results) != 1 || result.Results[0].Status != "moved" {
		t.Fatalf("move: %+v %v", result, err)
	}
	if _, err := os.Stat(source); !os.IsNotExist(err) {
		t.Fatal("source remains after move")
	}
	var relative string
	if err := session.store.db.QueryRow(`SELECT relative_path FROM assets WHERE id=?`, id).Scan(&relative); err != nil {
		t.Fatal(err)
	}
	if relative != "target/photo (1).jpg" {
		t.Fatalf("identity/path lost: %s", relative)
	}
	if _, err := os.Stat(filepath.Join(session.root, filepath.FromSlash(relative))); err != nil {
		t.Fatal(err)
	}
}

func TestBrowserFolderMoveRejectsCyclesAndKeepsChildren(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	for _, name := range []string{"source", "target"} {
		if _, err := manager.CreateFolder("", name); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := manager.CreateFolder("source", "child"); err != nil {
		t.Fatal(err)
	}
	id, _ := seedLibraryImage(t, session, "source/child/photo.jpg", 10, 10)
	for _, destination := range []string{"source", "source/child"} {
		if _, err := manager.PlanFolderMove(session.sessionID, "source", destination, "source", "skip"); err == nil {
			t.Fatalf("cycle accepted: %s", destination)
		}
	}
	plan, err := manager.PlanFolderMove(session.sessionID, "source", "target", "source", "skip")
	if err != nil || plan.ConflictCount != 0 {
		t.Fatalf("plan: %+v %v", plan, err)
	}
	result, err := manager.ExecuteFolderMovePlan(session.sessionID, plan.ID)
	if err != nil || result.Status != "completed" {
		t.Fatalf("move: %+v %v", result, err)
	}
	var relative string
	if err := session.store.db.QueryRow(`SELECT relative_path FROM assets WHERE id=?`, id).Scan(&relative); err != nil {
		t.Fatal(err)
	}
	if relative != "target/source/child/photo.jpg" {
		t.Fatalf("child path: %s", relative)
	}
	if _, err := os.Stat(filepath.Join(session.root, filepath.FromSlash(relative))); err != nil {
		t.Fatal(err)
	}
}
