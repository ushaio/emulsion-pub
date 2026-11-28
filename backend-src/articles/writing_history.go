package articles

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"time"
)

type WritingEvent struct {
	ID           string   `json:"id"`
	Kind         string   `json:"kind"`
	StartedAt    int64    `json:"startedAt"`
	At           int64    `json:"at"`
	Title        string   `json:"title"`
	SessionID    string   `json:"sessionId,omitempty"`
	Changes      []string `json:"changes,omitempty"`
	Saves        int      `json:"saves,omitempty"`
	Target       string   `json:"target,omitempty"`
	Public       *bool    `json:"public,omitempty"`
	AfterPublish bool     `json:"afterPublish,omitempty"`
}

type writingAction struct {
	Kind      string `json:"kind"`
	SessionID string `json:"sessionId,omitempty"`
	Target    string `json:"target,omitempty"`
}

func parseWritingAction(payload map[string]json.RawMessage) (writingAction, error) {
	var action writingAction
	if raw, ok := payload["writingAction"]; ok {
		if err := json.Unmarshal(raw, &action); err != nil {
			return action, errors.New("invalid writing action")
		}
		switch action.Kind {
		case "auto", "save":
		case "publish", "pull":
			if action.Target != "site" && action.Target != "mo" {
				return action, errors.New("invalid writing action target")
			}
		default:
			return action, errors.New("invalid writing action kind")
		}
	}
	return action, nil
}

func writingChanges(previous Meta, current Meta, bodyChanged bool, oldLinks, newLinks []Link) []string {
	var changes []string
	if bodyChanged || previous.EditorType != current.EditorType {
		changes = append(changes, "content")
	}
	if previous.Title != current.Title {
		changes = append(changes, "title")
	}
	if previous.Category != current.Category || previous.Tags != current.Tags || previous.ContentDate != current.ContentDate || previous.CreatedAt != current.CreatedAt {
		changes = append(changes, "details")
	}
	for _, field := range []struct{ key, label string }{
		{"coverPhotoId", "cover"}, {"pendingCoverId", "cover"}, {"coverCrop", "cover"},
		{"photoIds", "photos"}, {"storyDate", "details"},
	} {
		if !jsonEqual(previous.Extra[field.key], current.Extra[field.key]) && !slices.Contains(changes, field.label) {
			changes = append(changes, field.label)
		}
	}
	if len(oldLinks) != len(newLinks) {
		if !slices.Contains(changes, "photos") {
			changes = append(changes, "photos")
		}
	} else {
		for i := range oldLinks {
			left, right := oldLinks[i], newLinks[i]
			left.UpdatedAt, right.UpdatedAt = 0, 0
			left.Status, right.Status = "", ""
			left.CloudPhotoID, right.CloudPhotoID = "", ""
			if !reflect.DeepEqual(left, right) && !slices.Contains(changes, "photos") {
				changes = append(changes, "photos")
			}
		}
	}
	return changes
}

func jsonEqual(left, right json.RawMessage) bool {
	var a, b any
	if len(left) > 0 {
		if err := json.Unmarshal(left, &a); err != nil {
			return false
		}
	}
	if len(right) > 0 {
		if err := json.Unmarshal(right, &b); err != nil {
			return false
		}
	}
	return reflect.DeepEqual(a, b)
}

func (a *Article) recordWriting(previous Meta, oldLinks []Link, action writingAction, now int64) {
	changes := writingChanges(previous, a.Meta, a.bodyChanged, oldLinks, a.Links)
	if len(changes) == 0 && action.Kind != "save" && action.Kind != "publish" && action.Kind != "pull" && previous.Key != "" {
		return
	}
	a.Meta.WritingHistory = append([]WritingEvent(nil), previous.WritingHistory...)
	appendEvent := func(kind string) {
		a.Meta.WritingHistory = append(a.Meta.WritingHistory, WritingEvent{
			ID: fmt.Sprintf("%d-%d", now, len(a.Meta.WritingHistory)), Kind: kind,
			StartedAt: now, At: now, Title: a.Meta.Title, SessionID: action.SessionID,
		})
	}
	if len(a.Meta.WritingHistory) == 0 {
		if previous.Key == "" && action.Kind != "pull" {
			appendEvent("created")
		} else {
			appendEvent("recording_started")
		}
	}
	if action.Kind == "publish" || action.Kind == "pull" {
		if action.Kind == "publish" {
			appendEvent("published")
		} else {
			appendEvent("pulled")
		}
		last := &a.Meta.WritingHistory[len(a.Meta.WritingHistory)-1]
		last.Target = action.Target
		var refs map[string]struct {
			IsPublished bool `json:"isPublished"`
		}
		if json.Unmarshal(a.Meta.Extra["remoteRefs"], &refs) == nil {
			if ref, ok := refs[action.Target]; ok {
				last.Public = &ref.IsPublished
			}
		}
		return
	}
	if action.Kind == "save" {
		appendEvent("saved")
		last := &a.Meta.WritingHistory[len(a.Meta.WritingHistory)-1]
		last.Changes = changes
		last.AfterPublish = len(changes) > 0 && hasPublishedTarget(previous)
		return
	}
	if previous.Key == "" || len(changes) == 0 {
		return
	}
	kind := "writing"
	if hasPublishedTarget(previous) {
		kind = "writing_after_publish"
	}
	last := &a.Meta.WritingHistory[len(a.Meta.WritingHistory)-1]
	if last.Kind != kind || last.SessionID != action.SessionID || now < last.At || now-last.At > (30*time.Minute).Milliseconds() {
		appendEvent(kind)
		last = &a.Meta.WritingHistory[len(a.Meta.WritingHistory)-1]
	}
	last.At, last.Title = now, a.Meta.Title
	last.Saves++
	last.Changes = slices.Clone(last.Changes)
	for _, change := range changes {
		if !slices.Contains(last.Changes, change) {
			last.Changes = append(last.Changes, change)
		}
	}
}

func hasPublishedTarget(meta Meta) bool {
	var refs map[string]struct {
		IsPublished bool `json:"isPublished"`
	}
	if json.Unmarshal(meta.Extra["remoteRefs"], &refs) != nil {
		return false
	}
	for _, ref := range refs {
		if ref.IsPublished {
			return true
		}
	}
	return false
}
