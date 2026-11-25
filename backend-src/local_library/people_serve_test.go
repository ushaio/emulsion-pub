package local_library

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"net/http"
	"net/http/httptest"
	"testing"
)

// Step8 后端：画廊按人筛选、人脸裁剪缩略图路由、按范围分析的过滤逻辑。
// 这三块都只在 SQL/HTTP 边界上成立，编译通过不代表能跑。

func seedPersonFace(t *testing.T, ctx context.Context, store *store, faceID, assetID, quality string) {
	t.Helper()
	if _, err := store.db.ExecContext(ctx,
		`INSERT INTO asset_faces(face_id,asset_id,model_id,model_version,bbox_x,bbox_y,bbox_w,bbox_h,landmarks_json,confidence,quality,embedding,created_at)
		 VALUES(?,?,?,?,0.25,0.25,0.5,0.5,'[]',0.9,?,?,0)`,
		faceID, assetID, "sface", "2021dec", quality, []byte{1, 2, 3, 4}); err != nil {
		t.Fatalf("seed face %s: %v", faceID, err)
	}
}

func seedPersonGroup(t *testing.T, ctx context.Context, store *store, personID, state, coverFaceID string) {
	t.Helper()
	if _, err := store.db.ExecContext(ctx,
		`INSERT INTO person_groups(person_id,model_id,model_version,name,cover_face_id,state,created_at,updated_at)
		 VALUES(?,?,?,?,?,?,0,0)`,
		personID, "sface", "2021dec", "", coverFaceID, state); err != nil {
		t.Fatalf("seed group %s: %v", personID, err)
	}
}

func seedPersonMembership(t *testing.T, ctx context.Context, store *store, personID, faceID, membership, source string) {
	t.Helper()
	if _, err := store.db.ExecContext(ctx,
		`INSERT INTO person_group_faces(person_id,face_id,membership,source,created_at) VALUES(?,?,?,?,0)`,
		personID, faceID, membership, source); err != nil {
		t.Fatalf("seed membership %s/%s: %v", personID, faceID, err)
	}
}

// 按人筛选只看「未被移出」的成员，并且忽略 hidden/rejected 的分组：被移出的脸
// 是墓碑（membership=manual + source=excluded），不能因为它在分组里就把照片算回来。
func TestListAssetsFiltersByPerson(t *testing.T) {
	store, ctx := openQueryTestStore(t)
	named := seedQueryAsset(t, ctx, store, "named", 1, nil)
	hidden := seedQueryAsset(t, ctx, store, "hidden", 2, nil)
	rejected := seedQueryAsset(t, ctx, store, "rejected", 3, nil)
	excluded := seedQueryAsset(t, ctx, store, "excluded", 4, nil)
	unrelated := seedQueryAsset(t, ctx, store, "unrelated", 5, nil)

	seedPersonFace(t, ctx, store, "face-named", named, "standard")
	seedPersonFace(t, ctx, store, "face-hidden", hidden, "standard")
	seedPersonFace(t, ctx, store, "face-rejected", rejected, "standard")
	seedPersonFace(t, ctx, store, "face-excluded", excluded, "standard")

	seedPersonGroup(t, ctx, store, "person-named", "confirmed", "face-named")
	seedPersonGroup(t, ctx, store, "person-hidden", "hidden", "face-hidden")
	seedPersonGroup(t, ctx, store, "person-rejected", "rejected", "face-rejected")
	seedPersonGroup(t, ctx, store, "person-excluded", "confirmed", "")

	seedPersonMembership(t, ctx, store, "person-named", "face-named", "automatic", "automatic")
	seedPersonMembership(t, ctx, store, "person-hidden", "face-hidden", "automatic", "automatic")
	seedPersonMembership(t, ctx, store, "person-rejected", "face-rejected", "automatic", "automatic")
	seedPersonMembership(t, ctx, store, "person-excluded", "face-excluded", "manual", "excluded")

	cases := []struct {
		name    string
		person  string
		want    []string
		comment string
	}{
		{"named", "person-named", []string{named}, "已确认分组里的成员"},
		{"hidden", "person-hidden", nil, "隐藏的分组不进筛选结果"},
		{"rejected", "person-rejected", nil, "已删除的分组不进筛选结果"},
		{"excluded", "person-excluded", nil, "被移出的脸不算这张照片"},
		{"unknown", "person-missing", nil, "不存在的分组返回空"},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got := listAssetIDs(t, ctx, store, AssetQuery{PersonID: testCase.person})
			if len(got) != len(testCase.want) {
				t.Fatalf("assets = %v, want %v (%s)", got, testCase.want, testCase.comment)
			}
			for i := range testCase.want {
				if got[i] != testCase.want[i] {
					t.Fatalf("assets = %v, want %v", got, testCase.want)
				}
			}
		})
	}

	if got := listAssetIDs(t, ctx, store, AssetQuery{}); len(got) != 5 {
		t.Fatalf("unfiltered assets = %v, want all five", got)
	}
	if got := listAssetIDs(t, ctx, store, AssetQuery{PersonID: "  "}); len(got) != 5 {
		t.Fatalf("blank person id = %v, want the filter to be ignored", got)
	}
	_ = unrelated
}

