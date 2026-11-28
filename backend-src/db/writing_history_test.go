package db

import (
	"encoding/json"
	"reflect"
	"testing"

	"mo-gallery-desktop/articles"
)

func TestWritingHistoryThroughDraftStorage(t *testing.T) {
	configDir, workspace := setupDraftsWorkspace(t)
	const key = "story_editor_timeline"
	if err := SaveLocalDraft(key, `{"title":"起稿","editorType":"milkdown","milkContent":"正文","writingAction":{"kind":"auto","sessionId":"session"}}`); err != nil {
		t.Fatal(err)
	}
	if err := SaveLocalDraft(key, `{"title":"定稿","writingHistory":[],"writingAction":{"kind":"save","sessionId":"session"}}`); err != nil {
		t.Fatal(err)
	}
	read := func(key string) []articles.WritingEvent {
		t.Helper()
		raw, err := GetLocalDraft(key)
		if err != nil {
			t.Fatal(err)
		}
		var record struct {
			WritingHistory []articles.WritingEvent `json:"writingHistory"`
		}
		if err := json.Unmarshal([]byte(raw), &record); err != nil {
			t.Fatal(err)
		}
		return record.WritingHistory
	}
	events := read(key)
	if len(events) != 2 || events[0].Kind != "created" || events[1].Kind != "saved" {
		t.Fatalf("events: %+v", events)
	}
	CloseLocalDrafts()
	if err := ConnectLocalDrafts(configDir); err != nil {
		t.Fatal(err)
	}
	if err := SetDraftsWorkspaceDir(workspace); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(events, read(key)) {
		t.Fatal("reconnect lost history")
	}
	if err := RekeyLocalDraft(key, "story_editor_renamed_timeline", "renamed_timeline"); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(events, read("story_editor_renamed_timeline")) {
		t.Fatal("rekey lost history")
	}
}
