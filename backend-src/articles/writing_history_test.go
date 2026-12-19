package articles

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestWritingHistorySaveAndReload(t *testing.T) {
	s := newTestStore(t)
	key := "story_editor_history"
	save := func(raw string) *Article {
		t.Helper()
		a, err := s.Save(key, decodeDraft(t, raw))
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	a := save(`{"title":"文章","editorType":"milkdown","milkContent":"第一段","writingAction":{"kind":"auto","sessionId":"a"}}`)
	if len(a.Meta.WritingHistory) != 1 || a.Meta.WritingHistory[0].Kind != "created" {
		t.Fatalf("creation: %+v", a.Meta.WritingHistory)
	}
	a = save(`{"milkContent":"第二段","writingAction":{"kind":"auto","sessionId":"a"},"writingHistory":[]}`)
	a = save(`{"title":"新的标题","writingAction":{"kind":"auto","sessionId":"a"}}`)
	if len(a.Meta.WritingHistory) != 2 || a.Meta.WritingHistory[1].Saves != 2 {
		t.Fatalf("coalesce: %+v", a.Meta.WritingHistory)
	}
	if !reflect.DeepEqual(a.Meta.WritingHistory[1].Changes, []string{"content", "title"}) {
		t.Fatalf("changes: %+v", a.Meta.WritingHistory[1])
	}
	before, err := os.ReadFile(filepath.Join(a.Dir, MetaFileName))
	if err != nil {
		t.Fatal(err)
	}
	save(`{"title":"新的标题","milkContent":"第二段","savedAt":9999999999999,"writingAction":{"kind":"auto","sessionId":"a"}}`)
	after, err := os.ReadFile(filepath.Join(a.Dir, MetaFileName))
	if err != nil {
		t.Fatal(err)
	}
	if string(before) != string(after) {
		t.Fatal("unchanged autosave rewrote metadata/history")
	}
	a = save(`{"writingAction":{"kind":"save","sessionId":"a"}}`)
	if a.Meta.WritingHistory[2].Kind != "saved" {
		t.Fatal("manual checkpoint missing")
	}
	a, err = New(s.Root()).Load(key)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := a.DraftJSON()
	if err != nil {
		t.Fatal(err)
	}
	var events []WritingEvent
	if err = json.Unmarshal(decodeDraft(t, raw)["writingHistory"], &events); err != nil {
		t.Fatal(err)
	}
	if len(events) != 3 {
		t.Fatalf("readback: %+v", events)
	}
	if strings.Contains(raw, "writingAction") {
		t.Fatal("transient action persisted")
	}
}

func TestWritingHistorySessionBoundaries(t *testing.T) {
	base := Meta{Key: "story_editor_a", Title: "title", WritingHistory: []WritingEvent{{ID: "old", Kind: "writing", SessionID: "a", StartedAt: 1000, At: 1000, Saves: 1, Changes: []string{"title"}}}}
	for _, tc := range []struct {
		name    string
		at      int64
		session string
		want    int
	}{
		{"continuous", 2000, "a", 1},
		{"new session", 2000, "b", 2},
		{"idle", 1001 + (30 * time.Minute).Milliseconds(), "a", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := Article{Meta: base, bodyChanged: true}
			a.recordWriting(base, nil, writingAction{Kind: "auto", SessionID: tc.session}, tc.at)
			if len(a.Meta.WritingHistory) != tc.want {
				t.Fatalf("events: %+v", a.Meta.WritingHistory)
			}
			if base.WritingHistory[0].Saves != 1 || len(base.WritingHistory[0].Changes) != 1 {
				t.Fatal("mutated previous history")
			}
		})
	}
}

