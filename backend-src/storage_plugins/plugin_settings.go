package storage_plugins

import (
	"encoding/json"
	"errors"
	"io"
	"mo-gallery-desktop/appdata"
	"os"
	"path/filepath"
)

// pluginSettingsFileName stores the plugin-level enable switch next to the
// per-extension settings. Disabling a plugin is coarser than disabling one of
// its extensions: it also silences the plugin's storage sources and its
// image-preview contribution, while keeping every configuration in place.
const pluginSettingsFileName = "plugin-settings.json"

// loadPluginSettingsLocked lazily reads the disabled-plugin map. The file holds
// a {pluginID: true} map; a missing file means "nothing disabled".
func (m *Manager) loadPluginSettingsLocked() error {
	if m.pluginDisabled != nil {
		return nil
	}
	file, err := os.Open(filepath.Join(appdata.New(m.configDir).Config, pluginSettingsFileName))
	if os.IsNotExist(err) {
		m.pluginDisabled = map[string]bool{}
		return nil
	}
	if err != nil {
		return err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, 65537))
	if err != nil {
		return err
	}
	if len(data) > 65536 {
		return errors.New("plugin settings too large")
	}
	var settings map[string]bool
	if err = json.Unmarshal(data, &settings); err != nil {
		return err
	}
	if settings == nil {
		settings = map[string]bool{}
	}
	m.pluginDisabled = settings
	return nil
}

// PluginEnabled reports whether an installed plugin is currently enabled.
// An unreadable settings file keeps the plugin enabled: a damaged file must
// never silently disable every installed plugin.
func (m *Manager) PluginEnabled(pluginID string) bool {
	if m == nil || !validPluginID(pluginID) {
		return true
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.loadPluginSettingsLocked(); err != nil {
		return true
	}
	return !m.pluginDisabled[pluginID]
}

// disabledPluginIDs returns the set of disabled plugin ids for bulk lookups
// (catalog listing, source listing). Returning nil on a read error keeps the
// same "readable failure disables nothing" rule as PluginEnabled.
func (m *Manager) disabledPluginIDs() map[string]bool {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.loadPluginSettingsLocked(); err != nil {
		return nil
	}
	if len(m.pluginDisabled) == 0 {
		return nil
	}
	disabled := make(map[string]bool, len(m.pluginDisabled))
	for id, off := range m.pluginDisabled {
		if off {
			disabled[id] = true
		}
	}
	return disabled
}

// SetPluginEnabled turns an installed plugin on or off. Disabling stops every
// runtime it owns (storage sources and library extensions) so the switch takes
// effect immediately instead of at the next restart.
func (m *Manager) SetPluginEnabled(pluginID string, enabled bool) error {
	if m == nil || !validPluginID(pluginID) {
		return errors.New("invalid plugin id")
	}
	if !m.PluginInstalled(pluginID) {
		return errors.New("plugin not installed")
	}
	m.mu.Lock()
	if err := m.loadPluginSettingsLocked(); err != nil {
		m.mu.Unlock()
		return err
	}
	settings := map[string]bool{}
	for key, value := range m.pluginDisabled {
		settings[key] = value
	}
	settings[pluginID] = !enabled
	data, err := json.Marshal(settings)
	if err != nil {
		m.mu.Unlock()
		return err
	}
	if len(data) > 65536 {
		m.mu.Unlock()
		return errors.New("plugin settings limit exceeded")
	}
	path := filepath.Join(appdata.New(m.configDir).Config, pluginSettingsFileName)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		m.mu.Unlock()
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".plugin-settings-*")
	if err != nil {
		m.mu.Unlock()
		return err
	}
	name := file.Name()
	defer os.Remove(name)
	if _, err = file.Write(data); err != nil {
		file.Close()
		m.mu.Unlock()
		return err
	}
	if err = file.Sync(); err != nil {
		file.Close()
		m.mu.Unlock()
		return err
	}
	if err = file.Close(); err != nil {
		m.mu.Unlock()
		return err
	}
	if err = os.Rename(name, path); err != nil {
		m.mu.Unlock()
		return err
	}
	m.pluginDisabled = settings
	m.mu.Unlock()
	if !enabled {
		m.stopRuntimesForPlugin(pluginID)
	}
	return nil
}
