package storage_plugins

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"mo-gallery-desktop/appdata"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sync"
	"time"
)

// Library extensions have no storage Source, credential environment or file transfers.
// This is process separation, not an OS sandbox. Only trusted installed packages run.
type LibraryParameter struct {
	Locales LibraryLocales `json:"locales,omitempty"`
	Key     string         `json:"key"`
	Label   string         `json:"label"`
	Type    string         `json:"type"`
	Default any            `json:"default"`
	Minimum *float64       `json:"minimum,omitempty"`
	Maximum *float64       `json:"maximum,omitempty"`
}
type LibraryCommand struct {
	Locales          LibraryLocales       `json:"locales,omitempty"`
	Presentation     *LibraryPresentation `json:"presentation,omitempty"`
	Extension        *LibraryMetadata     `json:"extension,omitempty"`
	ID               string               `json:"id"`
	Title            string               `json:"title"`
	Description      string               `json:"description"`
	Parameters       []LibraryParameter   `json:"parameters"`
	ResultType       string               `json:"resultType"`
	AutoRunAfterScan bool                 `json:"autoRunAfterScan,omitempty"`
}
type LibraryExtension struct {
	Locales     LibraryLocales   `json:"locales,omitempty"`
	PluginID    string           `json:"pluginId"`
	Name        string           `json:"name"`
	Description string           `json:"description"`
	Commands    []LibraryCommand `json:"commands"`
	Enabled     bool             `json:"enabled"`
}
type LibraryImage struct {
	ID            string          `json:"id"`
	SourceVersion string          `json:"sourceVersion"`
	Pixels        []byte          `json:"pixels,omitempty"` // base64 32x32 grayscale, area-filtered by host
	Cache         json.RawMessage `json:"cache,omitempty"`
}
type LibraryMetric struct {
	Locales LibraryLocales `json:"locales,omitempty"`
	Label   string         `json:"label"`
	Value   string         `json:"value"`
}
type LibraryResultGroup struct {
	Locales     LibraryLocales  `json:"locales,omitempty"`
	ID          string          `json:"id"`
	Title       string          `json:"title,omitempty"`
	Description string          `json:"description,omitempty"`
	AssetIDs    []string        `json:"assetIds"`
	Metrics     []LibraryMetric `json:"metrics,omitempty"`
}
type LibraryRunRequest struct {
	Phase      string         `json:"phase"` // start, batch, finish, results
	CommandID  string         `json:"commandId,omitempty"`
	Parameters map[string]any `json:"parameters,omitempty"`
	Images     []LibraryImage `json:"images,omitempty"`
	Offset     int            `json:"offset,omitempty"`
	Limit      int            `json:"limit,omitempty"`
}
type LibraryRunResponse struct {
	Cache  map[string]json.RawMessage `json:"cache,omitempty"`
	Groups []LibraryResultGroup       `json:"groups,omitempty"`
	Total  int                        `json:"total"`
}
type LibraryRuntime struct {
	runtime           *pluginRuntime
	PluginID, Version string
	release           func()
	closeOnce         sync.Once
}

func (r *LibraryRuntime) Close() error {
	r.closeOnce.Do(func() {
		_ = r.runtime.stop()
		if r.release != nil {
			r.release()
		}
	})
	return nil
}
func (r *LibraryRuntime) Run(ctx context.Context, input LibraryRunRequest) (LibraryRunResponse, error) {
	var out LibraryRunResponse
	if err := ctx.Err(); err != nil {
		return out, err
	}
	switch input.Phase {
	case "start", "batch", "finish", "results":
	default:
		return out, errors.New("invalid library phase")
	}
	if len(input.Images) > 32 || input.Offset < 0 || input.Limit < 0 || input.Limit > 32 {
		return out, errors.New("library request limit exceeded")
	}
	data, err := json.Marshal(input)
	if err != nil || len(data) > 256*1024 {
		return out, errors.New("library request payload exceeded")
	}
	deadline, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	stop := context.AfterFunc(deadline, func() { _ = r.Close() })
	defer stop()
	err = r.runtime.request(deadline, "library.run", input, &out)
	return out, err
}

