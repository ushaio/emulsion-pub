package local_library

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// newSearchTestLibrary registers one more library on an existing manager without opening
// it — the state the cross-library search has to work from (registered, not current).
func newSearchTestLibrary(t *testing.T, manager *Manager, name string) (Manifest, string) {
	t.Helper()
	root := t.TempDir()
	if err := prepareLibraryStructure(root); err != nil {
		t.Fatalf("prepare %s: %v", name, err)
	}
	manifest, err := createManifest(root, name)
	if err != nil {
		t.Fatalf("manifest %s: %v", name, err)
	}
	// Initialise the schema now so the scoped store has nothing to migrate later.
	database, err := openStore(root)
	if err != nil {
		t.Fatalf("open store %s: %v", name, err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("close store %s: %v", name, err)
	}
	if err := manager.registry.Touch(recentFrom(manifest, root)); err != nil {
		t.Fatalf("register %s: %v", name, err)
	}
	clean, err := cleanRoot(root)
	if err != nil {
		t.Fatalf("clean root %s: %v", name, err)
	}
	t.Cleanup(func() { manager.releaseScopedStore(clean) })
	return manifest, clean
}

// seedSearchAsset indexes one image and then pins its discovered_at / captured_at, which
// the scan would otherwise set from the wall clock and the file itself.
func seedSearchAsset(t *testing.T, manager *Manager, root, name string, discovered, captured time.Time) AssetID {
	t.Helper()
	database, err := manager.scopedStore(root)
	if err != nil {
		t.Fatalf("scoped store: %v", err)
	}
	absolute := filepath.Join(root, name)
	writeJPEGFixture(t, absolute, 64, 48)
	info, err := os.Stat(absolute)
	if err != nil {
		t.Fatalf("stat %s: %v", name, err)
	}
	ctx := context.Background()
	capturedAt := captured
	id, _, err := database.upsertAsset(ctx, indexedFile{
		RelativePath: name, PathKey: name, FileName: filepath.Base(name),
		Extension: ".jpg", Format: "jpeg", MimeType: "image/jpeg", ByteSize: info.Size(), ModifiedAtNS: info.ModTime().UnixNano(),
		Width: 64, Height: 48, Orientation: 1, FrameCount: 1,
		PreviewStatus: "ready", MetadataStatus: "ready",
		CapturedAt: &capturedAt,
	}, "seed")
	if err != nil {
		t.Fatalf("seed %s: %v", name, err)
	}
	// Insert always stamps discovered_at with time.Now(); the test needs a controlled order.
	if _, err := database.db.ExecContext(ctx, `UPDATE assets SET discovered_at=? WHERE id=?`, discovered.UnixMilli(), string(id)); err != nil {
		t.Fatalf("pin discovered_at for %s: %v", name, err)
	}
	return id
}

func newSearchTestManager(t *testing.T) *Manager {
	t.Helper()
	manager := NewManager(t.TempDir(), func(LocalLibraryEvent) {})
	t.Cleanup(func() { _ = manager.Close() })
	return manager
}

// 两个库都登记着但都没打开：检索仍然要跨库合并，每条标明来自哪个库，缩略图 URL 带上
// 该库自己的 library 参数（否则关闭的库的图在界面上是 404）。
func TestSearchAssetsAcrossLibrariesMergesAndLabels(t *testing.T) {
	manager := newSearchTestManager(t)
	first, firstRoot := newSearchTestLibrary(t, manager, "旅行")
	second, secondRoot := newSearchTestLibrary(t, manager, "工作")

	firstOld := seedSearchAsset(t, manager, firstRoot, "a-old.jpg", time.UnixMilli(1_700_000_000_000), time.UnixMilli(1_600_000_000_000))
	firstNew := seedSearchAsset(t, manager, firstRoot, "a-new.jpg", time.UnixMilli(1_700_000_500_000), time.UnixMilli(1_600_000_500_000))
	secondMid := seedSearchAsset(t, manager, secondRoot, "b-mid.jpg", time.UnixMilli(1_700_000_200_000), time.UnixMilli(1_600_000_200_000))

	result, err := manager.SearchAssetsAcrossLibraries(LibraryAssetSearchRequest{
		Query: AssetQuery{Sort: "discovered", SortDirection: "desc"},
		Limit: 20,
	})
	if err != nil {
		t.Fatalf("search: %v", err)
	}

	if len(result.Libraries) != 2 {
		t.Fatalf("libraries = %d, want both registered libraries", len(result.Libraries))
	}
	for _, scope := range result.Libraries {
		if scope.Open {
			t.Fatalf("%s reported open, want every library closed", scope.Name)
		}
		if scope.Error != "" {
			t.Fatalf("%s: unexpected error %q", scope.Name, scope.Error)
		}
		if scope.Matched != 2 && scope.Matched != 1 {
			t.Fatalf("%s matched %d, want 1 or 2", scope.Name, scope.Matched)
		}
	}
	if result.Total != 3 {
		t.Fatalf("total = %d, want 3", result.Total)
	}
	if result.Truncated {
		t.Fatal("truncated = true, want false")
	}

	wantOrder := []AssetID{firstNew, secondMid, firstOld}
	if len(result.Items) != len(wantOrder) {
		t.Fatalf("items = %d, want %d", len(result.Items), len(wantOrder))
	}
	for index, want := range wantOrder {
		if result.Items[index].Asset.ID != want {
			t.Fatalf("item %d = %s, want %s (merged newest-first)", index, result.Items[index].Asset.ID, want)
		}
	}

	byID := map[AssetID]LibrarySearchHit{}
	for _, hit := range result.Items {
		byID[hit.Asset.ID] = hit
	}
	if got := byID[firstNew].LibraryName; got != "旅行" {
		t.Fatalf("first-new library = %q, want 旅行", got)
	}
	if got := byID[secondMid].LibraryName; got != "工作" {
		t.Fatalf("second-mid library = %q, want 工作", got)
	}
	if got := byID[secondMid].LibraryID; got != string(second.LibraryID) {
		t.Fatalf("second-mid library id = %q, want %q", got, second.LibraryID)
	}
	// 缩略图 / 预览地址必须指向素材自己那个库，否则关闭的库显示不出来。
	if url := byID[secondMid].Asset.ThumbnailURL; !strings.Contains(url, "?library="+string(second.LibraryID)) {
		t.Fatalf("thumbnail url = %q, want the second library's id", url)
	}
	if url := byID[firstOld].Asset.ThumbnailURL; !strings.Contains(url, "?library="+string(first.LibraryID)) {
		t.Fatalf("thumbnail url = %q, want the first library's id", url)
	}
}

// `library` 限定只查一个库：名称、id、根路径三种写法都认；对不上的名字要报 LIBRARY_NOT_FOUND，
// 而不是悄悄返回全部库的结果。
func TestSearchAssetsAcrossLibrariesFiltersByLibrary(t *testing.T) {
	manager := newSearchTestManager(t)
	first, firstRoot := newSearchTestLibrary(t, manager, "旅行")
	_, secondRoot := newSearchTestLibrary(t, manager, "工作")
	seedSearchAsset(t, manager, firstRoot, "a.jpg", time.UnixMilli(1_700_000_000_000), time.UnixMilli(1_600_000_000_000))
	seedSearchAsset(t, manager, secondRoot, "b.jpg", time.UnixMilli(1_700_000_100_000), time.UnixMilli(1_600_000_100_000))

	for _, filter := range []string{"旅行", string(first.LibraryID), firstRoot} {
		result, err := manager.SearchAssetsAcrossLibraries(LibraryAssetSearchRequest{
			Query:   AssetQuery{Sort: "discovered", SortDirection: "desc"},
			Library: filter,
		})
		if err != nil {
			t.Fatalf("filter %q: %v", filter, err)
		}
		if len(result.Libraries) != 1 || result.Libraries[0].LibraryID != string(first.LibraryID) {
			t.Fatalf("filter %q searched %+v, want only the 旅行 library", filter, result.Libraries)
		}
		if result.Total != 1 || len(result.Items) != 1 {
			t.Fatalf("filter %q returned %d items (total %d), want just one", filter, len(result.Items), result.Total)
		}
	}

	// 部分名字（「旅」）也要能命中，模型抄名字时经常少写一个字。
	partial, err := manager.SearchAssetsAcrossLibraries(LibraryAssetSearchRequest{
		Query:   AssetQuery{Sort: "discovered"},
		Library: "旅",
	})
	if err != nil {
		t.Fatalf("partial filter: %v", err)
	}
	if len(partial.Libraries) != 1 || partial.Libraries[0].Name != "旅行" {
		t.Fatalf("partial filter searched %+v, want the 旅行 library", partial.Libraries)
	}

	if _, err := manager.SearchAssetsAcrossLibraries(LibraryAssetSearchRequest{Library: "不存在的库"}); err == nil {
		t.Fatal("unknown library: want an error")
	} else {
		var appErr *AppError
		if !errors.As(err, &appErr) || appErr.Code != ErrLibraryNotFound {
			t.Fatalf("unknown library error = %v, want LIBRARY_NOT_FOUND", err)
		}
		if !strings.Contains(appErr.Details["available"].(string), "旅行") {
			t.Fatalf("unknown library details = %v, want the registered names", appErr.Details)
		}
	}
}

// 按拍摄时间排序时，没有 EXIF 拍摄时间的素材用文件修改时间补位（与 store.listAssets 的
// sortExpr 一致），否则跨库合并会出现两种口径混在一起。
func TestSearchAssetsAcrossLibrariesSortsByCaptured(t *testing.T) {
	manager := newSearchTestManager(t)
	first, firstRoot := newSearchTestLibrary(t, manager, "first")
	second, secondRoot := newSearchTestLibrary(t, manager, "second")
	newer := seedSearchAsset(t, manager, firstRoot, "newer.jpg", time.UnixMilli(1_700_000_000_000), time.UnixMilli(1_700_000_900_000))
	older := seedSearchAsset(t, manager, secondRoot, "older.jpg", time.UnixMilli(1_700_000_500_000), time.UnixMilli(1_600_000_000_000))

	result, err := manager.SearchAssetsAcrossLibraries(LibraryAssetSearchRequest{
		Query: AssetQuery{Sort: "captured", SortDirection: "desc"},
	})
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(result.Items) != 2 {
		t.Fatalf("items = %d, want 2", len(result.Items))
	}
	if result.Items[0].Asset.ID != newer || result.Items[1].Asset.ID != older {
		t.Fatalf("order = %s,%s, want captured-time order %s,%s",
			result.Items[0].Asset.ID, result.Items[1].Asset.ID, newer, older)
	}
	_ = first
	_ = second
}

// 列表：每个库的名字 / 根路径 / 素材数 / 是否当前打开，一个都不许漏，也不许因为某个库读不到
// 就把整张表弄坏。
func TestLibraryScopesReportEachLibrary(t *testing.T) {
	manager := newSearchTestManager(t)
	first, firstRoot := newSearchTestLibrary(t, manager, "旅行")
	_, secondRoot := newSearchTestLibrary(t, manager, "工作")
	seedSearchAsset(t, manager, firstRoot, "a.jpg", time.UnixMilli(1_700_000_000_000), time.UnixMilli(1_600_000_000_000))
	seedSearchAsset(t, manager, firstRoot, "b.jpg", time.UnixMilli(1_700_000_100_000), time.UnixMilli(1_600_000_100_000))
	seedSearchAsset(t, manager, secondRoot, "c.jpg", time.UnixMilli(1_700_000_200_000), time.UnixMilli(1_600_000_200_000))

	scopes, err := manager.LibraryScopes()
	if err != nil {
		t.Fatalf("scopes: %v", err)
	}
	if len(scopes) != 2 {
		t.Fatalf("scopes = %d, want 2", len(scopes))
	}
	counts := map[string]int64{}
	for _, scope := range scopes {
		if scope.Error != "" {
			t.Fatalf("%s: unexpected error %q", scope.Name, scope.Error)
		}
		if scope.Open {
			t.Fatalf("%s reported open, want closed", scope.Name)
		}
		if scope.Root == "" {
			t.Fatalf("%s has no root", scope.Name)
		}
		counts[scope.Name] = scope.AssetCount
	}
	if counts["旅行"] != 2 || counts["工作"] != 1 {
		t.Fatalf("asset counts = %v, want 旅行=2 工作=1", counts)
	}
	if scopes[0].LibraryID != string(first.LibraryID) && scopes[1].LibraryID != string(first.LibraryID) {
		t.Fatalf("first library missing from %+v", scopes)
	}
}

// 没有登记过任何资源库时不是错误：空列表就是答案，工具据此让模型请用户先建库。
func TestSearchAssetsAcrossLibrariesWithoutRegisteredLibrary(t *testing.T) {
	manager := newSearchTestManager(t)
	result, err := manager.SearchAssetsAcrossLibraries(LibraryAssetSearchRequest{})
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(result.Libraries) != 0 || len(result.Items) != 0 || result.Total != 0 {
		t.Fatalf("result = %+v, want empty", result)
	}
	scopes, err := manager.LibraryScopes()
	if err != nil {
		t.Fatalf("scopes: %v", err)
	}
	if len(scopes) != 0 {
		t.Fatalf("scopes = %+v, want none", scopes)
	}
}

func TestNormalizeLibrarySearchLimit(t *testing.T) {
	cases := map[int]int{
		0:                           defaultLibrarySearchLimit,
		-5:                          defaultLibrarySearchLimit,
		12:                          12,
		maxLibrarySearchLimit:       maxLibrarySearchLimit,
		maxLibrarySearchLimit + 100: maxLibrarySearchLimit,
	}
	for input, want := range cases {
		if got := normalizeLibrarySearchLimit(input, defaultLibrarySearchLimit, maxLibrarySearchLimit); got != want {
			t.Fatalf("limit(%d) = %d, want %d", input, got, want)
		}
	}
}

// 同名同时间时按 id 倒序，保证两次查询的合并顺序一致（否则卡片分组会跳）。
func TestSortLibrarySearchHitsIsStableForTies(t *testing.T) {
	at := time.UnixMilli(1_700_000_000_000)
	hits := []LibrarySearchHit{
		{LibraryID: "a", Asset: AssetDTO{ID: "a-1", DiscoveredAt: at}},
		{LibraryID: "b", Asset: AssetDTO{ID: "b-1", DiscoveredAt: at}},
	}
	sortLibrarySearchHits(hits, "discovered", "desc")
	if hits[0].Asset.ID != "b-1" || hits[1].Asset.ID != "a-1" {
		t.Fatalf("tie order = %s,%s, want id desc", hits[0].Asset.ID, hits[1].Asset.ID)
	}
	sortLibrarySearchHits(hits, "discovered", "asc")
	if hits[0].Asset.ID != "a-1" || hits[1].Asset.ID != "b-1" {
		t.Fatalf("asc tie order = %s,%s, want id asc", hits[0].Asset.ID, hits[1].Asset.ID)
	}
}

// 常见情形：一个库正开着，另一个库只是登记着。开着的那个必须走会话（Open=true、扫描状态
// 可用），另一个走 scoped store，两者合并后仍然是一条时间顺序。
func TestSearchAssetsAcrossLibrariesIncludesOpenSession(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, func(LocalLibraryEvent) {})
	if err := manager.registry.Touch(recentFrom(session.manifest, session.root)); err != nil {
		t.Fatalf("register open library: %v", err)
	}
	_, closedRoot := newSearchTestLibrary(t, manager, "历史库")

	openAsset, _ := seedLibraryImage(t, session, "open.jpg", 64, 48)
	closedAsset := seedSearchAsset(t, manager, closedRoot, "closed.jpg", time.UnixMilli(1_600_000_000_000), time.UnixMilli(1_500_000_000_000))

	result, err := manager.SearchAssetsAcrossLibraries(LibraryAssetSearchRequest{
		Query: AssetQuery{Sort: "discovered", SortDirection: "desc"},
	})
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(result.Libraries) != 2 {
		t.Fatalf("libraries = %+v, want the open one and the registered one", result.Libraries)
	}
	var openScope, closedScope *LibrarySearchScope
	for index := range result.Libraries {
		scope := &result.Libraries[index]
		if scope.LibraryID == string(session.manifest.LibraryID) {
			openScope = scope
		} else {
			closedScope = scope
		}
	}
	if openScope == nil || !openScope.Open {
		t.Fatalf("open library scope = %+v, want Open=true", openScope)
	}
	if closedScope == nil || closedScope.Open {
		t.Fatalf("registered library scope = %+v, want Open=false", closedScope)
	}
	if len(result.Items) != 2 {
		t.Fatalf("items = %d, want 2", len(result.Items))
	}
	// seedLibraryImage 用的是 time.Now()，比固定时间戳新，因此排在前面。
	if result.Items[0].Asset.ID != openAsset || result.Items[1].Asset.ID != closedAsset {
		t.Fatalf("order = %s,%s, want newest first (%s,%s)",
			result.Items[0].Asset.ID, result.Items[1].Asset.ID, openAsset, closedAsset)
	}
	if !result.Items[0].LibraryOpen || result.Items[1].LibraryOpen {
		t.Fatalf("hit open flags = %v,%v", result.Items[0].LibraryOpen, result.Items[1].LibraryOpen)
	}
}