// 未命名人物是单人物筛选的并按：界面把「还没起名」的分组收成一个「待命名」按钮，
// 所以条件要一次覆盖所有未命名分组，且判定标准与单分组一致 —— 墓碑脸、隐藏/拒绝的分组
// 都不算，起了名的分组不能被并进来。
func TestListAssetsFiltersByUnnamedPeople(t *testing.T) {
	store, ctx := openQueryTestStore(t)
	firstUnnamed := seedQueryAsset(t, ctx, store, "unnamed-a", 1, nil)
	secondUnnamed := seedQueryAsset(t, ctx, store, "unnamed-b", 2, nil)
	namedOnly := seedQueryAsset(t, ctx, store, "named-only", 3, nil)
	hiddenUnnamed := seedQueryAsset(t, ctx, store, "hidden-unnamed", 4, nil)
	excludedUnnamed := seedQueryAsset(t, ctx, store, "excluded-unnamed", 5, nil)

	seedPersonFace(t, ctx, store, "face-unnamed-a", firstUnnamed, "standard")
	seedPersonFace(t, ctx, store, "face-unnamed-b", secondUnnamed, "standard")
	seedPersonFace(t, ctx, store, "face-named-only", namedOnly, "standard")
	seedPersonFace(t, ctx, store, "face-hidden-unnamed", hiddenUnnamed, "standard")
	seedPersonFace(t, ctx, store, "face-excluded-unnamed", excludedUnnamed, "standard")

	// 两个不同的未命名分组：在人物视图里各自待命名，在筛选里是同一个「待命名」。
	seedPersonGroup(t, ctx, store, "person-unnamed-a", "candidate", "face-unnamed-a")
	seedPersonGroup(t, ctx, store, "person-unnamed-b", "candidate", "face-unnamed-b")
	seedPersonGroup(t, ctx, store, "person-named-only", "confirmed", "face-named-only")
	seedPersonGroup(t, ctx, store, "person-hidden-unnamed", "hidden", "face-hidden-unnamed")
	seedPersonGroup(t, ctx, store, "person-excluded-unnamed", "confirmed", "")

	seedPersonMembership(t, ctx, store, "person-unnamed-a", "face-unnamed-a", "automatic", "automatic")
	seedPersonMembership(t, ctx, store, "person-unnamed-b", "face-unnamed-b", "automatic", "automatic")
	seedPersonMembership(t, ctx, store, "person-named-only", "face-named-only", "automatic", "automatic")
	seedPersonMembership(t, ctx, store, "person-hidden-unnamed", "face-hidden-unnamed", "automatic", "automatic")
	seedPersonMembership(t, ctx, store, "person-excluded-unnamed", "face-excluded-unnamed", "manual", "excluded")

	if _, err := store.db.ExecContext(ctx, `UPDATE person_groups SET name=? WHERE person_id=?`, "妈妈", "person-named-only"); err != nil {
		t.Fatalf("rename group: %v", err)
	}
	// 只由空白字符构成的名字与没名字等价：界面上同样显示「待命名」。
	if _, err := store.db.ExecContext(ctx, `UPDATE person_groups SET name=? WHERE person_id=?`, "   ", "person-unnamed-b"); err != nil {
		t.Fatalf("blank-name group: %v", err)
	}

	got := listAssetIDs(t, ctx, store, AssetQuery{PersonUnnamed: true})
	want := map[string]bool{firstUnnamed: true, secondUnnamed: true}
	if len(got) != len(want) {
		t.Fatalf("unnamed assets = %v, want the two unnamed photos", got)
	}
	for _, id := range got {
		if !want[id] {
			t.Fatalf("unnamed assets = %v, want only the two unnamed photos", got)
		}
	}

	if all := listAssetIDs(t, ctx, store, AssetQuery{}); len(all) != 5 {
		t.Fatalf("unfiltered assets = %v, want all five", all)
	}
	// 与单分组条件是「并且」：既属于某一个未命名分组、又属于未命名这一类 = 该分组的照片。
	if both := listAssetIDs(t, ctx, store, AssetQuery{PersonID: "person-unnamed-a", PersonUnnamed: true}); len(both) != 1 || both[0] != firstUnnamed {
		t.Fatalf("person+unnamed assets = %v, want only %s", both, firstUnnamed)
	}
}