func ValidateLibraryParameters(command LibraryCommand, input map[string]any) (map[string]any, error) {
	if len(input) > 16 || len(command.Parameters) > 16 {
		return nil, errors.New("too many parameters")
	}
	out := make(map[string]any, len(command.Parameters))
	for _, p := range command.Parameters {
		if err := ValidateLibraryLocales(p.Locales, "label"); err != nil {
			return nil, err
		}
		if p.Key == "" || len(p.Key) > 64 {
			return nil, errors.New("invalid parameter key")
		}
		if len(p.Label) > 128 || (p.Minimum != nil && (math.IsNaN(*p.Minimum) || math.IsInf(*p.Minimum, 0))) || (p.Maximum != nil && (math.IsNaN(*p.Maximum) || math.IsInf(*p.Maximum, 0))) || (p.Minimum != nil && p.Maximum != nil && *p.Minimum > *p.Maximum) {
			return nil, errors.New("invalid parameter schema")
		}
		if _, exists := out[p.Key]; exists {
			return nil, errors.New("duplicate parameter")
		}
		value, ok := input[p.Key]
		if !ok {
			value = p.Default
		}
		switch p.Type {
		case "integer", "number":
			encoded, err := json.Marshal(value)
			if err != nil {
				return nil, errors.New("invalid number")
			}
			var n float64
			if json.Unmarshal(encoded, &n) != nil || value == nil || math.IsNaN(n) || math.IsInf(n, 0) || (p.Type == "integer" && n != math.Trunc(n)) {
				return nil, fmt.Errorf("invalid numeric parameter: %s", p.Key)
			}
			if (p.Minimum != nil && n < *p.Minimum) || (p.Maximum != nil && n > *p.Maximum) {
				return nil, fmt.Errorf("parameter outside bounds: %s", p.Key)
			}
			value = n
		case "boolean":
			if _, ok := value.(bool); !ok {
				return nil, errors.New("invalid boolean parameter")
			}
		case "string":
			if v, ok := value.(string); !ok || len(v) > 1024 {
				return nil, errors.New("invalid string parameter")
			}
		default:
			return nil, errors.New("unsupported parameter type")
		}
		out[p.Key] = value
	}
	for key := range input {
		if _, ok := out[key]; !ok {
			return nil, fmt.Errorf("unknown parameter: %s", key)
		}
	}
	return out, nil
}
func validateLibraryCommands(commands []LibraryCommand) error {
	if len(commands) == 0 || len(commands) > 8 {
		return errors.New("invalid command count")
	}
	seen := map[string]bool{}
	for _, c := range commands {
		if err := ValidateLibraryLocales(c.Locales, "title", "description"); err != nil {
			return err
		}
		if c.Presentation != nil {
			p := c.Presentation
			if len(p.Help) > 2048 || len(p.ResultHint) > 2048 || len(p.EmptyMessage) > 2048 {
				return errors.New("presentation limit exceeded")
			}
			if err := ValidateLibraryLocales(p.Locales, "help", "resultHint", "emptyMessage"); err != nil {
				return err
			}
		}
		if c.Extension != nil {
			if len(c.Extension.Name) > 128 || len(c.Extension.Description) > 2048 {
				return errors.New("extension metadata limit exceeded")
			}
			if err := ValidateLibraryLocales(c.Extension.Locales, "name", "description"); err != nil {
				return err
			}
		}
		if c.ID == "" || len(c.ID) > 64 || seen[c.ID] || len(c.Title) > 128 || len(c.Description) > 2048 || c.ResultType != "asset-groups" {
			return errors.New("invalid library command")
		}
		seen[c.ID] = true
		if _, err := ValidateLibraryParameters(c, nil); err != nil {
			return err
		}
	}
	return nil
}

// LibraryPluginVersion checks the live installed catalog on every public task access.
func (m *Manager) LibraryPluginVersion(id string) (string, error) {
	return m.extensionPluginVersion(id, "library")
}

