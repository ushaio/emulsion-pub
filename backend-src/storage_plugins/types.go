package storage_plugins

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"mo-gallery-desktop/plugin_core"
)

const (
	RuntimeWeb           = "web"
	RuntimeDesktopPlugin = "desktop-plugin"

	PluginGitHub       = "github"
	PluginS3Compatible = "s3-compatible"
	PluginWebDAV       = "webdav"
	pluginAPIVersion   = "1"

	PluginTypeExecutable = "executable"
	PluginTypeNode       = "node"
	RuntimeNode22        = "node22"

	// uiDomain / uiAPIVersion identify the web configuration surface a plugin
	// may declare. Keep in sync with DESKTOP_PLUGIN_UI_DOMAIN in
	// packages/plugin-sdk.
	uiDomain     = "ui"
	uiAPIVersion = "1"
	// uiCapabilityConfig is the only capability ui@1 accepts. The iframe has no
	// ambient authority, so the capability list stays deliberately tiny.
	uiCapabilityConfig = "ui.config"

	// facesDomain / facesAPIVersion identify the local face-inference surface a
	// plugin may declare. faces@1 replaced the bundled inference sidecar: the
	// algorithm ships as a plugin while the host keeps the library database,
	// clustering and UI. Keep in sync with packages/plugin-sdk and
	// docs/plugin-capabilities.md.
	facesDomain     = "faces"
	facesAPIVersion = "1"
	// faces@1 capabilities. Detection and embedding stay separate calls on
	// purpose: the host rejects implausible detections between them, and
	// embedding is the expensive half.
	facesCapabilityModels = "faces.models"
	facesCapabilityDetect = "faces.detect"
	facesCapabilityEmbed  = "faces.embed"

	// 语义嵌入（embedding）曾经也是一个插件域（embedding@1）。它现在是桌面端内置
	// 功能：编码器随包发布在 resources/inference/<平台>/lib/ 下，由
	// storage_plugins/embedding.go 直接起进程。这里故意不再保留 embedding 域常量，
	// 否则第三方插件还能声明一个宿主根本不读的 contributions.domain，装上去看起来
	// 「成功」却永远不会有任何效果。

	// Registered process permissions. Keep in sync with
	// mo-gallery-plugin/CAPABILITIES.md; faces@1 accepts only the subset a face
	// engine genuinely needs.
	permissionSQLiteDataRead      = "sqlite:data:read"
	permissionSQLiteDataReadWrite = "sqlite:data:read-write"
	permissionSQLiteLibraryRead   = "sqlite:library:read"
	permissionAddonsONNX          = "addons:onnx"

	// DefaultSQLiteQuotaBytes is the private-database budget a plugin gets when
	// its manifest omits sqlite.quotaBytes. MinSQLiteQuotaBytes and
	// MaxSQLiteQuotaBytes bound the declared value; the same interval is
	// documented in mo-gallery-plugin/CAPABILITIES.md.
	DefaultSQLiteQuotaBytes = 256 << 20
	MinSQLiteQuotaBytes     = 1 << 20
	MaxSQLiteQuotaBytes     = 1 << 30
	// maxSQLiteDatabases caps the declared file list so a manifest cannot turn
	// the private data directory into an unbounded namespace.
	maxSQLiteDatabases = 8

	ErrorInvalidManifest       = "invalid_manifest"
	ErrorUnsupportedPlatform   = "unsupported_platform"
	ErrorRuntimeMissing        = "runtime_missing"
	ErrorCapabilityMissing     = "capability_missing"
	ErrorRequestTimeout        = "request_timeout"
	ErrorRequestCanceled       = "request_canceled"
	ErrorPluginCrashed         = "plugin_crashed"
	ErrorCredentialUnavailable = "credential_unavailable"
	ErrorTransferFailed        = "transfer_failed"

	urlTypePublic    = "public"
	urlTypeSigned    = "signed"
	urlTypeTemporary = "temporary"
	urlTypeLocal     = "local"
)

