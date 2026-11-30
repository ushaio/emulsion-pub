package storage_plugins

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"mo-gallery-desktop/plugin_core"
)

// A plugin declares *permissions* to say what its process wants to do; a
// contribution declares *capabilities* to say which host surface it plugs into.
// The two are deliberately separate: permissions are a closed, reviewable list
// enforced by the host at launch time, capabilities are an open, versioned
// contract.
//
// The table below is the host half of mo-gallery-plugin/CAPABILITIES.md. Every
// entry there has to exist here before a plugin can ask for it; a manifest that
// names anything else is rejected with a message that says so, because an older
// Desktop can only be "unaware" of a permission, never wrong about it.
var registeredCapabilities = map[string]struct {
	// domains restricts the permission to plugins contributing to one of these
	// domains. Empty means any domain may declare it.
	domains []string
}{
	// Declarative only. The host never blocks the network for a plugin process,
	// so this permission buys review and credential injection, not isolation.
	"network:configured-endpoint": {},
	// The plugin's own data directory, handed over as MO_GALLERY_PLUGIN_DATA.
	"sqlite:data:read":       {},
	"sqlite:data:read-write": {},
	// Read-only access to <library root>/.mo-gallery. The plugin must open the
	// database read-only; the host is the only writer.
	"sqlite:library:read": {},
	// Loading native addons (onnxruntime-node). The flag disables part of Node's
	// own permission model, so it is granted per plugin rather than per domain —
	// hence the (short, reviewed) domain allowlist. Only domains whose contract
	// is written down in this file may declare it; every one of them is also
	// required to hold it, so a domain can never quietly degrade to a stub.
	"addons:onnx": {domains: []string{facesDomain}},
}

// manifestPermission reports whether the manifest declares a permission.
func manifestPermission(permissions []string, permission string) bool {
	return slices.Contains(permissions, permission)
}

// validateManifestPermissions enforces the global permission registry and the
// sqlite scope declaration. Domain-level constraints (faces@1 requires Node and
// addons:onnx; image-preview@1 requires an empty list) stay in
// normalizeManifest: this function only answers "is this a permission that
// exists, and is it coherent with the contribution domains?".
func validateManifestPermissions(manifest Manifest) error {
	seen := make(map[string]struct{}, len(manifest.Permissions))
	for _, permission := range manifest.Permissions {
		if strings.TrimSpace(permission) != permission || permission == "" {
			return fmt.Errorf("plugin permission %q must be a non-empty id without surrounding whitespace", permission)
		}
		if _, ok := seen[permission]; ok {
			return fmt.Errorf("plugin permission is duplicated: %s", permission)
		}
		seen[permission] = struct{}{}
		entry, ok := registeredCapabilities[permission]
		if !ok {
			return fmt.Errorf("插件 %s 需要的能力（%s）本版本不支持，请更新 Desktop", manifest.ID, permission)
		}
		if len(entry.domains) > 0 && !manifestContributesToAny(manifest, entry.domains) {
			return fmt.Errorf("插件 %s 声明的能力（%s）只对 %s 插件有效", manifest.ID, permission, strings.Join(entry.domains, "/"))
		}
	}
	return validateSQLiteSpec(manifest, seen)
}

// validateSQLiteSpec keeps the optional `sqlite` block coherent with the
// declared permissions: a plugin that names database files has to hold a
// database permission, and one that holds a permission without naming files
// falls back to the host default.
func validateSQLiteSpec(manifest Manifest, permissions map[string]struct{}) error {
	declaresSQLite := false
	for permission := range permissions {
		if strings.HasPrefix(permission, "sqlite:") {
			declaresSQLite = true
			break
		}
	}
	if manifest.SQLite == nil {
		return nil
	}
	if !declaresSQLite {
		return fmt.Errorf("插件 %s 声明了 sqlite 数据描述但没有任何 sqlite 能力", manifest.ID)
	}
	if len(manifest.SQLite.Databases) > maxSQLiteDatabases {
		return fmt.Errorf("插件 %s 最多只能声明 %d 个插件数据库", manifest.ID, maxSQLiteDatabases)
	}
	if manifest.SQLite.QuotaBytes != 0 && (manifest.SQLite.QuotaBytes < MinSQLiteQuotaBytes || manifest.SQLite.QuotaBytes > MaxSQLiteQuotaBytes) {
		return fmt.Errorf("插件 %s 的 sqlite 配额必须在 %s 与 %s 之间", manifest.ID, byteSizeLabel(MinSQLiteQuotaBytes), byteSizeLabel(MaxSQLiteQuotaBytes))
	}
	seen := make(map[string]struct{}, len(manifest.SQLite.Databases))
	for _, name := range manifest.SQLite.Databases {
		if err := validateSQLiteFileName(manifest.ID, name); err != nil {
			return err
		}
		if _, ok := seen[name]; ok {
			return fmt.Errorf("插件 %s 的插件数据库名重复：%s", manifest.ID, name)
		}
		seen[name] = struct{}{}
	}
	return nil
}

