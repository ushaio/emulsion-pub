package local_library

import (
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"mo-gallery-desktop/storage_plugins"
)

const maxExtensionSnapshotBytes = 8 * 1024 * 1024

type extensionSnapshot struct {
	Schema         int                                  `json:"schema"`
	Task           LibraryExtensionTask                 `json:"task"`
	Version        string                               `json:"version"`
	Groups         []storage_plugins.LibraryResultGroup `json:"groups"`
	Approved       map[string]extensionImageSource      `json:"approved"`
	SourceVersions map[string]string                    `json:"sourceVersions"`
}

func ensureExtensionHistory(session *librarySession) error {
	_, err := session.store.db.ExecContext(session.ctx, `CREATE TABLE IF NOT EXISTS library_extension_history (
 id TEXT PRIMARY KEY, created_at TEXT NOT NULL, snapshot BLOB NOT NULL CHECK(length(snapshot) <= 8388608))`)
	return err
}

// Called with the session mutex held. One transaction bounds history to 16 x 8 MiB.
// A persistence failure leaves completed in-memory results usable, but Saved=false.
func saveCompletedExtensionTask(session *librarySession, task *libraryExtensionTask) error {
	if err := ensureExtensionHistory(session); err != nil {
		return err
	}
	snapshot := extensionSnapshot{Schema: 1, Task: task.dto, Version: task.version, Groups: task.groups, Approved: task.approved, SourceVersions: map[string]string{}}
	for id, source := range task.approved {
		snapshot.SourceVersions[id] = source.version()
	}
	if err := validateExtensionSnapshot(snapshot, string(session.manifest.LibraryID)); err != nil {
		return fmt.Errorf("completed results were not saved: %w", err)
	}
	data, err := json.Marshal(snapshot)
	if err != nil {
		return err
	}
	if len(data) > maxExtensionSnapshotBytes {
		return errors.New("completed results exceed the 8 MiB history budget; results were not saved")
	}
	tx, err := session.store.db.BeginTx(session.ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(session.ctx, `INSERT OR REPLACE INTO library_extension_history(id,created_at,snapshot) VALUES(?,?,?)`, task.dto.ID, task.dto.CreatedAt, data); err != nil {
		return err
	}
	if _, err = tx.ExecContext(session.ctx, `DELETE FROM library_extension_history WHERE id NOT IN (SELECT id FROM library_extension_history ORDER BY created_at DESC, id DESC LIMIT 16)`); err != nil {
		return err
	}
	return tx.Commit()
}

func validateExtensionSnapshot(snapshot extensionSnapshot, libraryID string) error {
	task := snapshot.Task
	if snapshot.Schema != 1 || task.LibraryID != libraryID || task.State != "completed" || task.PluginID == "" || len(task.PluginID) > 128 || task.CommandID == "" || len(task.CommandID) > 64 || snapshot.Version == "" || len(snapshot.Version) > 128 || len(snapshot.Groups) > maxExtensionGroups || len(snapshot.Approved) > maxExtensionImages || len(snapshot.SourceVersions) != len(snapshot.Approved) {
		return errors.New("invalid completed extension snapshot")
	}
	if _, err := time.Parse(time.RFC3339Nano, task.CreatedAt); err != nil {
		return err
	}
	parameters, err := json.Marshal(task.Parameters)
	if err != nil || len(parameters) > 16384 || len(task.Parameters) > 16 {
		return errors.New("invalid saved parameters")
	}
	for _, value := range task.Parameters {
		switch value.(type) {
		case string, float64, bool:
		default:
			return errors.New("invalid saved parameter type")
		}
	}
	if len(task.Message) > 2048 {
		return errors.New("invalid saved message")
	}
	if err := storage_plugins.ValidateLibraryLocales(task.Locales, "message"); err != nil {
		return err
	}
	for id, source := range snapshot.Approved {
		if id == "" || len(id) > 128 || id != source.ID || source.RelativePath == "" || len(source.RelativePath) > 4096 || len(source.FileName) > 1024 || source.ByteSize < 0 || snapshot.SourceVersions[id] != source.version() {
			return errors.New("invalid saved source approval")
		}
	}
	seen, refs := map[string]bool{}, 0
	for _, group := range snapshot.Groups {
		if err := validateExtensionGroup(group, snapshot.Approved); err != nil {
			return err
		}
		refs += len(group.AssetIDs)
		if seen[group.ID] || refs > maxExtensionImages*2 {
			return errors.New("invalid saved result budget")
		}
		seen[group.ID] = true
	}
	return nil
}

// Runs before activation/scanning. Never starts a plugin or resumes interrupted work.
// Old task IDs cannot be used in the new session. Assets still pass live checks on
// every result/trash request, including complete overlapping-group retention.
func (m *Manager) restoreCompletedExtensionTasks(session *librarySession) error {
	if err := ensureExtensionHistory(session); err != nil {
		return err
	}
	rows, err := session.store.db.QueryContext(session.ctx, `SELECT length(snapshot), CASE WHEN length(snapshot)<=8388608 THEN snapshot ELSE NULL END FROM library_extension_history ORDER BY created_at ASC, id ASC LIMIT 17`)
	if err != nil {
		return err
	}
	defer rows.Close()
	snapshots := []extensionSnapshot{}
	for rows.Next() {
		var size int
		var data []byte
		if err := rows.Scan(&size, &data); err != nil {
			return err
		}
		if size > maxExtensionSnapshotBytes || len(snapshots) >= maxExtensionTasks {
			return errors.New("extension history budget exceeded")
		}
		var snapshot extensionSnapshot
		if err := json.Unmarshal(data, &snapshot); err != nil {
			return fmt.Errorf("invalid extension history: %w", err)
		}
		if err := validateExtensionSnapshot(snapshot, string(session.manifest.LibraryID)); err != nil {
			return fmt.Errorf("invalid extension history: %w", err)
		}
		snapshots = append(snapshots, snapshot)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	session.extensionTasks = map[string]*libraryExtensionTask{}
	for _, snapshot := range snapshots {
		version, err := m.extensions.LibraryPluginVersion(snapshot.Task.PluginID)
		if err != nil || version != snapshot.Version {
			continue
		}
		dto := snapshot.Task
		dto.ID, dto.SessionID = newID(), session.sessionID
		dto.Saved, dto.Restored, dto.PersistenceError = true, true, ""
		session.extensionSequence++
		session.extensionTasks[dto.ID] = &libraryExtensionTask{dto: dto, version: version, sequence: session.extensionSequence, groups: snapshot.Groups, approved: snapshot.Approved, cancel: func() {}}
	}
	return nil
}