// Source is the non-secret Desktop-local description of one plugin source.
// CredentialRefs point to the OS credential store and are never serialized as
// credential values.
type Source struct {
	ID             string            `json:"id"`
	Name           string            `json:"name"`
	PluginID       string            `json:"pluginId"`
	PluginVersion  string            `json:"pluginVersion,omitempty"`
	Config         map[string]string `json:"config,omitempty"`
	CredentialRefs map[string]string `json:"credentialRefs,omitempty"`
	Command        string            `json:"command,omitempty"`
	Args           []string          `json:"args,omitempty"`
	Enabled        bool              `json:"enabled"`
	Status         string            `json:"status,omitempty"`
	LastError      string            `json:"lastError,omitempty"`
	CreatedAt      time.Time         `json:"createdAt"`
	UpdatedAt      time.Time         `json:"updatedAt"`
}

type SourceInput struct {
	ID          string            `json:"id,omitempty"`
	Name        string            `json:"name"`
	PluginID    string            `json:"pluginId"`
	Config      map[string]string `json:"config,omitempty"`
	Credentials map[string]string `json:"credentials,omitempty"`
	Command     string            `json:"command,omitempty"`
	Args        []string          `json:"args,omitempty"`
	Enabled     bool              `json:"enabled"`
}

type SourceDTO struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	PluginID      string `json:"pluginId"`
	PluginVersion string `json:"pluginVersion,omitempty"`
	// Vendor names the concrete storage product (cloudflare-r2, qiniu-kodo,
	// ...). PluginID only identifies the protocol adapter, so it cannot tell
	// two S3-compatible providers apart; Vendor is the cross-platform label
	// the desktop and the web server agree on. See vendor.go.
	Vendor string `json:"vendor,omitempty"`
	// PluginInstalled reports whether this source's plugin package is present.
	// Uninstalling a plugin deliberately keeps its sources (so reinstalling
	// restores the configuration), which means a configured source can outlive
	// its plugin. Callers that need a *usable* source must check this: a source
	// without its plugin cannot be scanned, uploaded to, or moved from.
	PluginInstalled bool `json:"pluginInstalled"`
	// PluginEnabled reports the plugin-level enable switch. It is only
	// meaningful when PluginInstalled is true; a disabled plugin keeps its
	// sources and configuration but refuses to serve them.
	PluginEnabled bool              `json:"pluginEnabled"`
	Config        map[string]string `json:"config,omitempty"`
	Enabled       bool              `json:"enabled"`
	Status        string            `json:"status,omitempty"`
	LastError     string            `json:"lastError,omitempty"`
	CreatedAt     time.Time         `json:"createdAt"`
	UpdatedAt     time.Time         `json:"updatedAt"`
}

// UISpec declares the optional web-based configuration surface of a plugin
// (the `ui@1` contribution). Entry is a path relative to the plugin package
// root; the host serves that file and its sibling directory as static assets
// and renders them inside a sandboxed iframe that has no same-origin access
// and no network. A plugin without UISpec keeps the host-rendered JSON-Schema
// form.
type UISpec struct {
	Entry string `json:"entry"`
}

// SQLiteSpec declares the private database files a plugin keeps under its data
// directory, plus the approximate byte budget for that whole directory.
//
// The host never opens these files: it only creates the directory, hands the
// path over via MO_GALLERY_PLUGIN_DATA, and samples its size for the quota. The
// declaration exists so the permission review and the settings UI can name the
// files a plugin will create instead of discovering them at runtime.
type SQLiteSpec struct {
	Databases  []string `json:"databases,omitempty"`
	QuotaBytes int64    `json:"quotaBytes,omitempty"`
}