// 2026-10 实测的回归：两个库的 added 时间**交错**（A 新、B 中、A 旧），输出必须是全局
// 新→旧，而不是「先按库分段、段内升序」。同时钉住 limit 与 truncated 的一致：
// 每库取前 limit 条 → 全局归并 → 截断；命中总数大于返回条数才算 truncated。
func TestSearchAssetsAcrossLibrariesSortsAddedNewestFirstAcrossLibraries(t *testing.T) {
	manager := newSearchTestManager(t)
	_, firstRoot := newSearchTestLibrary(t, manager, "甲库")
	_, secondRoot := newSearchTestLibrary(t, manager, "乙库")

	// 甲库：10-02、10-09；乙库：10-05、10-17（与甲库交错）。
	firstOld := seedSearchAsset(t, manager, firstRoot, "a-old.jpg", time.UnixMilli(1_791_000_000_000), time.UnixMilli(1_790_000_000_000))
	firstMid := seedSearchAsset(t, manager, firstRoot, "a-mid.jpg", time.UnixMilli(1_791_300_000_000), time.UnixMilli(1_790_300_000_000))
	secondOld := seedSearchAsset(t, manager, secondRoot, "b-old.jpg", time.UnixMilli(1_791_100_000_000), time.UnixMilli(1_790_100_000_000))
	secondNew := seedSearchAsset(t, manager, secondRoot, "b-new.jpg", time.UnixMilli(1_792_000_000_000), time.UnixMilli(1_791_000_000_000))

	result, err := manager.SearchAssetsAcrossLibraries(LibraryAssetSearchRequest{
		Query: AssetQuery{Sort: "discovered", SortDirection: "desc"},
		Limit: 10,
	})
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	want := []AssetID{secondNew, firstMid, secondOld, firstOld}
	if len(result.Items) != len(want) {
		t.Fatalf("items = %d, want %d", len(result.Items), len(want))
	}
	for index, id := range want {
		if result.Items[index].Asset.ID != id {
			got := make([]AssetID, 0, len(result.Items))
			for _, hit := range result.Items {
				got = append(got, hit.Asset.ID)
			}
			t.Fatalf("merged order = %v, want %v (newest first across libraries)", got, want)
		}
	}
	if result.Truncated {
		t.Fatal("truncated = true, want false when everything fits")
	}

	// 只取 2 条：命中 4 条 → 返回最新 2 条，并且必须标 truncated（2026-10 实测里
	// matched 389 / returned 50 却报 false）。
	limited, err := manager.SearchAssetsAcrossLibraries(LibraryAssetSearchRequest{
		Query: AssetQuery{Sort: "discovered", SortDirection: "desc"},
		Limit: 2,
	})
	if err != nil {
		t.Fatalf("limited search: %v", err)
	}
	if limited.Total != 4 || len(limited.Items) != 2 {
		t.Fatalf("total/returned = %d/%d, want 4/2", limited.Total, len(limited.Items))
	}
	if !limited.Truncated {
		t.Fatal("truncated = false, want true when matched > returned")
	}
	if limited.Items[0].Asset.ID != secondNew || limited.Items[1].Asset.ID != firstMid {
		t.Fatalf("limited order = %s,%s, want the two newest",
			limited.Items[0].Asset.ID, limited.Items[1].Asset.ID)
	}
}

