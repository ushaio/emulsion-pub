package main

import (
	"context"
	"errors"
	"os/exec"
	"runtime"

	"github.com/wailsapp/wails/v3/pkg/application"

	"mo-gallery-desktop/services/media"
	"mo-gallery-desktop/storage_plugins"
	"mo-gallery-desktop/types"
)

func (a *App) GetStorageSources() ([]types.StorageSourceDTO, error) {
	if a.StoragePlugins == nil {
		return []types.StorageSourceDTO{}, nil
	}
	sources := a.StoragePlugins.ListSources()
	result := make([]types.StorageSourceDTO, 0, len(sources))
	for _, source := range sources {
		config := source.Config
		result = append(result, types.StorageSourceDTO{
			ID: source.ID, Name: source.Name, Type: source.PluginID,
			Runtime: storage_plugins.RuntimeDesktopPlugin, PluginID: source.PluginID,
			PluginInstalled: source.PluginInstalled,
			PluginEnabled:   source.PluginEnabled,
			Enabled:         source.Enabled, Status: source.Status, LastError: source.LastError,
			Bucket: stringPointer(config["bucket"]), Region: stringPointer(config["region"]),
			Endpoint: stringPointer(config["endpoint"]), PublicURL: stringPointer(firstConfigValue(config, "publicURL", "publicUrl")),
			BasePath: stringPointer(config["basePath"]), Branch: stringPointer(config["branch"]),
			AccessMethod: stringPointer(config["accessMethod"]),
			Config:       config, Local: true,
		})
	}
	return result, nil
}