type Manifest struct {
	ID               string                     `json:"id"`
	Version          string                     `json:"version"`
	APIVersion       string                     `json:"apiVersion"`
	CoreAPIVersion   string                     `json:"coreApiVersion,omitempty"`
	Name             string                     `json:"name,omitempty"`
	Description      string                     `json:"description,omitempty"`
	// Icon is a package-relative path to the plugin's own monochrome logo.
	// The host resolves and serves it; it is never copied into the app tree.
	Icon             string                     `json:"icon,omitempty"`
	Type             string                     `json:"type,omitempty"`
	Runtime          string                     `json:"runtime,omitempty"`
	Entry            string                     `json:"entry,omitempty"`
	Args             []string                   `json:"args,omitempty"`
	Platforms        []string                   `json:"platforms,omitempty"`
	Binaries         map[string]string          `json:"binaries,omitempty"`
	SigningKeyID     string                     `json:"signingKeyId,omitempty"`
	Capabilities     []string                   `json:"capabilities"`
	Contributions    []plugin_core.Contribution `json:"contributions,omitempty"`
	Permissions      []string                   `json:"permissions,omitempty"`
	ConfigSchema     map[string]any             `json:"configSchema,omitempty"`
	CredentialSchema map[string]any             `json:"credentialSchema,omitempty"`
	UI               *UISpec                    `json:"ui,omitempty"`
	SQLite           *SQLiteSpec                `json:"sqlite,omitempty"`
	runtimeSpec      *plugin_core.RuntimeSpec
}

// UnmarshalJSON accepts both the legacy storage manifest and the system
// plugin runtime object. The in-memory legacy fields remain stable so existing
// storage code and persisted source records do not need a migration.
func (m *Manifest) UnmarshalJSON(data []byte) error {
	type wire struct {
		ID               string                     `json:"id"`
		Version          string                     `json:"version"`
		APIVersion       string                     `json:"apiVersion"`
		CoreAPIVersion   string                     `json:"coreApiVersion"`
		Name             string                     `json:"name"`
		Description      string                     `json:"description"`
		Icon             string                     `json:"icon"`
		Type             string                     `json:"type"`
		Runtime          json.RawMessage            `json:"runtime"`
		Entry            string                     `json:"entry"`
		Args             []string                   `json:"args"`
		Platforms        []string                   `json:"platforms"`
		Binaries         map[string]string          `json:"binaries"`
		SigningKeyID     string                     `json:"signingKeyId"`
		Capabilities     []string                   `json:"capabilities"`
		Contributions    []plugin_core.Contribution `json:"contributions"`
		Permissions      []string                   `json:"permissions"`
		ConfigSchema     map[string]any             `json:"configSchema"`
		CredentialSchema map[string]any             `json:"credentialSchema"`
		UI               *UISpec                    `json:"ui"`
		SQLite           *SQLiteSpec                `json:"sqlite"`
	}
	var value wire
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	*m = Manifest{
		ID: value.ID, Version: value.Version, APIVersion: value.APIVersion,
		CoreAPIVersion: value.CoreAPIVersion, Name: value.Name, Description: value.Description,
		Icon: value.Icon,
		Type: value.Type, Entry: value.Entry, Args: value.Args, Platforms: value.Platforms,
		Binaries: value.Binaries, SigningKeyID: value.SigningKeyID, Capabilities: value.Capabilities,
		Contributions: value.Contributions, Permissions: value.Permissions,
		ConfigSchema: value.ConfigSchema, CredentialSchema: value.CredentialSchema,
		UI: value.UI, SQLite: value.SQLite,
	}
	if len(value.Runtime) > 0 && string(value.Runtime) != "null" {
		var runtimeString string
		if err := json.Unmarshal(value.Runtime, &runtimeString); err == nil {
			m.Runtime = runtimeString
		} else {
			var runtimeObject plugin_core.RuntimeSpec
			if err := json.Unmarshal(value.Runtime, &runtimeObject); err != nil {
				return fmt.Errorf("decode plugin runtime: %w", err)
			}
			m.runtimeSpec = &runtimeObject
			m.Runtime = runtimeObject.Version
			if m.Type == "" {
				m.Type = runtimeObject.Type
			}
			if m.Entry == "" {
				m.Entry = runtimeObject.Entry
			}
		}
	}
	return nil
}

func (m Manifest) MarshalJSON() ([]byte, error) {
	type alias Manifest
	value := struct {
		alias
		Runtime any `json:"runtime,omitempty"`
	}{alias: alias(m)}
	if m.runtimeSpec != nil {
		value.Runtime = *m.runtimeSpec
	} else {
		value.Runtime = m.Runtime
	}
	return json.Marshal(value)
}

