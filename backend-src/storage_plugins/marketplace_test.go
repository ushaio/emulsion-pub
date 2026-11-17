package storage_plugins

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// marketplaceIndexJSON wraps one plugin body into a parseable index payload.
func marketplaceIndexJSON(pluginBody string) []byte {
	return []byte(`{"schemaVersion":1,"updatedAt":"2026-10-06T01:36:01Z","plugins":[` + pluginBody + `]}`)
}

func parseSinglePlugin(t *testing.T, pluginBody string) MarketplacePlugin {
	t.Helper()
	catalog, err := parseMarketplaceIndex(marketplaceIndexJSON(pluginBody), BuiltInPluginRepositoryURL, time.Unix(0, 0).UTC())
	if err != nil {
		t.Fatalf("index rejected: %v", err)
	}
	if len(catalog.Plugins) != 1 {
		t.Fatalf("expected one plugin, got %d", len(catalog.Plugins))
	}
	return catalog.Plugins[0]
}

// A single slug is the shape every index wrote before multi-shelf placement existed,
// so it must keep working (cached indexes on disk still carry it).
func TestParseMarketplaceIndexAcceptsSingleCategory(t *testing.T) {
	plugin := parseSinglePlugin(t, `{"id":"example.plugin","name":"Example","version":"0.1.0","coreApiVersion":"1","category":"storage"}`)
	if len(plugin.Category) != 1 || plugin.Category[0] != "storage" {
		t.Fatalf("single category not parsed: %#v", plugin.Category)
	}
}

// A plugin may sit on several shelves; blanks, duplicates and casing are collapsed so
// the renderer never has to group by "Image" and "image" separately.
func TestParseMarketplaceIndexAcceptsCategoryArray(t *testing.T) {
	plugin := parseSinglePlugin(t, `{"id":"example.plugin","name":"Example","version":"0.1.0","coreApiVersion":"1","category":[" Image-Editing ","ai","ai","",null,"format"]}`)
	wanted := []string{"image-editing", "ai", "format"}
	if len(plugin.Category) != len(wanted) {
		t.Fatalf("expected %v, got %#v", wanted, plugin.Category)
	}
	for i, id := range wanted {
		if plugin.Category[i] != id {
			t.Fatalf("expected %v, got %#v", wanted, plugin.Category)
		}
	}
}

// No category at all is normal (third-party indexes, older caches): the renderer falls
// back to the contribution domain, so the field must stay absent instead of gaining a value.
func TestParseMarketplaceIndexLeavesCategoryAbsent(t *testing.T) {
	for _, body := range []string{
		`{"id":"example.plugin","name":"Example","version":"0.1.0","coreApiVersion":"1"}`,
		`{"id":"example.plugin","name":"Example","version":"0.1.0","coreApiVersion":"1","category":null}`,
		`{"id":"example.plugin","name":"Example","version":"0.1.0","coreApiVersion":"1","category":[]}`,
		`{"id":"example.plugin","name":"Example","version":"0.1.0","coreApiVersion":"1","category":["  "]}`,
	} {
		plugin := parseSinglePlugin(t, body)
		if len(plugin.Category) != 0 {
			t.Fatalf("expected no category for %s, got %#v", body, plugin.Category)
		}
		encoded, err := json.Marshal(plugin)
		if err != nil {
			t.Fatalf("marshal failed: %v", err)
		}
		if strings.Contains(string(encoded), `"category"`) {
			t.Fatalf("empty category must be omitted: %s", encoded)
		}
	}
}

// A malformed value is a broken index, not a plugin without a shelf.
func TestParseMarketplaceIndexRejectsMalformedCategory(t *testing.T) {
	_, err := parseMarketplaceIndex(marketplaceIndexJSON(`{"id":"example.plugin","name":"Example","version":"0.1.0","coreApiVersion":"1","category":42}`), BuiltInPluginRepositoryURL, time.Unix(0, 0).UTC())
	if err == nil {
		t.Fatal("numeric category must be rejected")
	}
}

// The cached catalog handed to callers is a deep copy: mutating a returned category
// must not reach the catalog kept in memory for the next 15 minutes.
func TestCloneMarketplaceCatalogCopiesCategory(t *testing.T) {
	original := &MarketplaceCatalog{Plugins: []MarketplacePlugin{{ID: "example.plugin", Category: MarketplaceCategories{"storage", "tooling"}}}}
	cloned := cloneMarketplaceCatalog(original)
	cloned.Plugins[0].Category[0] = "mutated"
	if original.Plugins[0].Category[0] != "storage" {
		t.Fatalf("clone aliases the original category: %#v", original.Plugins[0].Category)
	}
}

