package storage_plugins

import (
	"encoding/json"
	"strings"
	"testing"

	"mo-gallery-desktop/plugin_core"
)

func TestFilePreviewGenericResult(t *testing.T) {
	for _, value := range []string{`{"tree":[{"value":1}],"pages":2}`, `[]`, `null`, `""`} {
		if err := validateFilePreviewResult(json.RawMessage(value)); err != nil {
			t.Fatalf("generic JSON rejected: %s: %v", value, err)
		}
	}
	for _, value := range []string{`{broken`, `"` + strings.Repeat("x", FilePreviewMaxResultBytes) + `"`} {
		if validateFilePreviewResult(json.RawMessage(value)) == nil {
			t.Fatal("invalid/oversized JSON accepted")
		}
	}
}

func TestFilePreviewRequiresOwnUI(t *testing.T) {
	manifest := uiSpecManifest()
	manifest.Contributions = []plugin_core.Contribution{{Domain: "file-preview", APIVersion: "1", Capabilities: []string{"preview"}}}
	if err := normalizeManifest(&manifest); err != nil {
		t.Fatal(err)
	}
	manifest.UI = nil
	if normalizeManifest(&manifest) == nil {
		t.Fatal("accepted viewer without UI")
	}
	manifest.UI = &UISpec{Entry: "ui/index.html"}
	manifest.Contributions = append(manifest.Contributions, plugin_core.Contribution{Domain: "ui", APIVersion: "1", Capabilities: []string{"ui.config"}})
	if normalizeManifest(&manifest) == nil {
		t.Fatal("accepted configuration bridge on file viewer")
	}
}

func TestFilePreviewInvokeRequest(t *testing.T) {
	for _, method := range []string{"", "a/b", strings.Repeat("x", 65)} {
		if validateFilePreviewCall(FilePreviewCall{Method: method, PluginVersion: "1.0.0", Params: json.RawMessage(`{}`)}) == nil {
			t.Fatal("invalid method accepted", method)
		}
	}
	if err := validateFilePreviewCall(FilePreviewCall{Method: "tree.expand", PluginVersion: "1.0.0", Params: json.RawMessage(`{"node":42}`)}); err != nil {
		t.Fatal(err)
	}
}