// sqliteFileNamePattern mirrors the market-side validator: a bare file name
// with a database extension and nothing else.
var sqliteFileNamePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.(sqlite|sqlite3|db)$`)

func validateSQLiteFileName(pluginID, name string) error {
	if !sqliteFileNamePattern.MatchString(name) {
		return fmt.Errorf("插件 %s 的插件数据库文件名无效：%q（只允许 .sqlite/.sqlite3/.db 的简单文件名）", pluginID, name)
	}
	if strings.ContainsAny(name, `/\`) || name == ".." {
		return fmt.Errorf("插件 %s 的插件数据库文件名无效：%q", pluginID, name)
	}
	return nil
}

// validateFacesContribution enforces the domain-level contract of faces@1.
//
// faces@1 exists so the face pipeline can live in a plugin while the host keeps
// the library database, the clustering and the UI. The domain therefore has to
// be specific about the three calls it makes and about the process it needs:
// a Node runtime that may load the reviewed ONNX addon.
func validateFacesContribution(manifest *Manifest, contribution plugin_core.Contribution) error {
	if contribution.APIVersion != facesAPIVersion {
		return fmt.Errorf("unsupported faces contribution apiVersion: %s", contribution.APIVersion)
	}
	if manifest.Type != PluginTypeNode {
		return errors.New("faces@1 需要 Node 插件")
	}
	for _, capability := range []string{facesCapabilityModels, facesCapabilityDetect, facesCapabilityEmbed} {
		if !slices.Contains(contribution.Capabilities, capability) {
			return fmt.Errorf("faces@1 需要声明 %s 能力", capability)
		}
	}
	if !manifestPermission(manifest.Permissions, permissionAddonsONNX) {
		// Without the addon permission the engine cannot load its native
		// runtime, and a faces plugin that silently degraded to a stub would
		// quietly change every face id in the library. Refuse up front.
		return errors.New("faces@1 需要 addons:onnx 能力（人脸引擎依赖原生 ONNX 运行时）")
	}
	for _, permission := range manifest.Permissions {
		switch permission {
		case permissionSQLiteDataRead, permissionSQLiteDataReadWrite, permissionSQLiteLibraryRead, permissionAddonsONNX:
		default:
			return fmt.Errorf("插件 %s 需要的能力（%s）对 faces@1 无效", manifest.ID, permission)
		}
	}
	return nil
}

// manifestContributesToAny reports whether any contribution names one of the
// domains.
func manifestContributesToAny(manifest Manifest, domains []string) bool {
	for _, contribution := range manifest.CoreManifest().Contributions {
		if slices.Contains(domains, contribution.Domain) {
			return true
		}
	}
	return false
}

// capabilityScope carries the absolute directories a plugin process may reach.
// An empty field means the caller could not resolve that directory, which turns
// the corresponding permission into a no-op instead of silently widening access.
type capabilityScope struct {
	DataDir    string
	LibraryDir string
	LibraryDB  string
}

// cleanPluginEnvironment returns the minimal environment a plugin process gets.
// Application secrets, NODE_OPTIONS and source credentials must never leak into
// a plugin process, so the whitelist is explicit rather than a filter.
func cleanPluginEnvironment() []string {
	env := []string{}
	for _, key := range []string{"SystemRoot", "WINDIR", "TEMP", "TMP", "LANG"} {
		if value := os.Getenv(key); value != "" {
			env = append(env, key+"="+value)
		}
	}
	return env
}

// capabilityLaunchArgs translates the declared permissions into Node's
// permission flags. The order is stable so manifests and tests can reason about
// it: Node constants first (prepended by the caller), then capability flags,
// then the plugin's own args.
func capabilityLaunchArgs(permissions []string, scope capabilityScope) []string {
	args := make([]string, 0, 4)
	if scope.DataDir != "" {
		if manifestPermission(permissions, permissionSQLiteDataRead) || manifestPermission(permissions, permissionSQLiteDataReadWrite) {
			args = append(args, "--allow-fs-read="+scope.DataDir)
		}
		if manifestPermission(permissions, permissionSQLiteDataReadWrite) {
			args = append(args, "--allow-fs-write="+scope.DataDir)
		}
	}
	if scope.LibraryDir != "" && manifestPermission(permissions, permissionSQLiteLibraryRead) {
		// Read only, on purpose: the host is the authority for the library
		// schema, its migrations, tombstones and derived keys.
		args = append(args, "--allow-fs-read="+scope.LibraryDir)
	}
	if manifestPermission(permissions, permissionAddonsONNX) {
		args = append(args, "--allow-addons")
	}
	return args
}

// capabilityEnvironment exports the directories the declared permissions grant.
// Only paths owned by the plugin itself (or read-only library paths) are
// exported; host secrets and credentials never are.
func capabilityEnvironment(permissions []string, scope capabilityScope) []string {
	env := make([]string, 0, 2)
	if scope.DataDir != "" && (manifestPermission(permissions, permissionSQLiteDataRead) || manifestPermission(permissions, permissionSQLiteDataReadWrite)) {
		env = append(env, "MO_GALLERY_PLUGIN_DATA="+scope.DataDir)
	}
	if scope.LibraryDB != "" && manifestPermission(permissions, permissionSQLiteLibraryRead) {
		env = append(env, "MO_GALLERY_LIBRARY_DB="+scope.LibraryDB)
	}
	return env
}

// sqliteQuotaBytes returns the effective plugin-database budget.
func sqliteQuotaBytes(manifest Manifest) int64 {
	if manifest.SQLite != nil && manifest.SQLite.QuotaBytes > 0 {
		return manifest.SQLite.QuotaBytes
	}
	return DefaultSQLiteQuotaBytes
}

// pluginDataDir returns, and creates, the private data directory of a plugin:
// <configDir>/extensions/plugin/<id>/data. It is keyed by plugin id rather than by
// version so upgrades and rollbacks keep using the same database, and it lives
// outside the library so a plugin never needs write access to the photo folder.
func (m *Manager) pluginDataDir(id string) (string, error) {
	if _, err := safePathSegment(id); err != nil {
		return "", err
	}
	dir := filepath.Join(m.pluginDir, id, "data")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", fmt.Errorf("create plugin data directory: %w", err)
	}
	return dir, nil
}

// safePathSegment rejects identifiers that would escape their parent directory.
func safePathSegment(value string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" || trimmed != value {
		return "", fmt.Errorf("invalid plugin id: %q", value)
	}
	if trimmed == "." || trimmed == ".." || strings.ContainsAny(trimmed, `/\`) {
		return "", fmt.Errorf("invalid plugin id: %q", value)
	}
	return trimmed, nil
}

// pluginDataDirSize sums the bytes stored under path. It walks the directory
// rather than asking SQLite for its page allocation: the quota is an approximate
// budget the settings page reports, not a filesystem quota.
func pluginDataDirSize(path string) (int64, error) {
	var total int64
	err := filepath.WalkDir(path, func(_ string, entry fs.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		if entry.IsDir() {
			return nil
		}
		info, infoErr := entry.Info()
		if infoErr != nil {
			if errors.Is(infoErr, fs.ErrNotExist) {
				return nil
			}
			return infoErr
		}
		total += info.Size()
		return nil
	})
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return total, err
	}
	return total, nil
}

// byteSizeLabel renders a byte count for user-facing messages.
func byteSizeLabel(bytes int64) string {
	const unit = 1 << 20
	if bytes%unit == 0 {
		return fmt.Sprintf("%d MiB", bytes/unit)
	}
	return fmt.Sprintf("%.1f MiB", float64(bytes)/unit)
}
