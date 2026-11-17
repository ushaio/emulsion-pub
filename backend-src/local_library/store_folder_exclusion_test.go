package local_library

import (
	"context"
	"testing"
)

// seedFolderAsset 落一个「位于 folder 里」的资产：folder 会被 upsertAsset 顺带建成 folders 行，
// 排除标记正是挂在这一行上（所以这里必须走真实的 upsert 路径，而不是手拼 folders 表）。
func seedFolderAsset(t *testing.T, ctx context.Context, store *store, relativePath string, folder string) string {
	t.Helper()
	file := indexedFile{
		ID: AssetID(relativePath), RelativePath: relativePath, PathKey: relativePath, FolderPath: folder,
		FileName: relativePath, Extension: ".jpg", Format: "jpeg", MimeType: "image/jpeg",
		ByteSize: 10, ModifiedAtNS: 1, Width: 100, Height: 100,
		Orientation: 1, FrameCount: 1, PreviewStatus: "ready", MetadataStatus: "ready",
	}
	id, _, err := store.upsertAsset(ctx, file, "token-0")
	if err != nil {
		t.Fatalf("seed %s: %v", relativePath, err)
	}
	return string(id)
}

// 排除一个文件夹：全局查询里连它的整棵子树一起消失，但用户主动走进去（点进这个文件夹或它下面的
// 子目录）时仍然浏览得到 —— 「排除」挡的是搜索与列表，不是用户自己点进去的那一下。
// 这条测试的价值还在于真正执行了 buildAssetWhere 里的排除谓词：库里没有任何文件夹被标记时
// 那段 SQL 根本不进查询，光跑其它用例（或只跑构建）碰不到它。
func TestFolderExclusionHidesSubtreeFromQueries(t *testing.T) {
	store, ctx := openQueryTestStore(t)
	rootID := seedFolderAsset(t, ctx, store, "root.jpg", "")
	childID := seedFolderAsset(t, ctx, store, "a/one.jpg", "a")
	nestedID := seedFolderAsset(t, ctx, store, "a/b/two.jpg", "a/b")

	sameSet := func(got []string, want ...string) bool {
		if len(got) != len(want) {
			return false
		}
		seen := make(map[string]bool, len(got))
		for _, id := range got {
			seen[id] = true
		}
		for _, id := range want {
			if !seen[id] {
				return false
			}
		}
		return true
	}

	if got := listAssetIDs(t, ctx, store, AssetQuery{}); len(got) != 3 {
		t.Fatalf("seed listing = %v, want 3 assets", got)
	}

	if _, err := store.setFolderExcluded(ctx, "a", true); err != nil {
		t.Fatalf("exclude a: %v", err)
	}

	// 列表、总数与「按查询取 id」（查询令牌与按查询批量改组织都走它）必须同时看不到 a 和 a/b。
	got := listAssetIDs(t, ctx, store, AssetQuery{})
	if len(got) != 1 || got[0] != rootID {
		t.Fatalf("after excluding a: %v, want [%s]", got, rootID)
	}
	page, err := store.listAssets(ctx, AssetQuery{}, "session", ScanStatus{})
	if err != nil {
		t.Fatalf("listAssets: %v", err)
	}
	if page.Total != 1 {
		t.Fatalf("total after excluding a = %d, want 1", page.Total)
	}
	ids, total, err := store.assetIDsForQuery(ctx, AssetQuery{})
	if err != nil {
		t.Fatalf("assetIDsForQuery: %v", err)
	}
	if total != 1 || len(ids) != 1 || string(ids[0]) != rootID {
		t.Fatalf("assetIDsForQuery after excluding a = %v/%d, want [%s]/1", ids, total, rootID)
	}
	// 根目录的列表同样受影响（它没被标记，但被标记的子树不该冒出来）。
	if got := listAssetIDs(t, ctx, store, AssetQuery{Folder: ""}); len(got) != 1 || got[0] != rootID {
		t.Fatalf("root folder query = %v, want [%s]", got, rootID)
	}

	// 主动走进去：点进被排除的文件夹、或它下面的子目录，照常浏览得到。
	if got := listAssetIDs(t, ctx, store, AssetQuery{Folder: "a"}); !sameSet(got, childID, nestedID) {
		t.Fatalf("browsing excluded folder a = %v, want [%s %s]", got, childID, nestedID)
	}
	if got := listAssetIDs(t, ctx, store, AssetQuery{Folder: "a/b"}); len(got) != 1 || got[0] != nestedID {
		t.Fatalf("browsing nested folder a/b = %v, want [%s]", got, nestedID)
	}
	// 工具条勾了「不显示子文件夹照片」（DirectFolderOnly）时同样放行。
	if got := listAssetIDs(t, ctx, store, AssetQuery{Folder: "a", DirectFolderOnly: true}); len(got) != 1 || got[0] != childID {
		t.Fatalf("direct view inside excluded folder = %v, want [%s]", got, childID)
	}
	// 没有走进去、只是在库里搜关键词时，被排除的子树仍然不参与。
	if got := listAssetIDs(t, ctx, store, AssetQuery{Search: "one"}); len(got) != 0 {
		t.Fatalf("searching the whole library = %v, want empty", got)
	}
	// 但走进去之后继续搜索要能搜到，否则「点进去也搜不了」仍然是黑洞。
	if got := listAssetIDs(t, ctx, store, AssetQuery{Folder: "a", Search: "one"}); len(got) != 1 || got[0] != childID {
		t.Fatalf("searching while browsing excluded folder = %v, want [%s]", got, childID)
	}

	// 反过来：只排除子目录 a/b，上级 a 的列表里看不到它，但点进 a/b 依然能浏览。
	if _, err := store.setFolderExcluded(ctx, "a", false); err != nil {
		t.Fatalf("unexclude a: %v", err)
	}
	if _, err := store.setFolderExcluded(ctx, "a/b", true); err != nil {
		t.Fatalf("exclude a/b: %v", err)
	}
	if got := listAssetIDs(t, ctx, store, AssetQuery{}); !sameSet(got, rootID, childID) {
		t.Fatalf("after excluding a/b: %v, want [%s %s]", got, rootID, childID)
	}
	if got := listAssetIDs(t, ctx, store, AssetQuery{Folder: "a"}); len(got) != 1 || got[0] != childID {
		t.Fatalf("parent listing hides excluded child = %v, want [%s]", got, childID)
	}
	if got := listAssetIDs(t, ctx, store, AssetQuery{Folder: "a/b"}); len(got) != 1 || got[0] != nestedID {
		t.Fatalf("browsing excluded child directly = %v, want [%s]", got, nestedID)
	}

	// 标记要能回传前端，且「只表示自己这一行被标记」，不把继承状态也算进去（前端自己用
	// ancestorFolderPaths 推导整棵子树的有效排除态）。
	if _, err := store.setFolderExcluded(ctx, "a/b", false); err != nil {
		t.Fatalf("unexclude a/b: %v", err)
	}
	if _, err := store.setFolderExcluded(ctx, "a", true); err != nil {
		t.Fatalf("re-exclude a: %v", err)
	}
	items, err := store.listFolders(ctx)
	if err != nil {
		t.Fatalf("listFolders: %v", err)
	}
	flags := map[string]bool{}
	for _, item := range items {
		flags[item.RelativePath] = item.Excluded
	}
	if !flags["a"] || flags["a/b"] {
		t.Fatalf("excluded flags = %v, want a=true, a/b=false", flags)
	}

	if _, err := store.setFolderExcluded(ctx, "a", false); err != nil {
		t.Fatalf("unexclude a: %v", err)
	}
	if got := listAssetIDs(t, ctx, store, AssetQuery{}); len(got) != 3 {
		t.Fatalf("after unexcluding a: %v, want 3 assets", got)
	}

	// 库根不能被排除（否则整个库从查询里消失）；不存在的文件夹也不该被接受。
	if _, err := store.setFolderExcluded(ctx, "", true); err == nil {
		t.Fatal("excluding the library root was accepted")
	}
	if _, err := store.setFolderExcluded(ctx, "missing", true); err == nil {
		t.Fatal("excluding a missing folder was accepted")
	}
}