// The shelves of the taxonomy are a deep copy too — the label map and the domain list
// are both mutable values shared with the catalog kept in memory.
func TestCloneMarketplaceCatalogCopiesCategories(t *testing.T) {
	original := &MarketplaceCatalog{Categories: []MarketplaceCategory{{
		ID:      "storage",
		Name:    map[string]string{"zh": "存储与上传"},
		Domains: []string{"storage"},
	}}}
	cloned := cloneMarketplaceCatalog(original)
	cloned.Categories[0].Name["zh"] = "mutated"
	cloned.Categories[0].Domains[0] = "mutated"
	if original.Categories[0].Name["zh"] != "存储与上传" || original.Categories[0].Domains[0] != "storage" {
		t.Fatalf("clone aliases the original categories: %#v", original.Categories)
	}
	if empty := cloneMarketplaceCatalog(&MarketplaceCatalog{}); empty.Categories == nil {
		t.Fatal("cloned categories must be an empty array, not nil")
	}
}

// categories.json is the category API: its array order is the order of the renderer's
// left column, so parsing must never sort it. Ids get the same normalisation as the
// index (trim, lowercase, drop blanks) and a repeated shelf collapses onto the first.
func TestParseMarketplaceCategoriesKeepsFileOrder(t *testing.T) {
	payload := []byte(`{"schemaVersion":1,"updatedAt":"2026-10-06T01:56:00Z","categories":[` +
		`{"id":" Tooling ","name":{"zh":" 自动化与工具 ","en":"Automation"},"domains":["Library","library",""]},` +
		`{"id":"storage","name":{"zh":"存储与上传","en":"Storage & upload"},"domains":["storage"]},` +
		`{"id":"","name":{"zh":"空","en":"Empty"}},` +
		`{"id":"TOOLING","name":{"zh":"重复","en":"Duplicate"}},` +
		`{"id":"other","name":{"zh":"其他","en":"Other","":"ignored"}}` +
		`]}`)
	categories, err := parseMarketplaceCategories(payload)
	if err != nil {
		t.Fatalf("categories rejected: %v", err)
	}
	wanted := []string{"tooling", "storage", "other"}
	if len(categories) != len(wanted) {
		t.Fatalf("expected %v, got %#v", wanted, categories)
	}
	for i, id := range wanted {
		if categories[i].ID != id {
			t.Fatalf("expected %v, got %#v", wanted, categories)
		}
	}
	if got := categories[0].Name["zh"]; got != "自动化与工具" {
		t.Fatalf("label not trimmed: %q", got)
	}
	if got := categories[0].Domains; len(got) != 1 || got[0] != "library" {
		t.Fatalf("domains not normalised and deduplicated: %#v", got)
	}
	if _, exists := categories[2].Name[""]; exists {
		t.Fatalf("blank locale key must be dropped: %#v", categories[2].Name)
	}
}

// A repository that ships no taxonomy (or a mirror that omits it) must still produce an
// array: the renderer reads categories.length and must never see null.
func TestParseMarketplaceCategoriesReturnsEmptyArray(t *testing.T) {
	for _, payload := range []string{
		`{"schemaVersion":1,"categories":[]}`,
		`{"schemaVersion":1,"categories":null}`,
		`{"schemaVersion":1}`,
	} {
		categories, err := parseMarketplaceCategories([]byte(payload))
		if err != nil {
			t.Fatalf("%s rejected: %v", payload, err)
		}
		if len(categories) != 0 {
			t.Fatalf("expected no categories for %s, got %#v", payload, categories)
		}
		encoded, err := json.Marshal(categories)
		if err != nil {
			t.Fatalf("marshal failed: %v", err)
		}
		if string(encoded) != `[]` {
			t.Fatalf("expected [] for %s, got %s", payload, encoded)
		}
	}
}

// An unusable taxonomy is dropped instead of being reinterpreted: the renderer then
// groups by the slugs plugins carry themselves and by their contribution domains.
func TestParseMarketplaceCategoriesRejectsUnusablePayloads(t *testing.T) {
	for _, payload := range []string{
		`{"schemaVersion":2,"categories":[{"id":"storage","name":{"zh":"a","en":"b"}}]}`,
		`{"categories":[]}`,
		`not json`,
		`[]`,
	} {
		if _, err := parseMarketplaceCategories([]byte(payload)); err == nil {
			t.Fatalf("expected %s to be rejected", payload)
		}
	}
}

