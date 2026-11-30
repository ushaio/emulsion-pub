package storage_plugins

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mo-gallery-desktop/appdata"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/plugin_core"
)

const (
	marketplaceSchemaVersion           = 1
	marketplaceIndexMaxBytes           = 4 * 1024 * 1024
	marketplaceCacheTTL                = 15 * time.Minute
	marketplaceCacheFileName           = "repository-index.json"
	marketplaceCategoriesCacheFileName = "repository-categories.json"
	marketplaceRepositoryName          = "MO Gallery 官方插件仓库"
)

// BuiltInPluginRepositoryURL is owned by the host; the renderer cannot supply a repository URL.
const BuiltInPluginRepositoryURL = "https://raw.githubusercontent.com/ushaio/mo-gallery-plugin/master/index.json"

// BuiltInPluginCategoriesURL 是插件仓库的分类清单：它把「市场有哪些分类、按什么顺序、叫什么名字」
// 这一层数据从客户端搬到了仓库里，所以加一栏只需要改这份文件，不必发客户端版本。地址同样由宿主
// 拥有，渲染层不能自己塞一个仓库地址进来。
const BuiltInPluginCategoriesURL = "https://raw.githubusercontent.com/ushaio/mo-gallery-plugin/master/categories.json"

// MarketplaceCategory 是分类清单里的一栏。ID 是索引 `plugins[].category` 引用的稳定 slug（不随
// 界面语言变化）；Name 是「界面语言代码 → 显示名」；Domains 是这一栏负责的插件能力域，插件没有
// 声明 `category` 时界面用它从 `contributions[].domain` 反推分栏。
type MarketplaceCategory struct {
	ID      string            `json:"id"`
	Name    map[string]string `json:"name,omitempty"`
	Domains []string          `json:"domains,omitempty"`
}

