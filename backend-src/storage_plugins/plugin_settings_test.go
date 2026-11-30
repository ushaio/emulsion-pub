package storage_plugins

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newPluginSwitchTestManager(t *testing.T) *Manager {
	t.Helper()
	manager, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager.SetDeveloperMode(true)
	return manager
}

func installTestPlugin(t *testing.T, manager *Manager, name string) PluginDescriptor {
	t.Helper()
	path, err := filepath.Abs(filepath.Join("../../mo-gallery-plugin/plugins", name))
	if err != nil {
		t.Fatal(err)
	}
	descriptor, err := manager.InstallPlugin(path)
	if err != nil {
		t.Fatal(err)
	}
	return descriptor
}

func descriptorEnabled(plugins []PluginDescriptor, id string) (bool, bool) {
	for _, plugin := range plugins {
		if plugin.ID == id {
			return plugin.Enabled, true
		}
	}
	return false, false
}

// TestPluginSwitchBlocksStoragePlugin covers the storage side of the
// plugin-level switch: the sources stay configured and listed, but no runtime
// may start and the switch survives a manager restart.
func TestPluginSwitchBlocksStoragePlugin(t *testing.T) {
	configDir := t.TempDir()
	manager, err := NewManager(configDir)
	if err != nil {
		t.Fatal(err)
	}
	manager.SetDeveloperMode(true)
	path, err := filepath.Abs("../../mo-gallery-plugin/plugins/s3")
	if err != nil {
		t.Fatal(err)
	}
	descriptor, err := manager.InstallPlugin(path)
	if err != nil {
		t.Fatal(err)
	}
	source, err := manager.CreateSource(SourceInput{Name: "S3", PluginID: descriptor.ID, Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	if !manager.PluginEnabled(descriptor.ID) {
		t.Fatal("installed plugin starts disabled")
	}
	if enabled, ok := descriptorEnabled(manager.ListPlugins(), descriptor.ID); !ok || !enabled {
		t.Fatal("descriptor missing or disabled by default")
	}
	if !source.PluginEnabled {
		t.Fatal("fresh source reports a disabled plugin")
	}

	if err = manager.SetPluginEnabled(descriptor.ID, false); err != nil {
		t.Fatal(err)
	}
	if manager.PluginEnabled(descriptor.ID) {
		t.Fatal("plugin still enabled after the switch")
	}
	if enabled, ok := descriptorEnabled(manager.ListPlugins(), descriptor.ID); !ok || enabled {
		t.Fatal("descriptor did not follow the plugin switch")
	}
	for _, listed := range manager.ListSources() {
		if listed.ID == source.ID && (listed.PluginEnabled || !listed.PluginInstalled) {
			t.Fatalf("source DTO did not follow the plugin switch: %+v", listed)
		}
	}
	// The disabling runtime stop must not leave a live runtime behind either.
	if _, _, err = manager.runtimeForSource(ctx, source.ID); err == nil || !strings.Contains(err.Error(), "storage plugin is disabled") {
		t.Fatalf("runtimeForSource: %v", err)
	}
	if _, err = manager.TestSourceConfig(ctx, descriptor.ID, "", nil, nil); err == nil || !strings.Contains(err.Error(), "storage plugin is disabled") {
		t.Fatalf("TestSourceConfig: %v", err)
	}
	if _, err = os.Stat(filepath.Join(configDir, "config", pluginSettingsFileName)); err != nil {
		t.Fatalf("settings file: %v", err)
	}
	reopened, err := NewManager(configDir)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.PluginEnabled(descriptor.ID) {
		t.Fatal("plugin switch did not survive a restart")
	}
	if err = manager.SetPluginEnabled(descriptor.ID, true); err != nil {
		t.Fatal(err)
	}
	if !manager.PluginEnabled(descriptor.ID) {
		t.Fatal("plugin still disabled after re-enabling")
	}
	if enabled, ok := descriptorEnabled(manager.ListPlugins(), descriptor.ID); !ok || !enabled {
		t.Fatal("descriptor did not follow the re-enable")
	}
	if err = manager.SetPluginEnabled("not-installed-plugin", false); err == nil {
		t.Fatal("unknown plugin accepted")
	}
	if err = manager.SetPluginEnabled("../escape", false); err == nil {
		t.Fatal("invalid plugin id accepted")
	}
}

// TestPluginSwitchSilencesLibraryExtension covers the library/image-preview
// side: the plugin switch outranks the per-extension switch without rewriting
// it, so re-enabling the plugin restores whatever the extension setting said.
func TestPluginSwitchSilencesLibraryExtension(t *testing.T) {
	manager := newPluginSwitchTestManager(t)
	descriptor := installTestPlugin(t, manager, "image-similarity")
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	if err := manager.SetLibraryExtensionEnabled(descriptor.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.LibraryPluginVersion(descriptor.ID); err != nil {
		t.Fatal(err)
	}
	if err := manager.SetPluginEnabled(descriptor.ID, false); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.LibraryPluginVersion(descriptor.ID); err == nil {
		t.Fatal("disabled plugin reported a usable library extension")
	}
	listed := manager.ListLibraryExtensions(ctx)
	if len(listed) != 1 || listed[0].PluginID != descriptor.ID || listed[0].Enabled || len(listed[0].Commands) != 0 {
		t.Fatalf("disabled plugin advertised commands: %+v", listed)
	}
	manager.mu.Lock()
	extensionDisabled := manager.libraryDisabled[descriptor.ID]
	manager.mu.Unlock()
	if extensionDisabled {
		t.Fatal("the plugin switch rewrote the extension setting")
	}
	if err := manager.SetPluginEnabled(descriptor.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.LibraryPluginVersion(descriptor.ID); err != nil {
		t.Fatalf("re-enabled plugin unusable: %v", err)
	}
}