// The categories file is fetched from a host-owned URL whose file name is pinned:
// neither the renderer nor a redirect may point the fetch somewhere else.
func TestValidateMarketplaceRepoURLPinsFileNames(t *testing.T) {
	if err := validateMarketplaceIndexURL(BuiltInPluginRepositoryURL); err != nil {
		t.Fatalf("built-in index URL rejected: %v", err)
	}
	if err := validateMarketplaceCategoriesURL(BuiltInPluginCategoriesURL); err != nil {
		t.Fatalf("built-in categories URL rejected: %v", err)
	}
	for _, raw := range []string{
		"https://raw.githubusercontent.com/ushaio/mo-gallery-plugin/master/index.json",
		"https://raw.githubusercontent.com/ushaio/mo-gallery-plugin/master/categories.yaml",
		"https://raw.githubusercontent.com/ushaio/mo-gallery-plugin/master/nested/categories.json",
		"http://raw.githubusercontent.com/ushaio/mo-gallery-plugin/master/categories.json",
		"https://evil.example.com/ushaio/mo-gallery-plugin/master/categories.json",
	} {
		if err := validateMarketplaceCategoriesURL(raw); err == nil {
			t.Fatalf("expected %s to be rejected as a categories URL", raw)
		}
	}
}

// A plain string is the shape every index used before localized text existed, so it must
// keep working: the host broadcasts it to both languages, which means the renderer always
// reads a locale map and never has to guess the shape.
func TestParseMarketplaceIndexBroadcastsPlainText(t *testing.T) {
	plugin := parseSinglePlugin(t, `{"id":"example.plugin","name":"GitHub 仓库","description":"Upload photos.","version":"0.1.0","coreApiVersion":"1"}`)
	if plugin.Name["zh"] != "GitHub 仓库" || plugin.Name["en"] != "GitHub 仓库" {
		t.Fatalf("plain name not broadcast: %#v", plugin.Name)
	}
	if plugin.Description["zh"] != "Upload photos." || plugin.Description["en"] != "Upload photos." {
		t.Fatalf("plain description not broadcast: %#v", plugin.Description)
	}
}

// Localized text keeps both languages side by side; blank values and blank locale keys are
// dropped, and locale keys are normalised so "EN" and "en" cannot both reach the renderer.
func TestParseMarketplaceIndexAcceptsLocalizedText(t *testing.T) {
	plugin := parseSinglePlugin(t, `{"id":"example.plugin","name":{" zh ":"GitHub 仓库","EN":"GitHub repository","":"ignored","ja":"   "},"description":{"zh":"上传照片。","en":"Upload photos."},"version":"0.1.0","coreApiVersion":"1"}`)
	if plugin.Name["zh"] != "GitHub 仓库" || plugin.Name["en"] != "GitHub repository" {
		t.Fatalf("localized name not parsed: %#v", plugin.Name)
	}
	if len(plugin.Name) != 2 {
		t.Fatalf("blank locale keys and values must be dropped: %#v", plugin.Name)
	}
	if plugin.Description["zh"] != "上传照片。" || plugin.Description["en"] != "Upload photos." {
		t.Fatalf("localized description not parsed: %#v", plugin.Description)
	}
}

// Name is what the market list shows, so an entry without usable text must not reach the
// renderer as a blank row. It is skipped instead of failing the whole index: one bad entry
// in a repository the user cannot edit must not take the entire market offline.
func TestParseMarketplaceIndexSkipsEntriesWithoutText(t *testing.T) {
	for _, body := range []string{
		`{"id":"example.plugin","version":"0.1.0","coreApiVersion":"1"}`,
		`{"id":"example.plugin","name":null,"version":"0.1.0","coreApiVersion":"1"}`,
		`{"id":"example.plugin","name":"","version":"0.1.0","coreApiVersion":"1"}`,
		`{"id":"example.plugin","name":{"zh":"  "},"version":"0.1.0","coreApiVersion":"1"}`,
		`{"id":"example.plugin","name":{},"version":"0.1.0","coreApiVersion":"1"}`,
	} {
		catalog, err := parseMarketplaceIndex(marketplaceIndexJSON(body), BuiltInPluginRepositoryURL, time.Unix(0, 0).UTC())
		if err != nil {
			t.Fatalf("a nameless entry must not fail the index: %v", err)
		}
		if len(catalog.Plugins) != 0 {
			t.Fatalf("expected %s to be skipped, got %#v", body, catalog.Plugins)
		}
		if !strings.Contains(catalog.Warning, "被跳过") {
			t.Fatalf("expected a skip warning for %s, got %q", body, catalog.Warning)
		}
	}
}