type MarketplaceArtifact struct {
	URL    string `json:"url"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

// MarketplaceCategories 是索引里 `category` 的解析结果。两种写法都收，因为货架摆放
// 是运营侧的事，同一个插件允许同时挂在多个分类下：
//
//	"category": "storage"
//	"category": ["image", "image-editing"]
//
// 宿主只做去空白、统一小写、按书写顺序去重，既不校验取值、也不给默认值：货架词表
// 跟着界面演进，旧缓存索引与第三方索引都可能带界面还不认识的 slug，界面会把不认识
// 的取值原样显示成独立一栏，所以这里丢掉它反而会丢信息。
type MarketplaceCategories []string

func (c *MarketplaceCategories) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" || trimmed == "null" {
		*c = nil
		return nil
	}
	raw := []string{}
	if strings.HasPrefix(trimmed, "[") {
		if err := json.Unmarshal(data, &raw); err != nil {
			return err
		}
	} else {
		var single string
		if err := json.Unmarshal(data, &single); err != nil {
			return err
		}
		raw = append(raw, single)
	}
	normalized := make(MarketplaceCategories, 0, len(raw))
	seen := make(map[string]struct{}, len(raw))
	for _, item := range raw {
		id := strings.ToLower(strings.TrimSpace(item))
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		normalized = append(normalized, id)
	}
	if len(normalized) == 0 {
		*c = nil
		return nil
	}
	*c = normalized
	return nil
}

// MarketplaceText 是索引里可国际化的文案（`name` / `description`）。两种写法都收：
//
//	"name": "S3-compatible / R2"
//	"name": { "zh": "S3 兼容 / R2", "en": "S3-compatible / R2" }
//
// 写单个字符串表示每个界面语言都用它（旧索引与第三方索引都长这样）；写成映射则由界面按当前
// 语言取用。宿主把单个字符串广播到 zh 与 en，于是渲染层拿到的永远是映射、不必自己判断格式；
// 键统一去空白小写、丢掉空值，值不做翻译校验——缺哪个语言由仓库侧的校验器把关。
type MarketplaceText map[string]string

func (t *MarketplaceText) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" || trimmed == "null" {
		*t = nil
		return nil
	}
	if strings.HasPrefix(trimmed, "{") {
		var raw map[string]string
		if err := json.Unmarshal(data, &raw); err != nil {
			return err
		}
		normalized := make(MarketplaceText, len(raw))
		for locale, text := range raw {
			key := strings.ToLower(strings.TrimSpace(locale))
			value := strings.TrimSpace(text)
			if key == "" || value == "" {
				continue
			}
			normalized[key] = value
		}
		if len(normalized) == 0 {
			*t = nil
			return nil
		}
		*t = normalized
		return nil
	}
	var single string
	if err := json.Unmarshal(data, &single); err != nil {
		return err
	}
	single = strings.TrimSpace(single)
	if single == "" {
		*t = nil
		return nil
	}
	*t = MarketplaceText{"zh": single, "en": single}
	return nil
}

// canonical 取一个与界面语言无关的文案，只用于「名称是不是空的」判断和列表排序：优先英文，
// 其次中文，都没有时取键名最小的那个，保证同一份索引在任何界面上排出来的顺序都一致。
func (t MarketplaceText) canonical() string {
	if text := t["en"]; text != "" {
		return text
	}
	if text := t["zh"]; text != "" {
		return text
	}
	best := ""
	bestKey := ""
	for locale, text := range t {
		if text == "" {
			continue
		}
		if bestKey == "" || locale < bestKey {
			bestKey, best = locale, text
		}
	}
	return best
}

type MarketplacePlugin struct {
	ID string `json:"id"`
	// Name 与 Description 是索引里的显示文案，单个字符串或「界面语言代码 → 文案」映射都收，
	// 界面按当前语言取用（见 MarketplaceText）；Name 必填，Description 可省略。
	Name           MarketplaceText `json:"name"`
	Description    MarketplaceText `json:"description,omitempty"`
	Author         string          `json:"author,omitempty"`
	Version        string          `json:"version"`
	CoreAPIVersion string          `json:"coreApiVersion"`
	// MinDesktopVersion 是索引里的最低桌面端版本（如 0.8.6）：比它旧的 Desktop 仍然会看到
	// 这个插件，但装不了——条目照常列出，只是不可用并给出原因（见 applyDesktopRequirement）。
	MinDesktopVersion string `json:"minDesktopVersion,omitempty"`
	// Category 是索引里的货架名（`storage` / `image` / `image-editing` / …），市场页据此把
	// 插件归到左侧分类栏下；同一个插件可以同时摆在多个货架上。索引里没有这一项时留空，
	// 界面按「其他」处理——旧缓存索引、第三方索引都可能不带它，所以这里不做校验、
	// 也不给它默认值。
	Category            MarketplaceCategories          `json:"category,omitempty"`
	Contributions       []plugin_core.Contribution     `json:"contributions,omitempty"`
	Homepage            string                         `json:"homepage,omitempty"`
	Repository          string                         `json:"repository,omitempty"`
	Platforms           map[string]MarketplaceArtifact `json:"platforms,omitempty"`
	Available           bool                           `json:"available"`
	CompatibilityStatus string                         `json:"compatibilityStatus"`
	InstalledVersion    string                         `json:"installedVersion,omitempty"`
	UpdateAvailable     bool                           `json:"updateAvailable"`
}

type MarketplaceCatalog struct {
	SchemaVersion int                 `json:"schemaVersion"`
	SourceName    string              `json:"sourceName"`
	SourceURL     string              `json:"sourceUrl"`
	UpdatedAt     string              `json:"updatedAt,omitempty"`
	FetchedAt     string              `json:"fetchedAt"`
	Cached        bool                `json:"cached"`
	Stale         bool                `json:"stale"`
	Warning       string              `json:"warning,omitempty"`
	Plugins       []MarketplacePlugin `json:"plugins"`
	// Categories 是仓库分类清单里的分类，按仓库给出的顺序排列。渲染层据此渲染左栏——栏名与
	// 顺序都来自这里，而不是写死在客户端代码里。清单拉不到时是空数组，界面会退回「按插件自己
	// 写的 slug 分栏、再按能力域兜底」，所以这一项始终给数组、不给 null。
	Categories []MarketplaceCategory `json:"categories"`
}

type marketplaceIndex struct {
	SchemaVersion int                 `json:"schemaVersion"`
	UpdatedAt     string              `json:"updatedAt,omitempty"`
	Plugins       []MarketplacePlugin `json:"plugins"`
}

type marketplaceCategoryIndex struct {
	SchemaVersion int                   `json:"schemaVersion"`
	UpdatedAt     string                `json:"updatedAt,omitempty"`
	Categories    []MarketplaceCategory `json:"categories"`
}

type Marketplace struct {
	manager             *Manager
	indexURL            string
	categoriesURL       string
	cachePath           string
	categoriesCachePath string
	client              *http.Client
	downloadClient      *http.Client
	now                 func() time.Time
	// desktopVersion 是当前运行的 Desktop 版本，用来判「这条条目要求的最低版本满足了没有」。
	// 由 SetDesktopVersion 注入；为空表示版本未知，此时不做版本闸门（见 applyDesktopRequirement）。
	desktopVersion        string
	mu                    sync.Mutex
	cached                *MarketplaceCatalog
	cachedAt              time.Time
	downloading           map[string]bool
	validateIndexURL      func(string) error
	validateCategoriesURL func(string) error
	validateArtifactURL   func(string) error
}

func NewMarketplace(configDir string, manager *Manager) *Marketplace {
	return &Marketplace{
		manager:             manager,
		indexURL:            BuiltInPluginRepositoryURL,
		categoriesURL:       BuiltInPluginCategoriesURL,
		cachePath:           filepath.Join(appdata.New(configDir).Marketplace, marketplaceCacheFileName),
		categoriesCachePath: filepath.Join(appdata.New(configDir).Marketplace, marketplaceCategoriesCacheFileName),
		client:              &http.Client{Timeout: 20 * time.Second, CheckRedirect: validateMarketplaceIndexRedirect},
		downloadClient: &http.Client{
			Transport:     &http.Transport{Proxy: http.ProxyFromEnvironment, ResponseHeaderTimeout: 30 * time.Second},
			CheckRedirect: validateMarketplaceDownloadRedirect,
		},
		now:                   time.Now,
		downloading:           make(map[string]bool),
		validateIndexURL:      validateMarketplaceIndexURL,
		validateCategoriesURL: validateMarketplaceCategoriesURL,
		validateArtifactURL:   validateMarketplaceArtifactURL,
	}
}

// SetDesktopVersion 告诉市场当前运行的 Desktop 版本，用于 minDesktopVersion 判定；版本号在
// package main（读 package.json），所以由 App 启动时注入。
func (m *Marketplace) SetDesktopVersion(version string) {
	if m == nil {
		return
	}
	m.mu.Lock()
	m.desktopVersion = strings.TrimSpace(version)
	m.mu.Unlock()
}

func (m *Marketplace) Fetch(ctx context.Context, force bool) (MarketplaceCatalog, error) {
	if m == nil {
		return MarketplaceCatalog{}, errors.New("插件市场未初始化")
	}
	now := m.now()
	if !force {
		m.mu.Lock()
		cached := cloneMarketplaceCatalog(m.cached)
		cachedAt := m.cachedAt
		m.mu.Unlock()
		if cached != nil && now.Sub(cachedAt) < marketplaceCacheTTL {
			cached.Cached = true
			m.finalizeCatalog(cached)
			return *cached, nil
		}
	}

	catalog, err := m.fetchRemote(ctx, now)
	if err == nil {
		m.mu.Lock()
		m.cached = cloneMarketplaceCatalog(&catalog)
		m.cachedAt = now
		m.mu.Unlock()
		m.finalizeCatalog(&catalog)
		return catalog, nil
	}

	cached, cacheErr := m.readCache(now)
	if cacheErr == nil {
		cached.Cached = true
		cached.Stale = true
		cached.Warning = "无法连接插件仓库，当前显示本地缓存"
		m.finalizeCatalog(&cached)
		return cached, nil
	}
	return MarketplaceCatalog{}, fmt.Errorf("获取插件市场失败: %w", err)
}

func (m *Marketplace) fetchRemote(ctx context.Context, now time.Time) (MarketplaceCatalog, error) {
	if err := m.validateIndexURL(m.indexURL); err != nil {
		return MarketplaceCatalog{}, err
	}
	data, err := m.fetchRepoFile(ctx, m.indexURL, "索引")
	if err != nil {
		return MarketplaceCatalog{}, err
	}
	catalog, err := parseMarketplaceIndex(data, m.indexURL, now)
	if err != nil {
		return MarketplaceCatalog{}, err
	}
	catalog.Categories = m.fetchCategories(ctx)
	if err := m.writeCache(data); err != nil {
		catalog.Warning = "插件列表已更新，但无法写入本地缓存"
	}
	return catalog, nil
}

// fetchRepoFile 拉取仓库里的一个 JSON 文件。索引与分类清单共用一套请求头、状态码检查与
// 大小上限，免得两份实现慢慢漂移。
func (m *Marketplace) fetchRepoFile(ctx context.Context, rawURL, label string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "mo-gallery-desktop-plugin-marketplace")
	resp, err := m.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("插件仓库返回 HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, marketplaceIndexMaxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > marketplaceIndexMaxBytes {
		return nil, fmt.Errorf("插件仓库%s超过大小限制", label)
	}
	return data, nil
}

// fetchCategories 拉取分类清单。它决定的是界面分栏，拉不到的后果是「退回按插件自己写的
// slug 与能力域分栏」，不是市场不可用，所以这里静默降级：先试远端，再试本地缓存，最后给空
// 列表——绝不能因为分类清单的问题把整个插件列表也拖崩。
func (m *Marketplace) fetchCategories(ctx context.Context) []MarketplaceCategory {
	if err := m.validateCategoriesURL(m.categoriesURL); err != nil {
		return m.cachedCategories()
	}
	data, err := m.fetchRepoFile(ctx, m.categoriesURL, "分类清单")
	if err != nil {
		return m.cachedCategories()
	}
	categories, err := parseMarketplaceCategories(data)
	if err != nil {
		return m.cachedCategories()
	}
	_ = m.writeCategoriesCache(data)
	return categories
}

func (m *Marketplace) cachedCategories() []MarketplaceCategory {
	categories, err := m.readCategoriesCache()
	if err != nil {
		return []MarketplaceCategory{}
	}
	return categories
}

// parseMarketplaceCategories 解析分类清单。和索引一样只做「去空白、统一小写 id、去重」这类
// 归一化，不校验 slug 形状也不排序：顺序就是界面左栏的顺序，是仓库在文件里排好的；仓库侧的
// `npm run check` 才是挡住错值的地方（宿主读到的还可能是第三方镜像或旧缓存，宁可能显示也不要
// 因为一条写坏的分栏把整份清单丢掉）。
func parseMarketplaceCategories(data []byte) ([]MarketplaceCategory, error) {
	var index marketplaceCategoryIndex
	if err := json.Unmarshal(data, &index); err != nil {
		return nil, fmt.Errorf("解析插件仓库分类清单失败: %w", err)
	}
	if index.SchemaVersion != marketplaceSchemaVersion {
		return nil, fmt.Errorf("不支持的插件仓库分类清单版本: %d", index.SchemaVersion)
	}
	categories := make([]MarketplaceCategory, 0, len(index.Categories))
	seen := make(map[string]struct{}, len(index.Categories))
	for _, category := range index.Categories {
		id := strings.ToLower(strings.TrimSpace(category.ID))
		if id == "" {
			continue
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		normalized := MarketplaceCategory{ID: id}
		for locale, label := range category.Name {
			locale = strings.TrimSpace(locale)
			label = strings.TrimSpace(label)
			if locale == "" || label == "" {
				continue
			}
			if normalized.Name == nil {
				normalized.Name = make(map[string]string, len(category.Name))
			}
			normalized.Name[locale] = label
		}
		for _, domain := range category.Domains {
			domain = strings.ToLower(strings.TrimSpace(domain))
			if domain == "" || slices.Contains(normalized.Domains, domain) {
				continue
			}
			normalized.Domains = append(normalized.Domains, domain)
		}
		categories = append(categories, normalized)
	}
	return categories, nil
}

func parseMarketplaceIndex(data []byte, sourceURL string, fetchedAt time.Time) (MarketplaceCatalog, error) {
	var index marketplaceIndex
	if err := json.Unmarshal(data, &index); err != nil {
		return MarketplaceCatalog{}, fmt.Errorf("解析插件仓库索引失败: %w", err)
	}
	if index.SchemaVersion != marketplaceSchemaVersion {
		return MarketplaceCatalog{}, fmt.Errorf("不支持的插件仓库索引版本: %d", index.SchemaVersion)
	}
	// Keep the Wails JSON contract stable even when a repository omits the list
	// or explicitly sends null: the renderer expects an array.
	if index.Plugins == nil {
		index.Plugins = []MarketplacePlugin{}
	}
	seen := make(map[string]struct{}, len(index.Plugins))
	platform := currentPlatformKey()
	// 单条写坏的条目不能把整份索引一起废掉：仓库里新增一条别人还没升级就能解析的记录，
	// 代价不该是所有人的插件市场全部打不开。坏条目跳过并记进 Warning，其余照常上架。
	var rejected []string
	plugins := make([]MarketplacePlugin, 0, len(index.Plugins))
	for i := range index.Plugins {
		plugin := index.Plugins[i]
		plugin.ID = strings.TrimSpace(plugin.ID)
		plugin.Version = strings.TrimSpace(plugin.Version)
		plugin.CoreAPIVersion = strings.TrimSpace(plugin.CoreAPIVersion)
		plugin.MinDesktopVersion = strings.TrimSpace(plugin.MinDesktopVersion)
		// 最低桌面端版本：新字段，旧索引不带它；写错就等于给用户一条永远装不上的条目，
		// 所以在这里就挡掉（与插件版本号的严格程度一致）。
		if plugin.MinDesktopVersion != "" && !validDesktopVersion(plugin.MinDesktopVersion) {
			rejected = append(rejected, fmt.Sprintf("%s（最低桌面端版本 %s）", plugin.ID, plugin.MinDesktopVersion))
			continue
		}
		if !validPluginID(plugin.ID) || plugin.Name.canonical() == "" || !validMarketplaceVersion(plugin.Version) {
			rejected = append(rejected, plugin.ID)
			continue
		}
		if _, exists := seen[plugin.ID]; exists {
			rejected = append(rejected, plugin.ID+"（重复）")
			continue
		}
		seen[plugin.ID] = struct{}{}
		var invalidPlatform string
		for key, artifact := range plugin.Platforms {
			if !isSupportedPlatformKey(key) {
				invalidPlatform = "包含无效平台: " + key
				break
			}
			if err := validateMarketplaceArtifact(artifact); err != nil {
				invalidPlatform = key + " 包无效"
				break
			}
		}
		if invalidPlatform != "" {
			rejected = append(rejected, plugin.ID+"（"+invalidPlatform+"）")
			continue
		}
		plugin.Available = false
		plugin.CompatibilityStatus = "compatible"
		if plugin.CoreAPIVersion != pluginAPIVersion {
			plugin.CompatibilityStatus = "需要 Plugin Core API " + plugin.CoreAPIVersion
		} else if _, ok := plugin.Platforms[platform]; !ok {
			plugin.CompatibilityStatus = "当前平台暂无安装包"
		} else {
			plugin.Available = true
		}
		plugins = append(plugins, plugin)
	}
	index.Plugins = plugins
	sort.Slice(index.Plugins, func(i, j int) bool {
		return strings.ToLower(index.Plugins[i].Name.canonical()) < strings.ToLower(index.Plugins[j].Name.canonical())
	})
	catalog := MarketplaceCatalog{
		SchemaVersion: index.SchemaVersion,
		SourceName:    marketplaceRepositoryName,
		SourceURL:     sourceURL,
		UpdatedAt:     index.UpdatedAt,
		FetchedAt:     fetchedAt.UTC().Format(time.RFC3339),
		Plugins:       index.Plugins,
	}
	if len(rejected) > 0 {
		catalog.Warning = "插件仓库里有 " + strconv.Itoa(len(rejected)) + " 条条目被跳过: " + strings.Join(rejected, "、")
	}
	return catalog, nil
}

func (m *Marketplace) Install(ctx context.Context, pluginID, version string) (PluginDescriptor, error) {
	if m == nil || m.manager == nil {
		return PluginDescriptor{}, errors.New("插件市场未初始化")
	}
	pluginID, version = strings.TrimSpace(pluginID), strings.TrimSpace(version)
	catalog, err := m.Fetch(ctx, false)
	if err != nil {
		return PluginDescriptor{}, err
	}
	var selected *MarketplacePlugin
	for i := range catalog.Plugins {
		if catalog.Plugins[i].ID == pluginID && catalog.Plugins[i].Version == version {
			selected = &catalog.Plugins[i]
			break
		}
	}
	if selected == nil {
		return PluginDescriptor{}, errors.New("插件或版本不在内置仓库中")
	}
	if !selected.Available {
		return PluginDescriptor{}, errors.New(selected.CompatibilityStatus)
	}
	artifact := selected.Platforms[currentPlatformKey()]
	key := pluginID + "@" + version
	m.mu.Lock()
	if m.downloading[key] {
		m.mu.Unlock()
		return PluginDescriptor{}, errors.New("该插件正在下载安装")
	}
	m.downloading[key] = true
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		delete(m.downloading, key)
		m.mu.Unlock()
	}()

	packagePath, err := m.download(ctx, pluginID, version, artifact)
	if err != nil {
		return PluginDescriptor{}, err
	}
	defer os.Remove(packagePath)
	return m.manager.InstallSystemPluginPackage(packagePath)
}

func (m *Marketplace) download(ctx context.Context, pluginID, version string, artifact MarketplaceArtifact) (string, error) {
	if err := m.validateArtifactURL(artifact.URL); err != nil {
		return "", err
	}
	downloadDir := filepath.Join(filepath.Dir(m.cachePath), "downloads")
	if err := os.MkdirAll(downloadDir, 0o700); err != nil {
		return "", fmt.Errorf("创建插件下载目录失败: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, artifact.URL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "mo-gallery-desktop-plugin-marketplace")
	resp, err := m.downloadClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("下载插件失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("下载插件失败: HTTP %d", resp.StatusCode)
	}
	if resp.ContentLength > artifact.Size || resp.ContentLength > maxPluginPackageBytes {
		return "", errors.New("插件包响应超过大小限制")
	}
	file, err := os.CreateTemp(downloadDir, ".plugin-*.zip.part")
	if err != nil {
		return "", err
	}
	partialPath := file.Name()
	completed := false
	defer func() {
		_ = file.Close()
		if !completed {
			_ = os.Remove(partialPath)
		}
	}()
	hash := sha256.New()
	written, err := io.Copy(io.MultiWriter(file, hash), io.LimitReader(resp.Body, maxPluginPackageBytes+1))
	if err != nil {
		return "", fmt.Errorf("保存插件包失败: %w", err)
	}
	if err := file.Close(); err != nil {
		return "", err
	}
	if written != artifact.Size {
		return "", fmt.Errorf("插件包大小不匹配: 期望 %d，实际 %d", artifact.Size, written)
	}
	actual := hex.EncodeToString(hash.Sum(nil))
	if !strings.EqualFold(actual, normalizeSHA256(artifact.SHA256)) {
		return "", errors.New("插件包 SHA-256 校验失败")
	}
	target := filepath.Join(downloadDir, pluginID+"-"+version+"-"+runtime.GOOS+"-"+runtime.GOARCH+".zip")
	_ = os.Remove(target)
	if err := os.Rename(partialPath, target); err != nil {
		return "", err
	}
	completed = true
	return target, nil
}

// finalizeCatalog 是 Fetch 每条返回路径（内存缓存 / 远端 / 降级磁盘缓存）的收尾，Install 也经由
// Fetch：把「这条条目在当前 Desktop 上能不能装」的判断挂在这里，一次覆盖所有入口。
func (m *Marketplace) finalizeCatalog(catalog *MarketplaceCatalog) {
	m.applyDesktopRequirement(catalog)
	m.enrichInstalled(catalog)
}

// applyDesktopRequirement 按索引里的 minDesktopVersion 判定条目在当前 Desktop 上是否可用。
// 不满足时把条目标成不可用、把原因写进 CompatibilityStatus，**条目本身照常留在列表里**：界面
// 据此显示「为什么装不了」，Install 也因为 Available=false 而拒绝（见 Install）。已经因平台 /
// 能力域不可用的条目保留它自己的原因，不用版本号去覆盖。
func (m *Marketplace) applyDesktopRequirement(catalog *MarketplaceCatalog) {
	if m == nil || catalog == nil {
		return
	}
	m.mu.Lock()
	current := strings.TrimSpace(m.desktopVersion)
	m.mu.Unlock()
	// 版本未知（调用方没注入，或版本号写法解析不了）时不判定：宁可放行、让域能力校验兜底，
	// 也不要因为一个字符串把整个市场标成不可用。
	if current == "" {
		return
	}
	// 开发者模式豁免：本地开发时 Desktop 版本号常常还停在上一版，而插件已经声明了下一版；
	// 与「开发者模式可装未签名包」是同一条豁免（装完仍要过域能力校验）。
	if m.manager != nil && m.manager.developerMode {
		return
	}
	for i := range catalog.Plugins {
		plugin := &catalog.Plugins[i]
		minimum := strings.TrimSpace(plugin.MinDesktopVersion)
		if minimum == "" || !plugin.Available {
			continue
		}
		comparison, ok := compareDesktopVersions(current, minimum)
		if !ok || comparison >= 0 {
			continue
		}
		plugin.Available = false
		plugin.CompatibilityStatus = "需要 Desktop " + minimum + " 或更高版本（当前 " + current + "）"
	}
}
func (m *Marketplace) enrichInstalled(catalog *MarketplaceCatalog) {
	if catalog == nil || m.manager == nil {
		return
	}
	installed := make(map[string]string)
	for _, plugin := range m.manager.ListSystemPlugins() {
		if plugin.Installed {
			installed[plugin.ID] = plugin.Version
		}
	}
	for i := range catalog.Plugins {
		version := installed[catalog.Plugins[i].ID]
		catalog.Plugins[i].InstalledVersion = version
		catalog.Plugins[i].UpdateAvailable = version != "" && compareMarketplaceVersions(catalog.Plugins[i].Version, version) > 0
	}
}

// writeCacheFile 先写临时文件再原子改名，读侧不会看到半个 JSON。索引与分类清单共用。
func writeCacheFile(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	temporary, err := os.CreateTemp(filepath.Dir(path), ".repository-*.json")
	if err != nil {
		return err
	}
	name := temporary.Name()
	defer os.Remove(name)
	if _, err := temporary.Write(data); err != nil {
		_ = temporary.Close()
		return err
	}
	if err := temporary.Close(); err != nil {
		return err
	}
	_ = os.Remove(path)
	return os.Rename(name, path)
}

func (m *Marketplace) writeCache(data []byte) error {
	return writeCacheFile(m.cachePath, data)
}

func (m *Marketplace) writeCategoriesCache(data []byte) error {
	return writeCacheFile(m.categoriesCachePath, data)
}

func (m *Marketplace) readCache(now time.Time) (MarketplaceCatalog, error) {
	data, err := os.ReadFile(m.cachePath)
	if err != nil {
		return MarketplaceCatalog{}, err
	}
	catalog, err := parseMarketplaceIndex(data, m.indexURL, now)
	if err != nil {
		return MarketplaceCatalog{}, err
	}
	catalog.Categories = m.cachedCategories()
	return catalog, nil
}

func (m *Marketplace) readCategoriesCache() ([]MarketplaceCategory, error) {
	data, err := os.ReadFile(m.categoriesCachePath)
	if err != nil {
		return nil, err
	}
	return parseMarketplaceCategories(data)
}

// validateMarketplaceRepoURL 校验内置仓库里某个固定文件的地址。仓库地址由宿主拥有，
// 渲染层不能自己塞一个进来，所以这里连文件名一起写死。
func validateMarketplaceRepoURL(raw, fileName string) error {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" || !strings.EqualFold(parsed.Hostname(), "raw.githubusercontent.com") || parsed.Path != "/ushaio/mo-gallery-plugin/master/"+fileName {
		return errors.New("内置插件仓库地址无效")
	}
	return nil
}

func validateMarketplaceIndexURL(raw string) error {
	return validateMarketplaceRepoURL(raw, "index.json")
}

func validateMarketplaceCategoriesURL(raw string) error {
	return validateMarketplaceRepoURL(raw, "categories.json")
}

// 索引与分类清单共用同一个 client，重定向只允许回到本仓库这两个固定文件。
func validateMarketplaceIndexRedirect(req *http.Request, _ []*http.Request) error {
	raw := req.URL.String()
	if err := validateMarketplaceIndexURL(raw); err == nil {
		return nil
	}
	return validateMarketplaceCategoriesURL(raw)
}

func validateMarketplaceArtifactURL(raw string) error {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" || !strings.EqualFold(parsed.Hostname(), "github.com") || !strings.HasPrefix(parsed.Path, "/ushaio/mo-gallery-plugin/releases/download/") {
		return errors.New("插件包下载地址无效")
	}
	return nil
}

func validateMarketplaceDownloadRedirect(req *http.Request, _ []*http.Request) error {
	if req.URL.Scheme != "https" {
		return errors.New("插件包重定向地址必须使用 HTTPS")
	}
	host := strings.ToLower(req.URL.Hostname())
	if host != "github.com" && host != "objects.githubusercontent.com" && host != "release-assets.githubusercontent.com" {
		return errors.New("插件包重定向到了不受信任的主机")
	}
	return nil
}

func validateMarketplaceArtifact(artifact MarketplaceArtifact) error {
	if err := validateMarketplaceArtifactURL(artifact.URL); err != nil {
		return err
	}
	digest := normalizeSHA256(artifact.SHA256)
	if len(digest) != sha256.Size*2 {
		return errors.New("缺少有效的 SHA-256")
	}
	if _, err := hex.DecodeString(digest); err != nil {
		return errors.New("SHA-256 格式无效")
	}
	if artifact.Size <= 0 || artifact.Size > maxPluginPackageBytes {
		return errors.New("插件包大小无效")
	}
	return nil
}

func normalizeSHA256(value string) string {
	return strings.TrimPrefix(strings.ToLower(strings.TrimSpace(value)), "sha256:")
}

// marketplaceVersion 是拆开的插件版本号：核心三段数字 + 可选的预发布标识。
//
// 索引 schema 允许 `v?MAJOR.MINOR.PATCH(-PRERELEASE)?`（`mo-gallery-plugin/schema/
// index.schema.json` 与 `scripts/validate-index.mjs` 的 VERSION_PATTERN 都是这个形状），
// 所以宿主的解析必须接受预发布后缀：仓库侧能过、宿主不认，整份索引就会以「包含无效条目」
// 之名被逐条拒绝，一个写坏的版本号能把整个市场拖垮。
type marketplaceVersion struct {
	core       [3]int
	prerelease []string
}

func parseMarketplaceVersion(value string) (marketplaceVersion, bool) {
	value = strings.TrimPrefix(strings.TrimSpace(value), "v")
	if len(value) == 0 || len(value) > 64 {
		return marketplaceVersion{}, false
	}
	core, prerelease, hasPrerelease := strings.Cut(value, "-")
	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return marketplaceVersion{}, false
	}
	var result marketplaceVersion
	for i, part := range parts {
		parsed, ok := parseMarketplaceVersionNumber(part)
		if !ok {
			return marketplaceVersion{}, false
		}
		result.core[i] = parsed
	}
	if !hasPrerelease {
		return result, true
	}
	// 预发布标识是点分隔的字母数字段，与仓库侧 [0-9A-Za-z.-]+ 等价。
	for _, identifier := range strings.Split(prerelease, ".") {
		if identifier == "" {
			return marketplaceVersion{}, false
		}
		for _, char := range identifier {
			if !isMarketplaceVersionChar(char) {
				return marketplaceVersion{}, false
			}
		}
		result.prerelease = append(result.prerelease, identifier)
	}
	return result, true
}

