package storage_plugins

import (
	"strings"
	"testing"

	"mo-gallery-desktop/plugin_core"
)

// uiSpecManifest builds a minimal valid storage+ui manifest; callers mutate it
// to exercise one rejection rule at a time.
func uiSpecManifest() Manifest {
	return Manifest{
		ID:      "example.storage",
		Version: "1.0.0",
		Type:    PluginTypeNode,
		Runtime: RuntimeNode22,
		Entry:   "dist/main.js",
		Contributions: []plugin_core.Contribution{
			{Domain: "storage", APIVersion: "1", Capabilities: []string{"plugin.health", "source.validate"}},
			{Domain: "ui", APIVersion: "1", Capabilities: []string{uiCapabilityConfig}},
		},
		UI: &UISpec{Entry: "ui/index.html"},
	}
}

func TestNormalizeManifestAcceptsUIConfigSurface(t *testing.T) {
	manifest := uiSpecManifest()
	if err := normalizeManifest(&manifest); err != nil {
		t.Fatalf("valid ui manifest rejected: %v", err)
	}
	if manifest.UI == nil || manifest.UI.Entry != "ui/index.html" {
		t.Fatalf("ui entry not preserved: %#v", manifest.UI)
	}
	if hasUnsupportedContribution(manifest) {
		t.Error("ui@1 must count as a supported contribution domain")
	}
}

func TestNormalizeManifestNormalizesUIEntry(t *testing.T) {
	manifest := uiSpecManifest()
	manifest.UI = &UISpec{Entry: `ui/./index.html`}
	if err := normalizeManifest(&manifest); err != nil {
		t.Fatalf("valid ui manifest rejected: %v", err)
	}
	// The asset handler cleans the request path and compares it to the entry, so
	// an unclean stored entry would answer 404 for every asset.
	if manifest.UI.Entry != "ui/index.html" {
		t.Errorf("entry = %q, want ui/index.html", manifest.UI.Entry)
	}
}

func TestNormalizeManifestRejectsInvalidUISurfaces(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*Manifest)
		want   string
	}{
		{
			name:   "missing ui contribution",
			mutate: func(m *Manifest) { m.Contributions = m.Contributions[:1] },
			want:   "requires a ui@1 contribution",
		},
		{
			name: "wrong api version",
			mutate: func(m *Manifest) {
				m.Contributions[1].APIVersion = "2"
			},
			want: "requires a ui@1 contribution",
		},
		{
			name: "wrong capability",
			mutate: func(m *Manifest) {
				m.Contributions[1].Capabilities = []string{"config"}
			},
			want: "requires exactly the ui.config capability",
		},
		{
			name: "extra capability",
			mutate: func(m *Manifest) {
				m.Contributions[1].Capabilities = []string{uiCapabilityConfig, "ui.network"}
			},
			want: "requires exactly the ui.config capability",
		},
		{
			name:   "empty entry",
			mutate: func(m *Manifest) { m.UI = &UISpec{Entry: "  "} },
			want:   "ui entry is required",
		},
		{
			name:   "non html entry",
			mutate: func(m *Manifest) { m.UI = &UISpec{Entry: "ui/main.js"} },
			want:   "must be an HTML file",
		},
		{
			name:   "parent traversal",
			mutate: func(m *Manifest) { m.UI = &UISpec{Entry: "../outside/index.html"} },
			want:   "inside the plugin directory",
		},
		{
			name:   "absolute path",
			mutate: func(m *Manifest) { m.UI = &UISpec{Entry: "/etc/index.html"} },
			want:   "inside the plugin directory",
		},
	}
	for _, testCase := range cases {
		manifest := uiSpecManifest()
		testCase.mutate(&manifest)
		err := normalizeManifest(&manifest)
		if err == nil {
			t.Errorf("%s: expected rejection", testCase.name)
			continue
		}
		if !strings.Contains(err.Error(), testCase.want) {
			t.Errorf("%s: error = %q, want it to mention %q", testCase.name, err.Error(), testCase.want)
		}
	}
}

func TestNormalizeManifestAcceptsUIAlongsideRuntimePermissions(t *testing.T) {
	// The official s3-compatible plugin declares network:configured-endpoint for
	// its runtime process and also ships a UI. permissions describes the process,
	// not the interface — the iframe sandbox and its CSP are what constrain the
	// interface — so declaring one must not disqualify a plugin from ui@1.
	manifest := uiSpecManifest()
	manifest.Permissions = []string{"network:configured-endpoint"}
	if err := normalizeManifest(&manifest); err != nil {
		t.Fatalf("ui manifest with runtime permissions rejected: %v", err)
	}
	if manifest.UI == nil {
		t.Error("ui entry must survive normalization")
	}
}

func TestManifestWithoutUIStaysValid(t *testing.T) {
	manifest := uiSpecManifest()
	manifest.UI = nil
	manifest.Contributions = manifest.Contributions[:1]
	if err := normalizeManifest(&manifest); err != nil {
		t.Fatalf("storage-only manifest rejected: %v", err)
	}
	if manifest.UI != nil {
		t.Error("a manifest without a ui entry must not gain one")
	}
}