func (m Manifest) CoreManifest() plugin_core.Manifest {
	contributions := append([]plugin_core.Contribution(nil), m.Contributions...)
	if len(contributions) == 0 {
		contributions = []plugin_core.Contribution{{Domain: "storage", APIVersion: firstNonEmpty(m.APIVersion, pluginAPIVersion), Capabilities: append([]string(nil), m.Capabilities...)}}
	}
	runtimeType := m.Type
	runtimeVersion := m.Runtime
	runtimeEntry := m.Entry
	if runtimeEntry == "" && len(m.Binaries) > 0 {
		for _, entry := range m.Binaries {
			runtimeEntry = entry
			break
		}
	}
	if m.runtimeSpec != nil {
		runtimeType, runtimeVersion, runtimeEntry = m.runtimeSpec.Type, m.runtimeSpec.Version, m.runtimeSpec.Entry
	}
	return plugin_core.Manifest{ID: m.ID, Version: m.Version, CoreAPIVersion: m.CoreAPIVersion, Runtime: plugin_core.RuntimeSpec{Type: runtimeType, Version: runtimeVersion, Entry: runtimeEntry}, Contributions: contributions, Permissions: append([]string(nil), m.Permissions...)}
}

func (m Manifest) SupportsContribution(domain, apiVersion string) bool {
	for _, contribution := range m.CoreManifest().Contributions {
		if strings.EqualFold(contribution.Domain, strings.TrimSpace(domain)) && contribution.APIVersion == strings.TrimSpace(apiVersion) {
			return true
		}
	}
	return false
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

const (
	capabilityHealth   = "plugin.health"
	capabilityValidate = "source.validate"
	capabilityPut      = "object.put"
	capabilityGet      = "object.get"
	capabilityStat     = "object.stat"
	capabilityList     = "object.list"
	capabilityMove     = "object.move"
	capabilityDelete   = "object.delete"
	capabilityGetURL   = "object.getUrl"
)

// PluginDescriptor is the host-side catalog entry used to render a source
// configuration form and to start an external plugin process.
type PluginDescriptor struct {
	ID                  string   `json:"id"`
	Version             string   `json:"version"`
	APIVersion          string   `json:"apiVersion"`
	CoreAPIVersion      string   `json:"coreApiVersion"`
	Name                string   `json:"name"`
	Description         string   `json:"description,omitempty"`
	Type                string   `json:"type"`
	Runtime             string   `json:"runtime,omitempty"`
	Platform            string   `json:"platform,omitempty"`
	Platforms           []string `json:"platforms,omitempty"`
	Command             string   `json:"command,omitempty"`
	Args                []string `json:"args,omitempty"`
	RuntimeAvailable    bool     `json:"runtimeAvailable"`
	RuntimeStatus       string   `json:"runtimeStatus,omitempty"`
	SignatureStatus     string   `json:"signatureStatus,omitempty"`
	CompatibilityStatus string   `json:"compatibilityStatus,omitempty"`
	BuiltIn             bool     `json:"builtIn"`
	Official            bool     `json:"official"`
	Installed           bool     `json:"installed"`
	// Enabled is the plugin-level enable switch maintained by the settings page.
	// A disabled plugin keeps its package, sources and settings, but the host
	// refuses to start any of its runtimes (storage, library, image preview).
	// It is only meaningful when Installed is true.
	Enabled          bool                       `json:"enabled"`
	ManifestPath     string                     `json:"manifestPath,omitempty"`
	Capabilities     []string                   `json:"capabilities,omitempty"`
	Contributions    []plugin_core.Contribution `json:"contributions,omitempty"`
	Permissions      []string                   `json:"permissions,omitempty"`
	ConfigSchema     map[string]any             `json:"configSchema,omitempty"`
	CredentialSchema map[string]any             `json:"credentialSchema,omitempty"`
	// UI is non-nil only for plugins that ship a web configuration surface.
	// The renderer uses it to decide between the sandboxed plugin UI and the
	// host-rendered JSON-Schema form; the asset path is derived host-side from
	// ManifestPath, never from renderer input.
	UI *UISpec `json:"ui,omitempty"`
}

// PluginVersionDescriptor is the safe, renderer-facing summary of one
// installed version. It deliberately omits executable paths and manifest
// internals; rollback only accepts the validated version name through the
// host-side Manager.
type PluginVersionDescriptor struct {
	PluginID         string   `json:"pluginId"`
	Version          string   `json:"version"`
	Type             string   `json:"type"`
	Runtime          string   `json:"runtime,omitempty"`
	Platforms        []string `json:"platforms,omitempty"`
	Active           bool     `json:"active"`
	RuntimeAvailable bool     `json:"runtimeAvailable"`
	RuntimeStatus    string   `json:"runtimeStatus,omitempty"`
	SignatureStatus  string   `json:"signatureStatus,omitempty"`
}

type ObjectInfo struct {
	Key         string     `json:"key"`
	URL         string     `json:"url"`
	URLType     string     `json:"urlType"`
	Size        int64      `json:"size"`
	ContentType string     `json:"contentType,omitempty"`
	Checksum    string     `json:"checksum,omitempty"`
	Version     string     `json:"version,omitempty"`
	ExpiresAt   *time.Time `json:"expiresAt,omitempty"`
	// LastModified carries the provider's own modification stamp (RFC 3339 or
	// an equivalent textual form). It is optional: not every plugin reports it,
	// so callers must tolerate an empty value.
	LastModified string `json:"lastModified,omitempty"`
}

type PutRequest struct {
	SourceID       string
	Key            string
	Path           string
	UseFullPath    bool
	FilePath       string
	ContentType    string
	Checksum       string
	IdempotencyKey string
	// Progress, when set, is invoked with the bytes served to the plugin while
	// it reads the uploaded file, so callers can report a live transfer speed.
	Progress func(done, total int64)
}

type GetRequest struct {
	SourceID        string
	Key             string
	DestinationPath string
}

type StatRequest struct {
	SourceID string
	Key      string
}

type ListRequest struct {
	SourceID string
	Prefix   string
	Cursor   string
	Limit    int
}

type MoveRequest struct {
	SourceID string
	FromKey  string
	ToKey    string
}

type DeleteRequest struct {
	SourceID string
	Key      string
}

type URLRequest struct {
	SourceID string
	Key      string
}

type TransferHandle struct {
	ID   string `json:"id"`
	Size int64  `json:"size"`
}

type StoragePort interface {
	Validate(ctx context.Context, sourceID string) error
	Health(ctx context.Context, sourceID string) (HealthResult, error)
	Put(ctx context.Context, req PutRequest) (ObjectInfo, error)
	Get(ctx context.Context, req GetRequest) (ObjectInfo, error)
	Stat(ctx context.Context, req StatRequest) (ObjectInfo, error)
	List(ctx context.Context, req ListRequest) (ListResult, error)
	Move(ctx context.Context, req MoveRequest) (ObjectInfo, error)
	Delete(ctx context.Context, req DeleteRequest) error
	GetURL(ctx context.Context, req URLRequest) (ObjectInfo, error)
}

type HealthResult struct {
	Status  string `json:"status"`
	Message string `json:"message,omitempty"`
}

type ListResult struct {
	Objects    []ObjectInfo `json:"objects"`
	NextCursor string       `json:"nextCursor,omitempty"`
	HasMore    bool         `json:"hasMore,omitempty"`
}

// PluginError keeps an actionable machine-readable code alongside a safe
// human-facing message. Secret values and signed URLs must never be placed in
// Message or Cause by a host adapter.
type PluginError struct {
	Code    string
	Message string
	Cause   error
}

func (e *PluginError) Error() string {
	if e == nil {
		return ""
	}
	if e.Cause == nil {
		return e.Message
	}
	return e.Message + ": " + e.Cause.Error()
}

func (e *PluginError) Unwrap() error { return e.Cause }

type rpcError struct {
	// Code is `any` because the JSON-RPC transport carries both host-side
	// numeric codes (e.g. -32601 for method-not-found) and plugin-side string
	// codes (e.g. "request_timeout" from the SDK's PluginError). Unmarshaling a
	// string code into an int field would fail and silently drop the whole
	// response, so the field must accept both shapes.
	Code    any    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

func publicURLType(value string) string {
	switch value {
	case urlTypeSigned, urlTypeTemporary, urlTypeLocal:
		return value
	default:
		return urlTypePublic
	}
}