func parseMarketplaceVersionNumber(value string) (int, bool) {
	if value == "" {
		return 0, false
	}
	for _, char := range value {
		if char < '0' || char > '9' {
			return 0, false
		}
	}
	parsed, err := strconv.Atoi(value)
	if err != nil || parsed < 0 {
		return 0, false
	}
	return parsed, true
}

func isMarketplaceVersionChar(char rune) bool {
	return char >= '0' && char <= '9' ||
		char >= 'a' && char <= 'z' ||
		char >= 'A' && char <= 'Z' ||
		char == '-' || char == '.'
}

// parseDesktopVersion 解析桌面端版本号：两到四段数字（历史上有 0.8.5，也有 0.8.3.2）。
// 与插件版本号不同，这里不收 v 前缀与预发布后缀：索引里的 minDesktopVersion 是硬门槛，
// 写法由插件仓库的 schema 与校验器统一约束。
func parseDesktopVersion(value string) ([]int, bool) {
	parts := strings.Split(strings.TrimSpace(value), ".")
	if len(parts) < 2 || len(parts) > 4 {
		return nil, false
	}
	result := make([]int, 0, len(parts))
	for _, part := range parts {
		parsed, err := strconv.Atoi(part)
		if err != nil || parsed < 0 {
			return nil, false
		}
		result = append(result, parsed)
	}
	return result, true
}

