package local_library

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

func openQueryTestStore(t *testing.T) (*store, context.Context) {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(internalPath(root), 0o700); err != nil {
		t.Fatalf("create internal dir: %v", err)
	}
	store, err := openStoreWithMigration(root, nil, false)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { store.Close() })
	return store, context.Background()
}

// seedQueryAsset 返回库真正落下的资产 id —— 行 id 由 store 生成（传入的 ID 不生效），
// 后面的标签关联与断言都得用这个。
func seedQueryAsset(t *testing.T, ctx context.Context, store *store, pathKey string, modifiedAtNS int64, capturedAt *time.Time) string {
	t.Helper()
	file := indexedFile{
		ID: AssetID(pathKey), RelativePath: pathKey + ".jpg", PathKey: pathKey + ".jpg", FileName: pathKey + ".jpg",
		Extension: ".jpg", Format: "jpeg", MimeType: "image/jpeg", ByteSize: 10, ModifiedAtNS: modifiedAtNS, Width: 100, Height: 100,
		Orientation: 1, FrameCount: 1, CapturedAt: capturedAt,
		PreviewStatus: "ready", MetadataStatus: "ready",
	}
	id, _, err := store.upsertAsset(ctx, file, "token-0")
	if err != nil {
		t.Fatalf("seed %s: %v", pathKey, err)
	}
	return string(id)
}

func seedQueryTag(t *testing.T, ctx context.Context, store *store, assetIDs []string, name string) {
	t.Helper()
	// name_key 是大写不敏感的键（normalizeOrganizationName 就是 trim + ToLower），
	// 查询侧按它匹配，所以这里必须照同样的规则写。
	key := strings.ToLower(strings.TrimSpace(name))
	if _, err := store.db.ExecContext(ctx,
		`INSERT INTO tags(id,name,name_key,color,created_at) VALUES(?,?,?,'',0)`,
		"tag-"+key, name, key); err != nil {
		t.Fatalf("seed tag %s: %v", name, err)
	}
	for _, assetID := range assetIDs {
		if _, err := store.db.ExecContext(ctx,
			`INSERT INTO asset_tags(asset_id,tag_id) VALUES(?,?)`, assetID, "tag-"+key); err != nil {
			t.Fatalf("link tag %s to %s: %v", name, assetID, err)
		}
	}
}

func listAssetIDs(t *testing.T, ctx context.Context, store *store, query AssetQuery) []string {
	t.Helper()
	page, err := store.listAssets(ctx, query, "session", ScanStatus{})
	if err != nil {
		t.Fatalf("listAssets(%+v): %v", query, err)
	}
	ids := make([]string, 0, len(page.Items))
	for _, item := range page.Items {
		ids = append(ids, string(item.ID))
	}
	return ids
}

func assertAssetIDs(t *testing.T, got []string, want []string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("ids = %v, want %v", got, want)
	}
	for index := range want {
		if got[index] != want[index] {
			t.Fatalf("ids = %v, want %v", got, want)
		}
	}
}

// 多枚标签之间必须是「并且」：每加一枚标签都在当前结果上再收窄一次。
// 这曾经是一句 IN 子查询（任一命中），那样选得越多返回得越多，正好反了。
func TestListAssetsFiltersTagsWithAnd(t *testing.T) {
	store, ctx := openQueryTestStore(t)
	both := seedQueryAsset(t, ctx, store, "both", 1, nil)
	redOnly := seedQueryAsset(t, ctx, store, "red-only", 2, nil)
	skyOnly := seedQueryAsset(t, ctx, store, "sky-only", 3, nil)
	seedQueryAsset(t, ctx, store, "untagged", 4, nil)
	seedQueryTag(t, ctx, store, []string{both, redOnly}, "red")
	seedQueryTag(t, ctx, store, []string{both, skyOnly}, "sky")

	// 单枚标签：命中该标签的全部资产。默认按拍摄时间倒序，这三张都没有拍摄时间，
	// 于是回退到文件修改时间，新的在前。
	assertAssetIDs(t, listAssetIDs(t, ctx, store, AssetQuery{TagNames: []string{"red"}}), []string{redOnly, both})
	// 两枚标签：只剩同时具备两者的那一张。
	assertAssetIDs(t, listAssetIDs(t, ctx, store, AssetQuery{TagNames: []string{"red", "sky"}}), []string{both})
	// 大小写不参与匹配（查询侧按 name_key 比对）。
	assertAssetIDs(t, listAssetIDs(t, ctx, store, AssetQuery{TagNames: []string{"RED"}}), []string{redOnly, both})
	// 搜索框允许提交库里不存在的标签名：查不到任何行，而不是忽略这个条件。
	assertAssetIDs(t, listAssetIDs(t, ctx, store, AssetQuery{TagNames: []string{"red", "missing"}}), []string{})
	// 同一枚标签重复出现不应改变结果（去重）。
	assertAssetIDs(t, listAssetIDs(t, ctx, store, AssetQuery{TagNames: []string{"red", "red"}}), []string{redOnly, both})
}

// 默认排序是拍摄时间，而拍摄时间缺失时（视频、截图、导出图）回退到文件修改时间，
// 不能让它们整批沉到列表末尾 —— 那样默认视图的底部会堆起一坨无序文件。
func TestListAssetsSortsByCapturedWithModifiedFallback(t *testing.T) {
	store, ctx := openQueryTestStore(t)
	captured2020 := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	captured2021 := time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC)
	modified2020 := time.Date(2020, 6, 1, 0, 0, 0, 0, time.UTC)
	modified2021 := time.Date(2021, 6, 1, 0, 0, 0, 0, time.UTC)
	// 没有拍摄时间，但文件很新：回退到 modified_at_ns 之后它应当排在最前，
	// 而不是因为 captured_at 为 NULL 被甩到最后。
	modified2023 := time.Date(2023, 1, 1, 0, 0, 0, 0, time.UTC)
	y2020 := seedQueryAsset(t, ctx, store, "2020", modified2020.UnixMilli(), &captured2020)
	y2021 := seedQueryAsset(t, ctx, store, "2021", modified2021.UnixMilli(), &captured2021)
	noExif := seedQueryAsset(t, ctx, store, "no-exif", modified2023.UnixMilli(), nil)

	assertAssetIDs(t, listAssetIDs(t, ctx, store, AssetQuery{}), []string{noExif, y2021, y2020})
	// 显式指定拍摄时间时结果一致（默认值就是它，不是另一条分支）。
	assertAssetIDs(t, listAssetIDs(t, ctx, store, AssetQuery{Sort: "captured"}), []string{noExif, y2021, y2020})
	// 升序则完全反过来。
	assertAssetIDs(t, listAssetIDs(t, ctx, store, AssetQuery{Sort: "captured", SortDirection: "asc"}), []string{y2020, y2021, noExif})
}
