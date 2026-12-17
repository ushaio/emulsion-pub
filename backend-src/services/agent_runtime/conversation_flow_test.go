package agent_runtime

import (
	"encoding/json"
	"testing"
)

func TestExternalMessageIdentity(t *testing.T) {
	cases := []struct {
		name    string
		adapter externalAdapter
		lines   []string
	}{
		{"codex", &codexAdapter{}, []string{
			`{"type":"item.completed","item":{"id":"a","type":"agent_message","text":"检查中"}}`,
			`{"type":"item.completed","item":{"id":"b","type":"agent_message","text":"完成"}}`,
			`{"type":"turn.completed"}`,
		}},
		{"claude", &claudeAdapter{}, []string{
			`{"type":"assistant","message":{"content":[{"type":"text","text":"检查中"}]}}`,
			`{"type":"assistant","message":{"content":[{"type":"text","text":"完成"}]}}`,
			`{"type":"result","result":"完成"}`,
		}},
		{"opencode", &openCodeAdapter{}, []string{
			`{"type":"text","part":{"id":"a","text":"检查中"}}`,
			`{"type":"text","part":{"id":"b","text":"完成"}}`,
			`{"type":"step_finish","part":{"reason":"stop"}}`,
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			events := collect(t, c.adapter, c.lines...)
			var ids []string
			for _, event := range events {
				if event.Kind != EventMessageChunk && event.Kind != EventMessageFinal {
					continue
				}
				encoded, _ := json.Marshal(event)
				var value map[string]any
				_ = json.Unmarshal(encoded, &value)
				id, _ := value["messageId"].(string)
				if id == "" {
					t.Fatal("message identity missing", string(encoded))
				}
				ids = append(ids, id)
			}
			if len(ids) != 3 || ids[0] == ids[1] || ids[1] != ids[2] {
				t.Fatalf("message/final correlation: %v", ids)
			}
		})
	}
}

func TestCodexCommentaryIsNotFinal(t *testing.T) {
	adapter := &codexAdapter{}
	events := collect(t, adapter,
		`{"type":"item.started","item":{"id":"a","type":"agent_message","phase":"commentary"}}`,
		`{"type":"item.completed","item":{"id":"a","type":"agent_message","phase":"commentary","text":"检查中"}}`,
		`{"type":"turn.completed"}`,
	)
	for _, event := range events {
		if event.Kind == EventToolCall || event.Kind == EventMessageFinal {
			t.Fatalf("commentary promoted: %#v", event)
		}
	}
	if adapter.FinalText() != "" {
		t.Fatal("commentary became final text")
	}
}

func TestClaudeInterleavedTextAndFinalCorrection(t *testing.T) {
	adapter := &claudeAdapter{}
	events := collect(t, adapter,
		`{"type":"assistant","message":{"content":[{"type":"text","text":"先检查"},{"type":"tool_use","id":"read","name":"Read","input":{}},{"type":"text","text":"原答复"}]}}`,
		`{"type":"result","result":"修正后的答复"}`,
	)
	if events[0].MessageID == events[2].MessageID {
		t.Fatal("text across a tool shares one ID")
	}
	final := events[len(events)-1]
	if final.MessageID != events[2].MessageID || final.Text != "修正后的答复" {
		t.Fatalf("final correction did not retain identity: %#v", final)
	}
}
