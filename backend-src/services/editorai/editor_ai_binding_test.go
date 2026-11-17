package editorai

import (
	"bytes"
	"encoding/json"
	"testing"
)

// These are the JSON values sent through the generated Wails v3 bindings.
// In particular, numeric arrays must not be decoded as the old byte transport.
func TestEditorAiMessageInputsPreserveJSONMetadata(t *testing.T) {
	cases := []string{
		`{"label":"中文图片","usage":{"input":0},"enabled":false}`,
		`[0,127,255]`,
		`["image",{"index":1}]`,
		`"plain text"`,
		`null`,
		`false`,
		`0`,
	}
	for _, metadata := range cases {
		t.Run(metadata, func(t *testing.T) {
			payload := []byte(`{"metadata":` + metadata + `}`)
			var appendInput EditorAiMessageAppendInput
			var finishInput EditorAiMessageFinishInput
			if err := json.Unmarshal(payload, &appendInput); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(payload, &finishInput); err != nil {
				t.Fatal(err)
			}
			for name, raw := range map[string]json.RawMessage{"append": appendInput.Metadata, "finish": finishInput.Metadata} {
				if !bytes.Equal(raw, []byte(metadata)) {
					t.Fatalf("%s metadata changed: got %s, want %s", name, raw, metadata)
				}
				if _, err := validateEditorAiMetadata(raw); err != nil {
					t.Fatalf("%s valid JSON rejected: %v", name, err)
				}
			}
		})
	}
}

func TestEditorAiMessageInputsDistinguishAbsentAndNullMetadata(t *testing.T) {
	var appendInput EditorAiMessageAppendInput
	var finishInput EditorAiMessageFinishInput
	if err := json.Unmarshal([]byte(`{}`), &appendInput); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(`{}`), &finishInput); err != nil {
		t.Fatal(err)
	}
	if appendInput.Metadata != nil || finishInput.Metadata != nil {
		t.Fatal("omitted metadata must remain absent")
	}
	if err := json.Unmarshal([]byte(`{"metadata":null}`), &finishInput); err != nil {
		t.Fatal(err)
	}
	if string(finishInput.Metadata) != "null" {
		t.Fatal("explicit null must remain distinct from absent metadata")
	}
}