// A healthy entry next to a broken one still has to reach the user: this is the exact
// scenario that took the public market down when a prerelease version number was added.
func TestParseMarketplaceIndexKeepsHealthyEntriesAlongsideBrokenOnes(t *testing.T) {
	body := `{"id":"good.plugin","name":"Good","version":"0.1.0","coreApiVersion":"1"},` +
		`{"id":"","name":"No id","version":"0.1.0","coreApiVersion":"1"},` +
		`{"id":"bad.version","name":"Bad version","version":"not-a-version","coreApiVersion":"1"},` +
		`{"id":"good.plugin","name":"Duplicate","version":"0.1.0","coreApiVersion":"1"}`
	catalog, err := parseMarketplaceIndex(marketplaceIndexJSON(body), BuiltInPluginRepositoryURL, time.Unix(0, 0).UTC())
	if err != nil {
		t.Fatalf("one broken entry must not fail the index: %v", err)
	}
	if len(catalog.Plugins) != 1 || catalog.Plugins[0].ID != "good.plugin" {
		t.Fatalf("expected only the healthy entry, got %#v", catalog.Plugins)
	}
	if !strings.Contains(catalog.Warning, "3 条条目被跳过") {
		t.Fatalf("expected three skips to be reported, got %q", catalog.Warning)
	}
}

// A malformed value is a broken index, not a plugin whose name happens to be missing.
func TestParseMarketplaceIndexRejectsMalformedText(t *testing.T) {
	for _, body := range []string{
		`{"id":"example.plugin","name":42,"version":"0.1.0","coreApiVersion":"1"}`,
		`{"id":"example.plugin","name":["a","b"],"version":"0.1.0","coreApiVersion":"1"}`,
		`{"id":"example.plugin","name":"Example","description":7,"version":"0.1.0","coreApiVersion":"1"}`,
	} {
		if _, err := parseMarketplaceIndex(marketplaceIndexJSON(body), BuiltInPluginRepositoryURL, time.Unix(0, 0).UTC()); err == nil {
			t.Fatalf("expected %s to be rejected", body)
		}
	}
}

// List order must not depend on the interface language: sorting falls back to English, then
// Chinese, so an entry whose Chinese name sorts last may still be listed first when it
// carries an English one.
func TestParseMarketplaceIndexSortsByCanonicalText(t *testing.T) {
	catalog, err := parseMarketplaceIndex(marketplaceIndexJSON(
		`{"id":"example.zulu","name":{"zh":"Zulu 中文名","en":"Alpha"},"version":"0.1.0","coreApiVersion":"1"},`+
			`{"id":"example.beta","name":{"zh":"Beta 中文名"},"version":"0.1.0","coreApiVersion":"1"}`,
	), BuiltInPluginRepositoryURL, time.Unix(0, 0).UTC())
	if err != nil {
		t.Fatalf("index rejected: %v", err)
	}
	if len(catalog.Plugins) != 2 || catalog.Plugins[0].ID != "example.zulu" {
		t.Fatalf("expected the English name to decide the order, got %#v", catalog.Plugins)
	}
}

// minDesktopVersion 是硬门槛：写错就等于给用户一条永远装不上的条目，所以这条要挡掉。
// 但挡的是这一条，不是整份索引——同一次拉取里别的插件照常上架。
func TestParseMarketplaceIndexSkipsInvalidMinDesktopVersion(t *testing.T) {
	body := `{"id":"example.plugin","name":"Example","version":"0.1.0","coreApiVersion":"1","minDesktopVersion":"v0.8.6"},` +
		`{"id":"healthy.plugin","name":"Healthy","version":"0.1.0","coreApiVersion":"1"}`
	catalog, err := parseMarketplaceIndex(marketplaceIndexJSON(body), BuiltInPluginRepositoryURL, time.Unix(0, 0).UTC())
	if err != nil {
		t.Fatalf("a bad minDesktopVersion must not fail the index: %v", err)
	}
	if len(catalog.Plugins) != 1 || catalog.Plugins[0].ID != "healthy.plugin" {
		t.Fatalf("expected the healthy entry to survive, got %#v", catalog.Plugins)
	}
	if !strings.Contains(catalog.Warning, "example.plugin") {
		t.Fatalf("expected the skipped entry to be named in the warning, got %q", catalog.Warning)
	}
}

