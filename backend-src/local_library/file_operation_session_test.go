package local_library

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestFolderUndoRejectsChangedSession(t *testing.T) {
	manager, first := newIndexedTestLibrary(t, nil)
	if _, err := manager.CreateFolder("", "Photos"); err != nil {
		t.Fatal(err)
	}
	id, original := seedLibraryImage(t, first, "Photos/photo.jpg", 40, 30)
	before, err := os.ReadFile(original)
	if err != nil {
		t.Fatal(err)
	}
	plan, err := manager.PlanFolderMove(first.sessionID, "Photos", "", "Album", "skip")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := manager.ExecuteFolderMovePlan(first.sessionID, plan.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.Create(t.TempDir(), "second", true); err != nil {
		t.Fatal(err)
	}
	second, err := manager.requireAvailableSession()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := manager.CreateFolder("", "Album"); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(second.root, "Album", "belongs-to-B.txt")
	if err := os.WriteFile(marker, []byte("B fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	_, err = manager.PlanFolderMove(first.sessionID, "Album", "", "Photos", "skip")
	if err == nil {
		t.Fatal("old folder undo accepted after switching libraries")
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.Open(first.root); err != nil {
		t.Fatal(err)
	}
	_, err = manager.PlanFolderMove(first.sessionID, "Album", "", "Photos", "skip")
	if err == nil {
		t.Fatal("old folder undo revived after reopening its library")
	}
	current, err := manager.requireAvailableSession()
	if err != nil {
		t.Fatal(err)
	}
	plan, err = manager.PlanFolderMove(current.sessionID, "Album", "", "Photos", "skip")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := manager.ExecuteFolderMovePlan(current.sessionID, plan.ID); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(original)
	if err != nil || string(before) != string(after) {
		t.Fatal("same-session undo lost file bytes")
	}
	var relative string
	if err := current.store.db.QueryRow(`SELECT relative_path FROM assets WHERE id=?`, id).Scan(&relative); err != nil || relative != "Photos/photo.jpg" {
		t.Fatalf("asset identity/path changed: %s %v", relative, err)
	}
}

func TestAssetUndoRejectsChangedSession(t *testing.T) {
	manager, first := newIndexedTestLibrary(t, nil)
	id, _ := seedLibraryImage(t, first, "photo.jpg", 40, 30)
	if _, err := manager.RenameAsset(first.sessionID, id, "renamed.jpg"); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.Create(t.TempDir(), "second", true); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.Open(first.root); err != nil {
		t.Fatal(err)
	}
	_, err := manager.RenameAsset(first.sessionID, id, "photo.jpg")
	if err == nil {
		t.Fatal("old asset rename revived after reopening its library")
	}
	var appError *AppError
	if !errors.As(err, &appError) || appError.Code != ErrInvalidScope {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestFileOperationsRejectExpiredSessionsAndPlans(t *testing.T) {
	manager, first := newIndexedTestLibrary(t, nil)
	for _, folder := range []string{"source", "target"} {
		if _, err := manager.CreateFolder("", folder); err != nil {
			t.Fatal(err)
		}
	}
	id, original := seedLibraryImage(t, first, "source/photo.jpg", 40, 30)
	before, err := os.ReadFile(original)
	if err != nil {
		t.Fatal(err)
	}
	assetPlan, err := manager.PlanAssetMove(first.sessionID, []AssetID{id}, "target", "skip")
	if err != nil {
		t.Fatal(err)
	}
	folderPlan, err := manager.PlanFolderMove(first.sessionID, "source", "target", "source", "skip")
	if err != nil {
		t.Fatal(err)
	}
	operations := []struct {
		name string
		run  func(string) error
	}{
		{"folder plan", func(sessionID string) error {
			_, err := manager.PlanFolderMove(sessionID, "source", "", "renamed", "skip")
			return err
		}},
		{"folder execute", func(sessionID string) error {
			_, err := manager.ExecuteFolderMovePlan(sessionID, folderPlan.ID)
			return err
		}},
		{"folder direct", func(sessionID string) error {
			_, err := manager.MoveFolder(sessionID, "source", "", "renamed")
			return err
		}},
		{"asset plan", func(sessionID string) error {
			_, err := manager.PlanAssetMove(sessionID, []AssetID{id}, "target", "skip")
			return err
		}},
		{"asset execute", func(sessionID string) error {
			_, err := manager.ExecuteAssetMovePlan(sessionID, assetPlan.ID)
			return err
		}},
		{"asset direct", func(sessionID string) error {
			_, err := manager.MoveAssets(sessionID, []AssetID{id}, "target")
			return err
		}},
		{"asset rename", func(sessionID string) error { _, err := manager.RenameAsset(sessionID, id, "renamed.jpg"); return err }},
	}
	for _, sessionID := range []string{"", "expired"} {
		for _, operation := range operations {
			t.Run(sessionID+operation.name, func(t *testing.T) { requireSessionError(t, operation.run(sessionID)) })
		}
	}
	if _, err := manager.Create(t.TempDir(), "second", true); err != nil {
		t.Fatal(err)
	}
	for _, operation := range operations {
		t.Run("switched "+operation.name, func(t *testing.T) { requireSessionError(t, operation.run(first.sessionID)) })
	}
	if _, err := manager.Open(first.root); err != nil {
		t.Fatal(err)
	}
	current, err := manager.requireAvailableSession()
	if err != nil {
		t.Fatal(err)
	}
	for _, operation := range operations {
		t.Run("reopened "+operation.name, func(t *testing.T) { requireSessionError(t, operation.run(first.sessionID)) })
	}
	_, err = manager.ExecuteFolderMovePlan(current.sessionID, folderPlan.ID)
	requireSessionError(t, err)
	_, err = manager.ExecuteAssetMovePlan(current.sessionID, assetPlan.ID)
	requireSessionError(t, err)
	if result, err := manager.RenameAsset(current.sessionID, id, "renamed.jpg"); err != nil || result.Status != "moved" {
		t.Fatalf("rename: %+v %v", result, err)
	}
	if results, err := manager.MoveAssets(current.sessionID, []AssetID{id}, "target"); err != nil || len(results) != 1 || results[0].Status != "moved" {
		t.Fatalf("move: %+v %v", results, err)
	}
	undoPlan, err := manager.PlanAssetMove(current.sessionID, []AssetID{id}, "source", "skip")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := manager.ExecuteAssetMovePlan(current.sessionID, undoPlan.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.RenameAsset(current.sessionID, id, "photo.jpg"); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(original)
	if err != nil || string(before) != string(after) {
		t.Fatal("same-session asset undo changed original bytes")
	}
	var relative string
	if err := current.store.db.QueryRow(`SELECT relative_path FROM assets WHERE id=?`, id).Scan(&relative); err != nil || relative != "source/photo.jpg" {
		t.Fatalf("identity/path lost: %s %v", relative, err)
	}
}

func requireSessionError(t *testing.T, err error) {
	t.Helper()
	var appError *AppError
	if !errors.As(err, &appError) || appError.Code != ErrInvalidScope {
		t.Fatalf("expected session rejection, got %v", err)
	}
}

func TestFileMutationCompletesBeforeSessionClose(t *testing.T) {
	for _, operation := range []string{"folder direct", "folder plan", "asset direct", "asset plan", "asset rename"} {
		t.Run(operation, func(t *testing.T) {
			manager, session := newIndexedTestLibrary(t, nil)
			for _, folder := range []string{"source", "target"} {
				if _, err := manager.CreateFolder("", folder); err != nil {
					t.Fatal(err)
				}
			}
			id, original := seedLibraryImage(t, session, "source/photo.jpg", 40, 30)
			before, err := os.ReadFile(original)
			if err != nil {
				t.Fatal(err)
			}
			folderPlan, err := manager.PlanFolderMove(session.sessionID, "source", "target", "source", "skip")
			if err != nil {
				t.Fatal(err)
			}
			assetPlan, err := manager.PlanAssetMove(session.sessionID, []AssetID{id}, "target", "skip")
			if err != nil {
				t.Fatal(err)
			}
			manager.folderMutationMu.Lock()
			locked := true
			defer func() {
				if locked {
					manager.folderMutationMu.Unlock()
				}
			}()
			mutationDone := make(chan error, 1)
			go func() {
				var err error
				switch operation {
				case "folder direct":
					_, err = manager.MoveFolder(session.sessionID, "source", "target", "source")
				case "folder plan":
					_, err = manager.ExecuteFolderMovePlan(session.sessionID, folderPlan.ID)
				case "asset direct":
					_, err = manager.MoveAssets(session.sessionID, []AssetID{id}, "target")
				case "asset plan":
					_, err = manager.ExecuteAssetMovePlan(session.sessionID, assetPlan.ID)
				case "asset rename":
					_, err = manager.RenameAsset(session.sessionID, id, "renamed.jpg")
				}
				mutationDone <- err
			}()
			deadline := time.Now().Add(5 * time.Second)
			for manager.backupMu.TryLock() {
				manager.backupMu.Unlock()
				if time.Now().After(deadline) {
					t.Fatal("mutation did not acquire session protection")
				}
				time.Sleep(time.Millisecond)
			}
			closed := make(chan error, 1)
			go func() { closed <- manager.Close() }()
			select {
			case err := <-closed:
				t.Fatalf("session closed while mutation is pending: %v", err)
			case <-time.After(20 * time.Millisecond):
			}
			manager.folderMutationMu.Unlock()
			locked = false
			select {
			case err := <-mutationDone:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("mutation deadlocked")
			}
			select {
			case err := <-closed:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("close deadlocked")
			}
			if _, err := manager.Open(session.root); err != nil {
				t.Fatal(err)
			}
			current, err := manager.requireAvailableSession()
			if err != nil {
				t.Fatal(err)
			}
			var relative string
			if err := current.store.db.QueryRow(`SELECT relative_path FROM assets WHERE id=?`, id).Scan(&relative); err != nil {
				t.Fatal(err)
			}
			want := "target/photo.jpg"
			if operation == "folder direct" || operation == "folder plan" {
				want = "target/source/photo.jpg"
			}
			if operation == "asset rename" {
				want = "source/renamed.jpg"
			}
			if relative != want {
				t.Fatalf("path=%s, want %s", relative, want)
			}
			after, err := os.ReadFile(filepath.Join(session.root, filepath.FromSlash(relative)))
			if err != nil || string(before) != string(after) {
				t.Fatal("mutation/close changed bytes or left index inconsistent")
			}
		})
	}
}