// 按 id 跨库查：photos_context 在没有打开资源库时也要能拿到拍摄事实。
func TestFindAssetsByIDsSearchesClosedLibraries(t *testing.T) {
	manager := newSearchTestManager(t)
	first, firstRoot := newSearchTestLibrary(t, manager, "甲库")
	_, secondRoot := newSearchTestLibrary(t, manager, "乙库")
	wanted := seedSearchAsset(t, manager, firstRoot, "wanted.jpg", time.UnixMilli(1_791_000_000_000), time.UnixMilli(1_790_000_000_000))
	seedSearchAsset(t, manager, secondRoot, "other.jpg", time.UnixMilli(1_791_100_000_000), time.UnixMilli(1_790_100_000_000))

	result, err := manager.FindAssetsByIDs([]string{string(wanted), string(wanted), "  ", "missing-id"})
	if err != nil {
		t.Fatalf("find by ids: %v", err)
	}
	if len(result.Items) != 1 {
		t.Fatalf("items = %d, want only the requested asset", len(result.Items))
	}
	if result.Items[0].Asset.ID != wanted {
		t.Fatalf("asset = %s, want %s", result.Items[0].Asset.ID, wanted)
	}
	if result.Items[0].LibraryID != string(first.LibraryID) {
		t.Fatalf("library = %s, want %s", result.Items[0].LibraryID, first.LibraryID)
	}
	if _, err := manager.FindAssetsByIDs(nil); err != nil {
		t.Fatalf("empty ids: %v", err)
	}
}