func TestParseMarketplaceIndexAcceptsMinDesktopVersion(t *testing.T) {
	plugin := parseSinglePlugin(t, `{"id":"example.plugin","name":"Example","version":"0.1.0","coreApiVersion":"1","minDesktopVersion":" 0.8.6 "}`)
	if plugin.MinDesktopVersion != "0.8.6" {
		t.Fatalf("minDesktopVersion not normalized: %q", plugin.MinDesktopVersion)
	}
}

// 仓库侧 schema 允许 `v?X.Y.Z(-PRERELEASE)?`，宿主必须收同样的形状：预发布版本号是
// 合法索引，不能因为宿主解析不了就让整份索引以「包含无效条目」之名被拒。
func TestValidMarketplaceVersion(t *testing.T) {
	cases := []struct {
		version string
		want    bool
	}{
		{"0.1.0", true},
		{"v0.1.0", true},
		{" 0.1.0 ", true},
		{"0.1.0-beta.1", true},
		{"0.1.0-alpha", true},
		{"0.1.0-rc.1", true},
		{"1.2.3-beta.4", true},
		{"0.1", false},
		{"0.1.0.0", false},
		{"0.1.0-", false},
		{"0.1.0-beta..1", false},
		{"0.1.0-beta_1", false},
		{"", false},
		{"not-a-version", false},
		{"0.1.x", false},
	}
	for _, testCase := range cases {
		if got := validMarketplaceVersion(testCase.version); got != testCase.want {
			t.Fatalf("validMarketplaceVersion(%q) = %v, want %v", testCase.version, got, testCase.want)
		}
	}
}

func TestParseMarketplaceIndexAcceptsPrereleaseVersion(t *testing.T) {
	plugin := parseSinglePlugin(t, `{"id":"example.plugin","name":"Example","version":"0.1.0-beta.1","coreApiVersion":"1"}`)
	if plugin.Version != "0.1.0-beta.1" {
		t.Fatalf("prerelease version not preserved: %q", plugin.Version)
	}
}

func TestCompareMarketplaceVersions(t *testing.T) {
	cases := []struct {
		left, right string
		want        int
	}{
		{"0.1.0", "0.1.0", 0},
		{"0.1.0", "0.1.1", -1},
		{"0.2.0", "0.1.9", 1},
		// 预发布版比同核心版本的正式版旧。
		{"0.1.0-beta.1", "0.1.0", -1},
		{"0.1.0", "0.1.0-beta.1", 1},
		// 预发布之间按 semver：数字段递增，字母段按字典序。
		{"0.1.0-beta.1", "0.1.0-beta.2", -1},
		{"0.1.0-alpha", "0.1.0-beta", -1},
		{"0.1.0-beta", "0.1.0-beta.1", -1},
		// 核心版本优先于预发布标识。
		{"0.2.0-alpha", "0.1.0", 1},
	}
	for _, testCase := range cases {
		if got := compareMarketplaceVersions(testCase.left, testCase.right); got != testCase.want {
			t.Fatalf("compareMarketplaceVersions(%q, %q) = %d, want %d",
				testCase.left, testCase.right, got, testCase.want)
		}
	}
}

func TestCompareDesktopVersions(t *testing.T) {
	cases := []struct {
		left, right string
		want        int
		ok          bool
	}{
		{"0.8.5", "0.8.6", -1, true},
		{"0.8.6", "0.8.6", 0, true},
		{"0.8.6", "0.8.6.0", 0, true},
		{"0.8.3.2", "0.8.3", 1, true},
		{"0.9", "0.8.99", 1, true},
		{"0.8.5", "0.8", 1, true},
		{"0.8.5", "0.8.x", 0, false},
		{"0.8.5", "", 0, false},
		{"0.8.5.1.2", "0.8.5", 0, false},
	}
	for _, testCase := range cases {
		got, ok := compareDesktopVersions(testCase.left, testCase.right)
		if got != testCase.want || ok != testCase.ok {
			t.Fatalf("compareDesktopVersions(%q, %q) = (%d, %v), want (%d, %v)",
				testCase.left, testCase.right, got, ok, testCase.want, testCase.ok)
		}
	}
}