func TestWritingHistoryPublicationAndPull(t *testing.T) {
	s := newTestStore(t)
	key := "story_editor_history"
	save := func(raw string) *Article {
		t.Helper()
		a, err := s.Save(key, decodeDraft(t, raw))
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	save(`{"title":"Article","editorType":"milkdown","milkContent":"body"}`)
	a := save(`{"remoteRefs":{"mo":{"isPublished":true}},"writingAction":{"kind":"publish","target":"mo"}}`)
	last := a.Meta.WritingHistory[len(a.Meta.WritingHistory)-1]
	if last.Kind != "published" || last.Target != "mo" || last.Public == nil || !*last.Public {
		t.Fatalf("publication: %+v", last)
	}
	a = save(`{"milkContent":"new body"}`)
	if a.Meta.WritingHistory[len(a.Meta.WritingHistory)-1].Kind != "writing_after_publish" {
		t.Fatal("post publication edit missing")
	}
	a = save(`{"milkContent":"remote body","remoteRefs":{"mo":{"isPublished":false}},"writingAction":{"kind":"pull","target":"mo"}}`)
	if a.Meta.WritingHistory[len(a.Meta.WritingHistory)-1].Kind != "pulled" {
		t.Fatal("pull mislabeled as writing")
	}
	n := len(a.Meta.WritingHistory)
	a = save(`{"cloudSynced":true,"remotePhotoIds":{"mo":{"one":"remote"}}}`)
	if len(a.Meta.WritingHistory) != n {
		t.Fatal("sync-only metadata created writing activity")
	}
}

func TestWritingHistoryStartsNowForExistingArticle(t *testing.T) {
	old := Meta{Key: "story_editor_existing", Title: "old", CreatedAt: "2020-01-01"}
	a := Article{Meta: old, bodyChanged: true}
	a.recordWriting(old, nil, writingAction{Kind: "auto"}, 12345)
	if len(a.Meta.WritingHistory) != 2 || a.Meta.WritingHistory[0].Kind != "recording_started" || a.Meta.WritingHistory[0].At != 12345 {
		t.Fatalf("fabricated past history: %+v", a.Meta.WritingHistory)
	}
}

func TestWritingHistoryInvalidSaveDoesNotAddEvent(t *testing.T) {
	s := newTestStore(t)
	key := "story_editor_failed"
	a, err := s.Save(key, decodeDraft(t, `{"title":"keep"}`))
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(filepath.Join(a.Dir, MetaFileName))
	if err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{`{"title":"bad","writingAction":{"kind":"erase"}}`, `{"title":"bad","writingAction":{"kind":"publish","target":"unknown"}}`, `{"title":"bad","editorType":"invalid","writingAction":{"kind":"save"}}`} {
		if _, err := s.Save(key, decodeDraft(t, raw)); err == nil {
			t.Fatal("invalid write accepted")
		}
	}
	after, err := os.ReadFile(filepath.Join(a.Dir, MetaFileName))
	if err != nil {
		t.Fatal(err)
	}
	if string(before) != string(after) {
		t.Fatal("failed write altered saved history")
	}
}

func TestWritingChangesHandlesRemovedAssets(t *testing.T) {
	previous := Meta{Extra: map[string]json.RawMessage{"photoIds": json.RawMessage(`["photo"]`)}}
	current := Meta{Extra: map[string]json.RawMessage{"photoIds": json.RawMessage(`[]`)}}
	changes := writingChanges(previous, current, false, []Link{{EntryID: "asset"}}, nil)
	if !reflect.DeepEqual(changes, []string{"photos"}) {
		t.Fatal(changes)
	}
}

func TestWritingHistoryManualEditAfterPublishAndRename(t *testing.T) {
	s := newTestStore(t)
	key := "story_editor_before_rename"
	_, err := s.Save(key, decodeDraft(t, `{"title":"title","remoteRefs":{"site":{"isPublished":true}}}`))
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.Save(key, decodeDraft(t, `{"title":"new title","writingAction":{"kind":"save"}}`))
	if err != nil {
		t.Fatal(err)
	}
	event := a.Meta.WritingHistory[len(a.Meta.WritingHistory)-1]
	if !event.AfterPublish || event.Kind != "saved" {
		t.Fatalf("manual edit: %+v", event)
	}
	if err := s.Rename(key, "story_editor_renamed", "renamed"); err != nil {
		t.Fatal(err)
	}
	reloaded, err := s.Load("story_editor_renamed")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(a.Meta.WritingHistory, reloaded.Meta.WritingHistory) {
		t.Fatal("rename lost history")
	}
}