func stringPointer(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func firstConfigValue(config map[string]string, keys ...string) string {
	for _, key := range keys {
		if value := config[key]; value != "" {
			return value
		}
	}
	return ""
}
// GetDesktopStorageSources returns the plugin sources that are actually usable.
//
// Uninstalling a plugin deliberately keeps its source records so reinstalling
// restores the configuration, which means the registry can hold sources whose
// plugin is gone. Those cannot list objects, upload, or move — every operation
// fails in commandFor — so exposing them here produced dead entries: storage
// maintenance rendered a source tab that could only ever error, and cloud
// photos offered a "move to" target that could not accept a move.
//
// Disabling a plugin has the same effect as uninstalling it for every consumer
// of this list: the sources stay configured, but nothing can use them until the
// plugin is enabled again.
//
// Sources without their plugin stay visible in Settings (via GetStorageSources)
// so they can be reinstalled or deleted; they are only hidden where a working
// source is required.
func (a *App) GetDesktopStorageSources() []storage_plugins.SourceDTO {
	if a.StoragePlugins == nil {
		return []storage_plugins.SourceDTO{}
	}
	sources := a.StoragePlugins.ListSources()
	result := make([]storage_plugins.SourceDTO, 0, len(sources))
	for _, source := range sources {
		if !source.PluginInstalled || !source.PluginEnabled {
			continue
		}
		result = append(result, source)
	}
	return result
}

// GetDesktopStorageSourceCredentials reads credentials only when the user
// explicitly requests them from an editing form; list responses never expose
// credential values.
func (a *App) GetDesktopStorageSourceCredentials(sourceID string) (map[string]string, error) {
	if a.StoragePlugins == nil {
		return nil, errors.New("桌面存储插件未初始化")
	}
	return a.StoragePlugins.GetSourceCredentials(sourceID)
}

func (a *App) GetDesktopStoragePlugins() []storage_plugins.PluginDescriptor {
	if a.StoragePlugins == nil {
		return []storage_plugins.PluginDescriptor{}
	}
	return a.StoragePlugins.ListPlugins()
}

func (a *App) GetDesktopSystemPlugins() []storage_plugins.PluginDescriptor {
	if a.StoragePlugins == nil {
		return []storage_plugins.PluginDescriptor{}
	}
	return a.StoragePlugins.ListSystemPlugins()
}

func (a *App) GetDesktopPluginMarketplace(force bool) (storage_plugins.MarketplaceCatalog, error) {
	if a.PluginMarketplace == nil {
		return storage_plugins.MarketplaceCatalog{}, errors.New("插件市场未初始化")
	}
	ctx := a.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	return a.PluginMarketplace.Fetch(ctx, force)
}

func (a *App) InstallDesktopMarketplacePlugin(pluginID, version string) (storage_plugins.PluginDescriptor, error) {
	if a.PluginMarketplace == nil {
		return storage_plugins.PluginDescriptor{}, errors.New("插件市场未初始化")
	}
	ctx := a.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	descriptor, err := a.PluginMarketplace.Install(ctx, pluginID, version)
	if err == nil {
		a.refreshLibraryPreviewFormats()
	}
	return descriptor, err
}

func (a *App) ListDesktopSystemPluginVersions(pluginID string) ([]storage_plugins.PluginVersionDescriptor, error) {
	if a.StoragePlugins == nil {
		return []storage_plugins.PluginVersionDescriptor{}, errors.New("系统插件未初始化")
	}
	return a.StoragePlugins.ListSystemPluginVersions(pluginID)
}

func (a *App) ListDesktopStoragePluginVersions(pluginID string) ([]storage_plugins.PluginVersionDescriptor, error) {
	if a.StoragePlugins == nil {
		return []storage_plugins.PluginVersionDescriptor{}, errors.New("桌面存储插件未初始化")
	}
	return a.StoragePlugins.ListPluginVersions(pluginID)
}

func (a *App) SelectDesktopStoragePluginManifest() (string, error) {
	if a.wails == nil {
		return "", errors.New("桌面应用尚未启动")
	}
	return a.openFileDialog(&application.OpenFileDialogOptions{
		Title:                "选择存储插件目录",
		CanChooseDirectories: true,
		CanChooseFiles:       false,
	}).PromptForSingleSelection()
}

func (a *App) SelectDesktopStoragePluginPackage() (string, error) {
	if a.wails == nil {
		return "", errors.New("桌面应用尚未启动")
	}
	return a.openFileDialog(&application.OpenFileDialogOptions{
		Title:          "选择存储插件包",
		CanChooseFiles: true,
		Filters:        []application.FileFilter{{DisplayName: "Storage plugin package (*.zip)", Pattern: "*.zip"}},
	}).PromptForSingleSelection()
}

func (a *App) InstallDesktopStoragePlugin(pluginDirectory string) (storage_plugins.PluginDescriptor, error) {
	if a.StoragePlugins == nil {
		return storage_plugins.PluginDescriptor{}, errors.New("桌面存储插件未初始化")
	}
	descriptor, err := a.StoragePlugins.InstallPlugin(pluginDirectory)
	if err == nil {
		a.refreshLibraryPreviewFormats()
	}
	return descriptor, err
}

// refreshLibraryPreviewFormats re-learns the preview formats installed plugins
// can read after a plugin is installed, enabled, rolled back or removed, so
// formats that just became (un)readable are rescanned without a restart. It runs
// in the background because format discovery talks to each plugin over RPC.
func (a *App) refreshLibraryPreviewFormats() {
	if a.LocalLibrary == nil || a.StoragePlugins == nil {
		return
	}
	go a.LocalLibrary.RefreshPluginPreviewFormats(context.Background())
}

func (a *App) InstallDesktopSystemPlugin(pluginDirectory string) (storage_plugins.PluginDescriptor, error) {
	if a.StoragePlugins == nil {
		return storage_plugins.PluginDescriptor{}, errors.New("系统插件未初始化")
	}
	descriptor, err := a.StoragePlugins.InstallSystemPlugin(pluginDirectory)
	if err != nil {
		return storage_plugins.PluginDescriptor{}, err
	}
	a.refreshLibraryPreviewFormats()
	return descriptor, nil
}

func (a *App) InstallDesktopStoragePluginPackage(packagePath string) (storage_plugins.PluginDescriptor, error) {
	if a.StoragePlugins == nil {
		return storage_plugins.PluginDescriptor{}, errors.New("桌面存储插件未初始化")
	}
	descriptor, err := a.StoragePlugins.InstallPluginPackage(packagePath)
	if err != nil {
		return storage_plugins.PluginDescriptor{}, err
	}
	a.refreshLibraryPreviewFormats()
	return descriptor, nil
}

func (a *App) InstallDesktopSystemPluginPackage(packagePath string) (storage_plugins.PluginDescriptor, error) {
	if a.StoragePlugins == nil {
		return storage_plugins.PluginDescriptor{}, errors.New("系统插件未初始化")
	}
	descriptor, err := a.StoragePlugins.InstallSystemPluginPackage(packagePath)
	if err != nil {
		return storage_plugins.PluginDescriptor{}, err
	}
	a.refreshLibraryPreviewFormats()
	return descriptor, nil
}

func (a *App) RollbackDesktopStoragePlugin(pluginID, version string) error {
	if a.StoragePlugins == nil {
		return errors.New("桌面存储插件未初始化")
	}
	if err := a.StoragePlugins.RollbackPlugin(pluginID, version); err != nil {
		return err
	}
	a.refreshLibraryPreviewFormats()
	return nil
}

func (a *App) RollbackDesktopSystemPlugin(pluginID, version string) error {
	if a.StoragePlugins == nil {
		return errors.New("系统插件未初始化")
	}
	if err := a.StoragePlugins.RollbackSystemPlugin(pluginID, version); err != nil {
		return err
	}
	a.refreshLibraryPreviewFormats()
	return nil
}

func (a *App) UninstallDesktopStoragePlugin(pluginID string) error {
	if a.StoragePlugins == nil {
		return errors.New("桌面存储插件未初始化")
	}
	if err := a.StoragePlugins.UninstallPlugin(pluginID); err != nil {
		return err
	}
	a.refreshLibraryPreviewFormats()
	return nil
}

func (a *App) UninstallDesktopSystemPlugin(pluginID string) error {
	if a.StoragePlugins == nil {
		return errors.New("系统插件未初始化")
	}
	if err := a.StoragePlugins.UninstallSystemPlugin(pluginID); err != nil {
		return err
	}
	a.refreshLibraryPreviewFormats()
	return nil
}

func (a *App) OpenDesktopStoragePluginLocation(pluginID string) error {
	if a.StoragePlugins == nil {
		return errors.New("桌面存储插件未初始化")
	}
	location, err := a.StoragePlugins.PluginLocation(pluginID)
	if err != nil {
		return err
	}
	switch runtime.GOOS {
	case "windows":
		return exec.Command("explorer", location).Start()
	case "darwin":
		return exec.Command("open", location).Start()
	default:
		return exec.Command("xdg-open", location).Start()
	}
}

func (a *App) OpenDesktopSystemPluginLocation(pluginID string) error {
	return a.OpenDesktopStoragePluginLocation(pluginID)
}

// SetDesktopSystemPluginEnabled flips the plugin-level enable switch. Disabling
// keeps the package, its sources and its settings; the host simply refuses to
// start any of that plugin's runtimes until it is enabled again.
func (a *App) SetDesktopSystemPluginEnabled(pluginID string, enabled bool) error {
	if a.StoragePlugins == nil {
		return errors.New("系统插件未初始化")
	}
	if err := a.StoragePlugins.SetPluginEnabled(pluginID, enabled); err != nil {
		return err
	}
	a.refreshLibraryPreviewFormats()
	return nil
}

func (a *App) CreateDesktopStorageSource(input storage_plugins.SourceInput) (storage_plugins.SourceDTO, error) {
	if a.StoragePlugins == nil {
		return storage_plugins.SourceDTO{}, errors.New("桌面存储插件未初始化")
	}
	source, err := a.StoragePlugins.CreateSource(input)
	if err != nil {
		return storage_plugins.SourceDTO{}, err
	}
	a.syncStorageSourceToCloud(source, false)
	return source, nil
}

func (a *App) UpdateDesktopStorageSource(input storage_plugins.SourceInput) (storage_plugins.SourceDTO, error) {
	if a.StoragePlugins == nil {
		return storage_plugins.SourceDTO{}, errors.New("桌面存储插件未初始化")
	}
	source, err := a.StoragePlugins.UpdateSource(input)
	if err != nil {
		return storage_plugins.SourceDTO{}, err
	}
	a.syncStorageSourceToCloud(source, false)
	return source, nil
}

func (a *App) SetDesktopStorageSourceEnabled(id string, enabled bool) (storage_plugins.SourceDTO, error) {
	if a.StoragePlugins == nil {
		return storage_plugins.SourceDTO{}, errors.New("桌面存储插件未初始化")
	}
	return a.StoragePlugins.SetSourceEnabled(id, enabled)
}

func (a *App) DeleteDesktopStorageSource(id string) error {
	if a.StoragePlugins == nil {
		return errors.New("桌面存储插件未初始化")
	}
	if err := a.StoragePlugins.DeleteSource(id); err != nil {
		return err
	}
	a.syncStorageSourceToCloud(storage_plugins.SourceDTO{ID: id}, true)
	return nil
}

func (a *App) TestDesktopStorageSource(sourceID string) (storage_plugins.HealthResult, error) {
	if a.StoragePlugins == nil {
		return storage_plugins.HealthResult{Status: "error"}, errors.New("桌面存储插件未初始化")
	}
	return a.StoragePlugins.TestSource(context.Background(), sourceID)
}

// TestDesktopStorageSourceConfig 用尚未保存的配置与凭据试跑一次连接测试。
// 沙箱插件界面在填表阶段调用它，因此宿主不能要求用户先落库：失败时不应
// 在存储源列表里留下任何痕迹。sourceID 可留空（新增场景）；传值时仅用于
// 把留空的凭据回落到该来源已保存的凭据，且要求来源属于同一个插件。
func (a *App) TestDesktopStorageSourceConfig(pluginID string, sourceID string, config map[string]string, credentials map[string]string) (storage_plugins.HealthResult, error) {
	if a.StoragePlugins == nil {
		return storage_plugins.HealthResult{Status: "error"}, errors.New("桌面存储插件未初始化")
	}
	return a.StoragePlugins.TestSourceConfig(a.storageContext(), pluginID, sourceID, config, credentials)
}

// ─── Storage Scan/Cleanup ─────────────────────────────
//
// The storage maintenance page lists two kinds of source and routes each one to
// its own backend:
//
//   - Desktop plugin sources are reconciled locally: the object listing comes
//     from the plugin runtime and the ownership records come from the local
//     library's cloud projection. These work offline.
//   - Server sources (builtin local / s3 / github, plus server-side
//     StorageSource rows) are administered over the authenticated proxy. The
//     Desktop holds no credentials for them by design, so they cannot take the
//     plugin path.
//
// params.Kind selects the backend; an absent Kind means plugin, which keeps
// older callers working.

func (a *App) storageContext() context.Context {
	if a.ctx != nil {
		return a.ctx
	}
	return context.Background()
}

func (a *App) ScanStorage(params media.StorageScanParams) (*media.StorageScanResult, error) {
	if params.Kind == media.StorageKindWeb {
		if a.StorageWebService == nil {
			return nil, errors.New("服务器存储服务未初始化")
		}
		return a.StorageWebService.Scan(params)
	}
	if a.StorageMaintenance == nil {
		return nil, errors.New("存储整理服务未初始化")
	}
	return a.StorageMaintenance.Scan(a.storageContext(), params.Provider)
}

func (a *App) CleanupStorage(params media.StorageCleanupParams) (*media.StorageCleanupResult, error) {
	if params.Kind == media.StorageKindWeb {
		if a.StorageWebService == nil {
			return nil, errors.New("服务器存储服务未初始化")
		}
		return a.StorageWebService.Cleanup(params)
	}
	if a.StorageMaintenance == nil {
		return nil, errors.New("存储整理服务未初始化")
	}
	return a.StorageMaintenance.Cleanup(a.storageContext(), params.Provider, params.Keys)
}

// FixMissingPhotos repairs records whose files are gone. The two backends do
// genuinely different things — the server deletes its photo rows, the Desktop
// clears its own stale cloud projection — so they must not be merged.
func (a *App) FixMissingPhotos(params media.StorageMissingParams) (*media.FixMissingPhotosResult, error) {
	if params.Kind == media.StorageKindWeb {
		if a.StorageWebService == nil {
			return nil, errors.New("服务器存储服务未初始化")
		}
		return a.StorageWebService.FixMissing(params.PhotoIDs)
	}
	if a.StorageMaintenance == nil {
		return nil, errors.New("存储整理服务未初始化")
	}
	return a.StorageMaintenance.FixMissing(params.PhotoIDs)
}

// GenerateThumbnail re-queues thumbnail generation. Web sources ask the server
// to regenerate; plugin sources run the local derivative pipeline.
func (a *App) GenerateThumbnail(params media.StorageThumbnailParams) error {
	if params.Kind == media.StorageKindWeb {
		if a.StorageWebService == nil {
			return errors.New("服务器存储服务未初始化")
		}
		return a.StorageWebService.GenerateThumbnail(params.PhotoID)
	}
	if a.StorageMaintenance == nil {
		return errors.New("存储整理服务未初始化")
	}
	return a.StorageMaintenance.GenerateThumbnail(params.PhotoID)
}