func (m *Manager) extensionPluginVersion(id, domain string) (string, error) {
	if m == nil {
		return "", errors.New("plugin manager unavailable")
	}
	m.mu.Lock()
	if err := m.loadLibrarySettingsLocked(); err != nil {
		m.mu.Unlock()
		return "", err
	}
	// The plugin-level switch outranks the per-extension switch: turning a whole
	// plugin off must silence its library commands even when its own extension
	// setting still says enabled.
	if err := m.loadPluginSettingsLocked(); err != nil {
		m.mu.Unlock()
		return "", err
	}
	disabled := m.libraryDisabled[id] || m.pluginDisabled[id]
	m.mu.Unlock()
	if disabled {
		return "", errors.New("library extension disabled")
	}
	for _, p := range m.ListPlugins() {
		if p.ID == id && p.Installed && p.RuntimeAvailable && descriptorSupportsContribution(p, domain, "1") && p.CompatibilityStatus == "compatible" && signatureUsable(p.SignatureStatus) {
			return p.Version, nil
		}
	}
	return "", errors.New("library extension unavailable")
}
func (m *Manager) loadLibrarySettingsLocked() error {
	if m.libraryDisabled != nil {
		return nil
	}
	file, err := os.Open(filepath.Join(appdata.New(m.configDir).Config, "library-extensions.json"))
	if os.IsNotExist(err) {
		m.libraryDisabled = map[string]bool{}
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
		return errors.New("extension settings too large")
	}
	var settings map[string]bool
	if err = json.Unmarshal(data, &settings); err != nil {
		return err
	}
	if settings == nil {
		settings = map[string]bool{}
	}
	m.libraryDisabled = settings
	return nil
}
func (m *Manager) SetLibraryExtensionEnabled(id string, enabled bool) error {
	if m == nil || !validPluginID(id) {
		return errors.New("invalid extension id")
	}
	found := false
	for _, p := range m.ListPlugins() {
		if p.ID == id && p.Installed && (descriptorSupportsContribution(p, "library", "1") || descriptorSupportsContribution(p, "image-preview", "1") || descriptorSupportsContribution(p, "file-preview", "1")) {
			found = true
			break
		}
	}
	if !found {
		return errors.New("extension not installed")
	}
	m.mu.Lock()
	var stopping []*LibraryRuntime
	defer func() {
		m.mu.Unlock()
		for _, runtime := range stopping {
			_ = runtime.Close()
		}
	}()
	if err := m.loadLibrarySettingsLocked(); err != nil {
		return err
	}
	settings := map[string]bool{}
	for key, value := range m.libraryDisabled {
		settings[key] = value
	}
	settings[id] = !enabled
	data, err := json.Marshal(settings)
	if err != nil {
		return err
	}
	if len(data) > 65536 {
		return errors.New("extension settings limit exceeded")
	}
	path := filepath.Join(appdata.New(m.configDir).Config, "library-extensions.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".library-extensions-*")
	if err != nil {
		return err
	}
	name := file.Name()
	defer os.Remove(name)
	if _, err = file.Write(data); err != nil {
		file.Close()
		return err
	}
	if err = file.Sync(); err != nil {
		file.Close()
		return err
	}
	if err = file.Close(); err != nil {
		return err
	}
	if err = os.Rename(name, path); err != nil {
		return err
	}
	m.libraryDisabled = settings
	if !enabled {
		for runtime := range m.libraryRuntimes {
			if runtime.PluginID == id {
				stopping = append(stopping, runtime)
			}
		}
	}
	return nil
}
func (m *Manager) OpenLibraryRuntime(ctx context.Context, id string) (*LibraryRuntime, []LibraryCommand, error) {
	return m.openLibraryRuntime(ctx, id, false)
}
func (m *Manager) openLibraryRuntime(ctx context.Context, id string, discovery bool) (*LibraryRuntime, []LibraryCommand, error) {
	return m.openExtensionRuntime(ctx, id, discovery, "library")
}

func (m *Manager) openExtensionRuntime(ctx context.Context, id string, discovery bool, domain string) (*LibraryRuntime, []LibraryCommand, error) {
	if domain != "library" && domain != "image-preview" && domain != "file-preview" {
		return nil, nil, errors.New("unsupported extension domain")
	}
	if m == nil {
		return nil, nil, errors.New("plugin manager unavailable")
	}
	ctx, cancelOpen := context.WithTimeout(ctx, 10*time.Second)
	defer cancelOpen()
	m.mu.Lock()
	if m.librarySlots == nil {
		m.librarySlots = make(chan struct{}, 2)
	}
	slots := m.librarySlots
	if m.libraryDiscoverySlots == nil {
		m.libraryDiscoverySlots = make(chan struct{}, 2)
	}
	if discovery {
		slots = m.libraryDiscoverySlots
	}
	epoch := m.libraryEpoch
	m.mu.Unlock()
	select {
	case slots <- struct{}{}:
	case <-ctx.Done():
		return nil, nil, ctx.Err()
	}
	owned := true
	defer func() {
		if owned {
			<-slots
		}
	}()
	version, err := m.extensionPluginVersion(id, domain)
	if err != nil {
		return nil, nil, err
	}
	for _, p := range m.ListPlugins() {
		if p.ID != id || p.Version != version {
			continue
		}
		if err = m.validateStartIntegrity(p.ManifestPath); err != nil {
			return nil, nil, err
		}
		manifest, e := readManifest(p.ManifestPath)
		if e != nil {
			return nil, nil, e
		}
		declared := false
		for _, c := range manifest.CoreManifest().Contributions {
			if c.Domain == domain && c.APIVersion == "1" && ((domain == "library" && slices.Contains(c.Capabilities, "library.getCommands") && slices.Contains(c.Capabilities, "library.run")) || ((domain == "image-preview" || domain == "file-preview") && slices.Contains(c.Capabilities, "preview"))) {
				declared = true
			}
		}
		if !declared {
			return nil, nil, errors.New("library capabilities not declared")
		}
		if (domain == "image-preview" || domain == "file-preview") && (manifest.Type != PluginTypeNode || len(manifest.Permissions) != 0 || hasUnsupportedContribution(manifest)) {
			return nil, nil, fmt.Errorf("%s requires Node and empty permissions", domain)
		}
		command, args, env, e := m.resolver.Resolve(ctx, manifest, filepath.Dir(p.ManifestPath))
		if e != nil {
			return nil, nil, e
		}
		// Do not inherit application secrets, NODE_OPTIONS or source credentials.
		cleanEnv := cleanPluginEnvironment()
		_ = env // resolver environment is for storage adapters, not this domain
		if manifest.Type == PluginTypeNode {
			args = append([]string{"--max-old-space-size=128"}, args...)
			if domain == "image-preview" || domain == "file-preview" {
				args = append([]string{"--experimental-permission", "--allow-fs-read=" + filepath.Dir(p.ManifestPath)}, args...)
			}
		}
		runtime, e := startPluginRuntimeEnvironment(command, args, cleanEnv)
		if e != nil {
			return nil, nil, e
		}
		m.mu.Lock()
		// A failed read keeps the runtime usable (fail-open), matching PluginEnabled.
		_ = m.loadPluginSettingsLocked()
		if epoch != m.libraryEpoch || m.libraryDisabled[id] || m.pluginDisabled[id] || ctx.Err() != nil {
			m.mu.Unlock()
			_ = runtime.stop()
			return nil, nil, errors.New("plugin manager stopped")
		}
		if m.libraryRuntimes == nil {
			m.libraryRuntimes = map[*LibraryRuntime]struct{}{}
		}
		library := &LibraryRuntime{runtime: runtime, PluginID: id, Version: version}
		library.release = func() { m.mu.Lock(); delete(m.libraryRuntimes, library); m.mu.Unlock(); <-slots }
		m.libraryRuntimes[library] = struct{}{}
		owned = false
		m.mu.Unlock()
		success := false
		defer func() {
			if !success {
				_ = library.Close()
			}
		}()
		deadline, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		stop := context.AfterFunc(deadline, func() { _ = library.Close() })
		defer stop()
		var handshake Manifest
		if e = runtime.request(deadline, "plugin.getManifest", nil, &handshake); e != nil {
			return nil, nil, e
		}
		if handshake.ID != id || handshake.Version != version || !handshake.SupportsContribution(domain, "1") {
			return nil, nil, errors.New("library handshake mismatch")
		}
		var commands []LibraryCommand
		if domain == "library" {
			if e = runtime.request(deadline, "library.getCommands", nil, &commands); e != nil {
				return nil, nil, e
			}
			if e = validateLibraryCommands(commands); e != nil {
				return nil, nil, e
			}
		}
		success = true
		owned = false
		return library, commands, nil
	}
	return nil, nil, errors.New("library extension disappeared")
}
func (m *Manager) ListLibraryExtensions(ctx context.Context) []LibraryExtension {
	result := []LibraryExtension{}
	if m == nil {
		return result
	}
	for _, p := range m.ListPlugins() {
		if len(result) >= 16 {
			break
		}
		if !p.Installed || (!descriptorSupportsContribution(p, "library", "1") && !descriptorSupportsContribution(p, "image-preview", "1") && !descriptorSupportsContribution(p, "file-preview", "1")) {
			continue
		}
		m.mu.Lock()
		settingsErr := m.loadLibrarySettingsLocked()
		// The plugin switch is reported as "not enabled" here too, so the
		// extensions list never advertises a command the host would refuse.
		_ = m.loadPluginSettingsLocked()
		disabled := m.libraryDisabled[p.ID] || m.pluginDisabled[p.ID]
		m.mu.Unlock()
		if settingsErr != nil {
			continue
		}
		if (descriptorSupportsContribution(p, "image-preview", "1") || descriptorSupportsContribution(p, "file-preview", "1")) && !descriptorSupportsContribution(p, "library", "1") {
			result = append(result, LibraryExtension{PluginID: p.ID, Name: p.Name, Description: p.Description, Commands: []LibraryCommand{}, Enabled: !disabled})
			continue
		}
		if disabled {
			result = append(result, LibraryExtension{PluginID: p.ID, Name: p.Name, Description: p.Description, Commands: []LibraryCommand{}, Enabled: false})
			continue
		}
		r, commands, err := m.openLibraryRuntime(ctx, p.ID, true)
		if err != nil {
			result = append(result, LibraryExtension{PluginID: p.ID, Name: p.Name, Description: p.Description, Commands: []LibraryCommand{}, Enabled: true})
			continue
		}
		_ = r.Close()
		extension := LibraryExtension{PluginID: p.ID, Name: p.Name, Description: p.Description, Commands: commands, Enabled: true}
		if metadata := commands[0].Extension; metadata != nil {
			if metadata.Name != "" {
				extension.Name = metadata.Name
			}
			if metadata.Description != "" {
				extension.Description = metadata.Description
			}
			extension.Locales = metadata.Locales
		}
		result = append(result, extension)
	}
	return result
}

// Text-only, bounded declarations. No URLs, markup interpretation or executable UI.
type LibraryLocales map[string]map[string]string
type LibraryMetadata struct {
	Name        string         `json:"name,omitempty"`
	Description string         `json:"description,omitempty"`
	Locales     LibraryLocales `json:"locales,omitempty"`
}
type LibraryPresentation struct {
	Help         string         `json:"help,omitempty"`
	ResultHint   string         `json:"resultHint,omitempty"`
	EmptyMessage string         `json:"emptyMessage,omitempty"`
	Locales      LibraryLocales `json:"locales,omitempty"`
}

var libraryLocaleTag = regexp.MustCompile(`^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)

func ValidateLibraryLocales(locales LibraryLocales, fields ...string) error {
	if len(locales) > 8 {
		return errors.New("locale count exceeded")
	}
	total := 0
	for language, text := range locales {
		if len(language) > 35 || !libraryLocaleTag.MatchString(language) || len(text) > len(fields) {
			return errors.New("invalid locale")
		}
		for field, value := range text {
			limit := 2048
			if field == "name" || field == "label" {
				limit = 128
			}
			if field == "title" || field == "value" {
				limit = 256
			}
			if !slices.Contains(fields, field) || len(value) > limit {
				return errors.New("invalid localized text")
			}
			total += len(value)
		}
	}
	if total > 16384 {
		return errors.New("localized text budget exceeded")
	}
	return nil
}