// face kind 是唯一一个不按资产寻址的 kind：它必须自带打开的会话，未知脸与过期
// 缓存键都要 404，不能落到 resolveAssetRequest 上去当成资产 id。
func TestAssetHandlerFaceCropRejectsUnknownFaceAndStaleKey(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, func(LocalLibraryEvent) {})
	if err := manager.registry.Touch(recentFrom(session.manifest, session.root)); err != nil {
		t.Fatalf("register library: %v", err)
	}
	assetID, _ := seedLibraryImage(t, session, "face-source.jpg", 320, 240)
	seedPersonFace(t, session.ctx, session.store, "face-known", string(assetID), "standard")

	libraryID := string(session.manifest.LibraryID)
	handler := manager.AssetHandler()
	targets := map[string]string{
		"unknown face":             "/__local-library/face/face-missing?library=" + libraryID + "&v=whatever",
		"stale key":                "/__local-library/face/face-known?library=" + libraryID + "&v=stale-key",
		"unregistered library":     "/__local-library/face/face-known?library=lib-missing&v=whatever",
		"missing library argument": "/__local-library/face/face-known?v=whatever",
	}
	for name, target := range targets {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, target, nil))
		if recorder.Code != http.StatusNotFound {
			t.Errorf("%s: status = %d, want 404 (body %q)", name, recorder.Code, recorder.Body.String())
		}
	}
}

// 正常路径：真的裁出一张 160×160 的 JPEG，写着缓存文件，第二次请求直接读缓存。
func TestAssetHandlerServesFaceCrop(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, func(LocalLibraryEvent) {})
	if err := manager.registry.Touch(recentFrom(session.manifest, session.root)); err != nil {
		t.Fatalf("register library: %v", err)
	}
	assetID, _ := seedLibraryImage(t, session, "face-source.jpg", 320, 240)
	seedPersonFace(t, session.ctx, session.store, "face-known", string(assetID), "standard")

	page, err := session.store.listAssets(session.ctx, AssetQuery{IDs: []string{string(assetID)}}, session.manifest.LibraryID, ScanStatus{})
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("listAssets = %+v (%v), want the seeded asset", page.Items, err)
	}
	item := page.Items[0]
	key := faceCropCacheKey(item.ID, item.ModifiedAtNS, item.ByteSize, "face-known")
	target := "/__local-library/face/face-known?library=" + string(session.manifest.LibraryID) + "&v=" + key

	for attempt := 1; attempt <= 2; attempt++ {
		recorder := httptest.NewRecorder()
		manager.AssetHandler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, target, nil))
		if recorder.Code != http.StatusOK {
			t.Fatalf("attempt %d: status = %d, want 200 (body %q)", attempt, recorder.Code, recorder.Body.String())
		}
		if got := recorder.Header().Get("Content-Type"); got != "image/jpeg" {
			t.Fatalf("attempt %d: content type = %q, want image/jpeg", attempt, got)
		}
		decoded, format, err := image.Decode(bytes.NewReader(recorder.Body.Bytes()))
		if err != nil {
			t.Fatalf("attempt %d: decode crop: %v", attempt, err)
		}
		if format != "jpeg" {
			t.Fatalf("attempt %d: format = %q, want jpeg", attempt, format)
		}
		if bounds := decoded.Bounds(); bounds.Dx() != faceCropSize || bounds.Dy() != faceCropSize {
			t.Fatalf("attempt %d: crop = %v, want %dx%d", attempt, bounds, faceCropSize, faceCropSize)
		}
	}
}