func validDesktopVersion(value string) bool {
	_, ok := parseDesktopVersion(value)
	return ok
}

// compareDesktopVersions 逐段比较，缺位按 0 处理（0.8.6 与 0.8.6.0 等价）。
// 任一侧解析不了就返回 ok=false：调用方据此「不判定」，而不是判定为不满足。
func compareDesktopVersions(left, right string) (int, bool) {
	a, aOK := parseDesktopVersion(left)
	b, bOK := parseDesktopVersion(right)
	if !aOK || !bOK {
		return 0, false
	}
	for i := 0; i < len(a) || i < len(b); i++ {
		av, bv := 0, 0
		if i < len(a) {
			av = a[i]
		}
		if i < len(b) {
			bv = b[i]
		}
		if av == bv {
			continue
		}
		if av < bv {
			return -1, true
		}
		return 1, true
	}
	return 0, true
}
func validMarketplaceVersion(value string) bool {
	_, ok := parseMarketplaceVersion(value)
	return ok
}

// compareMarketplaceVersions 按 semver 的先后规则比较：先比三段核心数字，相等时带预发布
// 标识的算更旧（1.0.0-beta.1 < 1.0.0），两侧都带预发布时逐段比较，数字段比字母段小。
// 任一侧解析不了就返回 0（调用方据此「不判定」，而不是判定成有更新）。
func compareMarketplaceVersions(left, right string) int {
	a, aOK := parseMarketplaceVersion(left)
	b, bOK := parseMarketplaceVersion(right)
	if !aOK || !bOK {
		return 0
	}
	for i := range a.core {
		if a.core[i] < b.core[i] {
			return -1
		}
		if a.core[i] > b.core[i] {
			return 1
		}
	}
	if len(a.prerelease) == 0 && len(b.prerelease) == 0 {
		return 0
	}
	// 正式版永远大于同核心版本的预发布版。
	if len(a.prerelease) == 0 {
		return 1
	}
	if len(b.prerelease) == 0 {
		return -1
	}
	for i := 0; i < len(a.prerelease) && i < len(b.prerelease); i++ {
		if compared := compareMarketplacePrerelease(a.prerelease[i], b.prerelease[i]); compared != 0 {
			return compared
		}
	}
	switch {
	case len(a.prerelease) < len(b.prerelease):
		return -1
	case len(a.prerelease) > len(b.prerelease):
		return 1
	}
	return 0
}