// 版本闸门只改「可用性 + 原因」，条目本身照常留在列表里；已经因为别的理由不可用的条目保留
// 它自己的原因，不被版本号覆盖。
func TestApplyDesktopRequirementGatesAvailability(t *testing.T) {
	newCatalog := func() MarketplaceCatalog {
		return MarketplaceCatalog{Plugins: []MarketplacePlugin{
			{ID: "faces", Available: true, MinDesktopVersion: "0.8.6"},
			{ID: "s3-compatible", Available: true, MinDesktopVersion: "0.8.6"},
			{ID: "no-minimum", Available: true},
			{ID: "other-platform", Available: false, CompatibilityStatus: "当前平台暂无安装包", MinDesktopVersion: "0.8.6"},
		}}
	}
	marketplace := &Marketplace{manager: &Manager{}, desktopVersion: "0.8.5"}
	catalog := newCatalog()
	marketplace.applyDesktopRequirement(&catalog)
	if len(catalog.Plugins) != 4 {
		t.Fatalf("the gate must never drop entries, got %d", len(catalog.Plugins))
	}
	if catalog.Plugins[0].Available || !strings.Contains(catalog.Plugins[0].CompatibilityStatus, "0.8.6") {
		t.Fatalf("an entry above the running version must be unavailable with a version reason: %#v", catalog.Plugins[0])
	}
	if catalog.Plugins[1].Available {
		t.Fatalf("every entry whose minimum is above the running version is gated: %#v", catalog.Plugins[1])
	}
	if !catalog.Plugins[2].Available {
		t.Fatalf("an entry without a minimum stays available: %#v", catalog.Plugins[2])
	}
	if catalog.Plugins[3].CompatibilityStatus != "当前平台暂无安装包" {
		t.Fatalf("the version gate must not overwrite another reason: %#v", catalog.Plugins[3])
	}

	// 版本够了就不拦。
	for _, version := range []string{"0.8.6", "0.8.7.1"} {
		marketplace.desktopVersion = version
		fresh := newCatalog()
		marketplace.applyDesktopRequirement(&fresh)
		if !fresh.Plugins[0].Available || !fresh.Plugins[1].Available {
			t.Fatalf("running %s satisfies the minimum: %#v", version, fresh.Plugins)
		}
	}

	// 版本未知时不判定：宁可放行，让域能力校验兜底。
	marketplace.desktopVersion = ""
	fresh := newCatalog()
	marketplace.applyDesktopRequirement(&fresh)
	if !fresh.Plugins[0].Available {
		t.Fatal("an unknown desktop version must not gate anything")
	}

	// 开发者模式豁免：本地开发时版本号常常还停在上一版，而插件已经声明了下一版。
	developer := &Marketplace{manager: &Manager{developerMode: true}, desktopVersion: "0.8.5"}
	fresh = newCatalog()
	developer.applyDesktopRequirement(&fresh)
	if !fresh.Plugins[0].Available {
		t.Fatal("developer mode must bypass the version gate")
	}
}

// Both maps handed to callers are deep copies, so a mutation on a returned catalog cannot
// reach the catalog kept in memory for the next 15 minutes.
func TestCloneMarketplaceCatalogCopiesPluginText(t *testing.T) {
	original := &MarketplaceCatalog{Plugins: []MarketplacePlugin{{
		ID:          "example.plugin",
		Name:        MarketplaceText{"zh": "GitHub 仓库", "en": "GitHub repository"},
		Description: MarketplaceText{"zh": "上传照片。"},
	}}}
	cloned := cloneMarketplaceCatalog(original)
	cloned.Plugins[0].Name["zh"] = "mutated"
	cloned.Plugins[0].Description["zh"] = "mutated"
	if original.Plugins[0].Name["zh"] != "GitHub 仓库" || original.Plugins[0].Description["zh"] != "上传照片。" {
		t.Fatalf("clone aliases the original text: %#v", original.Plugins[0])
	}
	if plain := cloneMarketplaceCatalog(&MarketplaceCatalog{Plugins: []MarketplacePlugin{{ID: "example.plugin"}}}); plain.Plugins[0].Name != nil {
		t.Fatalf("absent text must stay absent: %#v", plain.Plugins[0].Name)
	}
}