// 裁剪永远是 160×160；框超出画面时夹进图像范围，而不是返回空图。
func TestCropFaceThumbnailSquaresTheCrop(t *testing.T) {
	source := image.NewRGBA(image.Rect(0, 0, 200, 100))
	for y := 0; y < 100; y++ {
		for x := 0; x < 200; x++ {
			source.SetRGBA(x, y, color.RGBA{R: uint8(x), G: uint8(y), B: 128, A: 255})
		}
	}
	crop := cropFaceThumbnail(source, faceCropSource{BBoxX: 0.25, BBoxY: 0.25, BBoxW: 0.5, BBoxH: 0.5})
	if bounds := crop.Bounds(); bounds.Dx() != faceCropSize || bounds.Dy() != faceCropSize {
		t.Fatalf("crop = %v, want %dx%d", bounds, faceCropSize, faceCropSize)
	}
	clamped := cropFaceThumbnail(source, faceCropSource{BBoxX: 0.95, BBoxY: 0.95, BBoxW: 0.4, BBoxH: 0.4})
	if bounds := clamped.Bounds(); bounds.Dx() != faceCropSize || bounds.Dy() != faceCropSize {
		t.Fatalf("clamped crop = %v, want %dx%d", bounds, faceCropSize, faceCropSize)
	}
}

// 分析范围：空/all 是整库，assetIds 与 folder 只过滤，其它一律拒绝。
func TestNormalizePeopleIndexScope(t *testing.T) {
	for _, scope := range []PeopleIndexScope{{}, {Kind: "all"}} {
		filter, err := normalizePeopleIndexScope(scope)
		if err != nil {
			t.Fatalf("normalizePeopleIndexScope(%+v): %v", scope, err)
		}
		if filter != nil {
			t.Fatalf("normalizePeopleIndexScope(%+v) = %+v, want nil (整库)", scope, filter)
		}
	}

	filter, err := normalizePeopleIndexScope(PeopleIndexScope{Kind: "assetIds", AssetIDs: []AssetID{"a", "b"}})
	if err != nil {
		t.Fatalf("normalize assetIds: %v", err)
	}
	assets := []faceIndexAsset{{ID: "a", RelativePath: "a.jpg"}, {ID: "b", RelativePath: "b.jpg"}, {ID: "c", RelativePath: "c.jpg"}}
	if got := filter.apply(assets); len(got) != 2 || got[0].ID != "a" || got[1].ID != "b" {
		t.Fatalf("assetIds filter = %+v, want a and b", got)
	}

	folder, err := normalizePeopleIndexScope(PeopleIndexScope{Kind: "folder", Folder: `\trips\2024\`})
	if err != nil {
		t.Fatalf("normalize folder: %v", err)
	}
	nested := []faceIndexAsset{
		{ID: "a", RelativePath: "trips/2024/a.jpg"},
		{ID: "b", RelativePath: "trips/2024x/b.jpg"},
		{ID: "c", RelativePath: "trips/2023/c.jpg"},
	}
	if got := folder.apply(nested); len(got) != 1 || got[0].ID != "a" {
		t.Fatalf("folder filter = %+v, want only trips/2024/a.jpg", got)
	}

	for _, scope := range []PeopleIndexScope{
		{Kind: "assetIds"},
		{Kind: "folder", Folder: "/"},
		{Kind: "everything"},
	} {
		if _, err := normalizePeopleIndexScope(scope); err == nil {
			t.Fatalf("normalizePeopleIndexScope(%+v) = nil error, want INVALID_SCOPE", scope)
		} else {
			requirePeopleErrorCode(t, err, ErrInvalidScope)
		}
	}
}