func compareMarketplacePrerelease(left, right string) int {
	leftNumber, leftNumeric := parseMarketplaceVersionNumber(left)
	rightNumber, rightNumeric := parseMarketplaceVersionNumber(right)
	switch {
	case leftNumeric && rightNumeric:
		if leftNumber < rightNumber {
			return -1
		}
		if leftNumber > rightNumber {
			return 1
		}
		return 0
	case leftNumeric:
		// 数字标识段的优先级低于字母标识段。
		return -1
	case rightNumeric:
		return 1
	}
	if left < right {
		return -1
	}
	if left > right {
		return 1
	}
	return 0
}

// cloneMarketplaceText 复制一份语言映射，避免克隆体和内存缓存共享同一个 map（界面改到克隆体
// 会串回缓存）。nil 保持 nil，渲染层本来就把缺这项当「没有」处理。
func cloneMarketplaceText(value MarketplaceText) MarketplaceText {
	if value == nil {
		return nil
	}
	cloned := make(MarketplaceText, len(value))
	for locale, text := range value {
		cloned[locale] = text
	}
	return cloned
}

func cloneMarketplaceCatalog(value *MarketplaceCatalog) *MarketplaceCatalog {
	if value == nil {
		return nil
	}
	cloned := *value
	cloned.Plugins = append([]MarketplacePlugin(nil), value.Plugins...)
	cloned.Categories = make([]MarketplaceCategory, len(value.Categories))
	for i, category := range value.Categories {
		clonedCategory := MarketplaceCategory{
			ID:      category.ID,
			Domains: append([]string(nil), category.Domains...),
		}
		if category.Name != nil {
			clonedCategory.Name = make(map[string]string, len(category.Name))
			for locale, label := range category.Name {
				clonedCategory.Name[locale] = label
			}
		}
		cloned.Categories[i] = clonedCategory
	}
	for i := range cloned.Plugins {
		cloned.Plugins[i].Contributions = append([]plugin_core.Contribution(nil), value.Plugins[i].Contributions...)
		cloned.Plugins[i].Category = append(MarketplaceCategories(nil), value.Plugins[i].Category...)
		cloned.Plugins[i].Name = cloneMarketplaceText(value.Plugins[i].Name)
		cloned.Plugins[i].Description = cloneMarketplaceText(value.Plugins[i].Description)
		if value.Plugins[i].Platforms != nil {
			cloned.Plugins[i].Platforms = make(map[string]MarketplaceArtifact, len(value.Plugins[i].Platforms))
			for key, artifact := range value.Plugins[i].Platforms {
				cloned.Plugins[i].Platforms[key] = artifact
			}
		}
	}
	return &cloned
}
