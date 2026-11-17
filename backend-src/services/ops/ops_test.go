package ops

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"

	"mo-gallery-desktop/db"
)

// 运营任务的存档测试跑真实迁移出来的临时库，不伪造仓储：
// 这里要守的恰好是「列能不能存下来、读回来还是不是原来那个值」，
// 换成假实现就只剩在测自己写的 map。

func opsTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	path := filepath.Join(t.TempDir(), "ops-test.db")
	database, err := db.OpenLocalAI(path)
	if err != nil {
		t.Fatalf("open test database: %v", err)
	}
	// Windows 上不关连接，TempDir 的清理会失败（文件仍被占用）。
	t.Cleanup(func() {
		if sqlDB, closeErr := database.DB(); closeErr == nil {
			_ = sqlDB.Close()
		}
	})
	return database
}

func floatPtr(value float64) *float64 { return &value }

func opsSampleInput() OpsRunInput {
	return OpsRunInput{
		Title:     "AI 编辑器这波",
		Keywords:  []string{"AI 编辑器", "  ", "AI 编辑器", "出海"},
		Profile:   "写工具测评的独立作者",
		Degraded:  []string{"signal:fetch", "signal:analyse"},
		RequestID: "req_123",
		DerivedProfile: map[string]any{
			"identity": "工具测评作者",
			"topics":   []any{"AI", "效率"},
		},
		Items: []OpsItemInput{
			{
				Title:       "某编辑器发布了新版本",
				Summary:     "重点是把对话接进了编辑器。",
				URL:         "https://example.com/a",
				Platform:    "hackernews",
				PublishedAt: "2026-10-20T09:00:00Z",
				Score:       0.91,
				Signals:     map[string]any{"points": float64(320)},
				Worth:       floatPtr(0.82),
				Angle:       "从「谁真的会天天用」切入",
				Heat:        floatPtr(1.4),
				Selected:    true,
				DecisionRaw: map[string]any{"worth": map[string]any{"noul": 0.82}},
			},
			{
				Title:    "另一条没有做分析的热点",
				Summary:  "采集到了，但这次没跑分析。",
				URL:      "https://example.com/b",
				Platform: "v2ex",
				Score:    0.55,
			},
		},
	}
}

func TestSaveOpsRunRoundTrip(t *testing.T) {
	database := opsTestDB(t)

	saved, err := SaveOpsRun(database, opsSampleInput())
	if err != nil {
		t.Fatalf("save ops run: %v", err)
	}

	if !strings.HasPrefix(saved.ID, "ops-") {
		t.Fatalf("expected generated id with ops- prefix, got %q", saved.ID)
	}
	if saved.Title != "AI 编辑器这波" {
		t.Fatalf("unexpected title %q", saved.Title)
	}
	// 关键词去空白 + 去重，顺序保持首次出现的次序。
	if len(saved.Keywords) != 2 || saved.Keywords[0] != "AI 编辑器" || saved.Keywords[1] != "出海" {
		t.Fatalf("keywords not cleaned: %#v", saved.Keywords)
	}
	if got := saved.DerivedProfile["identity"]; got != "工具测评作者" {
		t.Fatalf("derived profile not stored: %#v", saved.DerivedProfile)
	}
	if len(saved.Degraded) != 2 || saved.Degraded[1] != "signal:analyse" {
		t.Fatalf("degraded not stored: %#v", saved.Degraded)
	}
	if saved.RequestID != "req_123" {
		t.Fatalf("request id lost: %q", saved.RequestID)
	}

	if len(saved.Items) != 2 {
		t.Fatalf("expected 2 items, got %d", len(saved.Items))
	}
	first := saved.Items[0]
	if first.Position != 0 || saved.Items[1].Position != 1 {
		t.Fatalf("positions are not the采集名次: %d / %d", first.Position, saved.Items[1].Position)
	}
	if first.URL != "https://example.com/a" || first.Platform != "hackernews" {
		t.Fatalf("item identity fields lost: %#v", first.OpsItemInput)
	}
	if first.PublishedAt != "2026-10-20T09:00:00Z" {
		t.Fatalf("publishedAt lost: %q", first.PublishedAt)
	}
	if first.Worth == nil || *first.Worth != 0.82 {
		t.Fatalf("worth lost: %#v", first.Worth)
	}
	if first.Heat == nil || *first.Heat != 1.4 {
		t.Fatalf("heat lost: %#v", first.Heat)
	}
	if first.Angle != "从「谁真的会天天用」切入" {
		t.Fatalf("angle lost: %q", first.Angle)
	}
	if !first.Selected {
		t.Fatal("selected flag lost")
	}
	if got := first.Signals["points"]; got != float64(320) {
		t.Fatalf("signals lost: %#v", first.Signals)
	}
	if got := first.DecisionRaw["worth"].(map[string]any)["noul"]; got != 0.82 {
		t.Fatalf("raw decision answers lost: %#v", first.DecisionRaw)
	}

	// 没做分析的条目：三项结论必须读回 nil，而不是 0 与空串——
	// 0 分和「没打分」在界面上是两件事。
	second := saved.Items[1]
	if second.Worth != nil || second.Heat != nil || second.Angle != "" {
		t.Fatalf("untouched analysis should stay empty: %#v", second.OpsItemInput)
	}
	if second.Selected {
		t.Fatal("second item should not be selected")
	}

	again, err := GetOpsRun(database, saved.ID)
	if err != nil {
		t.Fatalf("read back ops run: %v", err)
	}
	if again.Title != saved.Title || len(again.Items) != len(saved.Items) {
		t.Fatalf("read back mismatch: %#v", again)
	}
}

func TestSaveOpsRunOverwriteReplacesItems(t *testing.T) {
	database := opsTestDB(t)

	created, err := SaveOpsRun(database, opsSampleInput())
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	updated := opsSampleInput()
	updated.ID = created.ID
	updated.Title = "补做分析之后"
	updated.Items = updated.Items[:1]
	updated.Items[0].Selected = false

	overwritten, err := SaveOpsRun(database, updated)
	if err != nil {
		t.Fatalf("overwrite: %v", err)
	}

	if overwritten.ID != created.ID {
		t.Fatalf("overwrite changed id: %q -> %q", created.ID, overwritten.ID)
	}
	if overwritten.Title != "补做分析之后" {
		t.Fatalf("title not overwritten: %q", overwritten.Title)
	}
	// 条目整批替换，不留上一次的残留。
	if len(overwritten.Items) != 1 {
		t.Fatalf("expected 1 item after overwrite, got %d", len(overwritten.Items))
	}
	if !overwritten.CreatedAt.Equal(created.CreatedAt) {
		t.Fatalf("createdAt should survive overwrite: %v vs %v", created.CreatedAt, overwritten.CreatedAt)
	}
}

func TestSaveOpsRunRejectsUnknownIDOnOverwrite(t *testing.T) {
	database := opsTestDB(t)

	input := opsSampleInput()
	input.ID = "ops-does-not-exist"
	if _, err := SaveOpsRun(database, input); err == nil {
		t.Fatal("expected error when overwriting a missing run")
	} else if !strings.Contains(err.Error(), "不存在") {
		t.Fatalf("unexpected error: %v", err)
	}

	// 失败不能顺手建出新任务。
	summaries, err := ListOpsRuns(database, 0)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(summaries) != 0 {
		t.Fatalf("failed overwrite should not create rows: %#v", summaries)
	}
}

func TestSaveOpsRunCapsItemsAndClipsText(t *testing.T) {
	database := opsTestDB(t)

	input := OpsRunInput{Keywords: []string{"k"}}
	for i := 0; i < OpsRunMaxItems+5; i++ {
		input.Items = append(input.Items, OpsItemInput{
			Title:   strings.Repeat("标", OpsItemTitleChars+20),
			Summary: strings.Repeat("要", OpsItemSummaryChar+20),
			URL:     "https://example.com/" + strings.Repeat("x", 3),
		})
	}
	input.Title = strings.Repeat("题", OpsRunTitleChars+20)

	saved, err := SaveOpsRun(database, input)
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if len(saved.Items) != OpsRunMaxItems {
		t.Fatalf("items should be capped at %d, got %d", OpsRunMaxItems, len(saved.Items))
	}
	if runes := []rune(saved.Title); len(runes) != OpsRunTitleChars {
		t.Fatalf("title should be clipped to %d runes, got %d", OpsRunTitleChars, len(runes))
	}
	if runes := []rune(saved.Items[0].Title); len(runes) != OpsItemTitleChars {
		t.Fatalf("item title should be clipped to %d runes, got %d", OpsItemTitleChars, len(runes))
	}
	if runes := []rune(saved.Items[0].Summary); len(runes) != OpsItemSummaryChar {
		t.Fatalf("item summary should be clipped to %d runes, got %d", OpsItemSummaryChar, len(runes))
	}
}

func TestSaveOpsRunFallsBackToKeywordTitle(t *testing.T) {
	database := opsTestDB(t)

	input := OpsRunInput{Keywords: []string{"开源", "相机"}}
	saved, err := SaveOpsRun(database, input)
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if saved.Title != "开源 · 相机" {
		t.Fatalf("unexpected fallback title %q", saved.Title)
	}

	empty, err := SaveOpsRun(database, OpsRunInput{})
	if err != nil {
		t.Fatalf("save empty: %v", err)
	}
	if empty.Title != "未命名运营任务" {
		t.Fatalf("unexpected empty title %q", empty.Title)
	}
}

func TestListOpsRunsSummaries(t *testing.T) {
	database := opsTestDB(t)

	first, err := SaveOpsRun(database, opsSampleInput())
	if err != nil {
		t.Fatalf("save first: %v", err)
	}
	// 列表按 createdAt 倒序，两次写入太近会让时间戳撞在一起。
	time.Sleep(10 * time.Millisecond)

	secondInput := opsSampleInput()
	secondInput.Title = "第二条"
	secondInput.Items = secondInput.Items[:1]
	second, err := SaveOpsRun(database, secondInput)
	if err != nil {
		t.Fatalf("save second: %v", err)
	}
	if _, err := SaveOpsBrief(database, first.ID, map[string]any{"title": "选题"}, "model-x"); err != nil {
		t.Fatalf("save brief: %v", err)
	}

	summaries, err := ListOpsRuns(database, 0)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(summaries) != 2 {
		t.Fatalf("expected 2 summaries, got %d", len(summaries))
	}
	if summaries[0].ID != second.ID {
		t.Fatalf("summaries should be newest first, got %q", summaries[0].ID)
	}
	if summaries[1].ID != first.ID {
		t.Fatalf("unexpected second summary %q", summaries[1].ID)
	}
	if summaries[1].ItemCount != 2 || summaries[1].Selected != 1 {
		t.Fatalf("aggregated counts wrong: %#v", summaries[1])
	}
	if !summaries[1].HasBrief {
		t.Fatal("summary should report the brief")
	}
	if summaries[0].HasBrief {
		t.Fatal("second run has no brief")
	}
	if len(summaries[1].Keywords) != 2 {
		t.Fatalf("summary keywords lost: %#v", summaries[1].Keywords)
	}

	limited, err := ListOpsRuns(database, 1)
	if err != nil {
		t.Fatalf("list limited: %v", err)
	}
	if len(limited) != 1 {
		t.Fatalf("limit ignored: %d", len(limited))
	}
}

func TestSaveOpsBriefKeepsItems(t *testing.T) {
	database := opsTestDB(t)

	created, err := SaveOpsRun(database, opsSampleInput())
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	brief := map[string]any{
		"title": "这三条可以合成一篇",
		"sections": []any{
			map[string]any{"heading": "开场", "points": []any{"先讲现象"}},
		},
	}
	updated, err := SaveOpsBrief(database, created.ID, brief, "mo-gallery/gpt-4o-mini")
	if err != nil {
		t.Fatalf("save brief: %v", err)
	}

	if got := updated.Brief["title"]; got != "这三条可以合成一篇" {
		t.Fatalf("brief not stored: %#v", updated.Brief)
	}
	if updated.BriefModel != "mo-gallery/gpt-4o-mini" {
		t.Fatalf("brief model lost: %q", updated.BriefModel)
	}
	// 只动简报：采集与分析结果原样保留。
	if len(updated.Items) != len(created.Items) {
		t.Fatalf("brief should not touch items: %d vs %d", len(updated.Items), len(created.Items))
	}
	if updated.Items[0].Worth == nil || *updated.Items[0].Worth != 0.82 {
		t.Fatalf("item analysis lost after brief save: %#v", updated.Items[0].OpsItemInput)
	}
	if updated.Title != created.Title {
		t.Fatalf("brief should not touch title: %q", updated.Title)
	}

	if _, err := SaveOpsBrief(database, "ops-missing", brief, ""); err == nil {
		t.Fatal("expected error for missing run")
	}
	if _, err := SaveOpsBrief(database, created.ID, nil, ""); err == nil {
		t.Fatal("expected error for empty brief")
	}
}

func TestDeleteOpsRunRemovesItems(t *testing.T) {
	database := opsTestDB(t)

	created, err := SaveOpsRun(database, opsSampleInput())
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if err := DeleteOpsRun(database, created.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}

	if _, err := GetOpsRun(database, created.ID); err == nil {
		t.Fatal("expected error reading a deleted run")
	}

	var leftover int64
	if err := database.Model(&db.OpsItem{}).Where("runId = ?", created.ID).Count(&leftover).Error; err != nil {
		t.Fatalf("count items: %v", err)
	}
	if leftover != 0 {
		t.Fatalf("items should be deleted with the run, %d left", leftover)
	}

	if err := DeleteOpsRun(database, created.ID); err == nil {
		t.Fatal("expected error deleting twice")
	}
	if err := DeleteOpsRun(database, "  "); err == nil {
		t.Fatal("expected error for blank id")
	}
}

func TestOpsStorageRejectsMissingDatabase(t *testing.T) {
	if _, err := SaveOpsRun(nil, opsSampleInput()); err == nil {
		t.Fatal("expected error with nil database")
	}
	if _, err := GetOpsRun(nil, "ops-1"); err == nil {
		t.Fatal("expected error with nil database")
	}
	if _, err := ListOpsRuns(nil, 0); err == nil {
		t.Fatal("expected error with nil database")
	}
	if err := DeleteOpsRun(nil, "ops-1"); err == nil {
		t.Fatal("expected error with nil database")
	}
	if _, err := SaveOpsBrief(nil, "ops-1", map[string]any{"a": 1}, ""); err == nil {
		t.Fatal("expected error with nil database")
	}
	if _, err := SaveOpsDraft(nil, OpsDraftInput{}); err == nil {
		t.Fatal("expected error with nil database")
	}
	if _, err := LoadOpsDraft(nil); err == nil {
		t.Fatal("expected error with nil database")
	}
	if err := ClearOpsDraft(nil); err == nil {
		t.Fatal("expected error with nil database")
	}

	database := opsTestDB(t)
	if _, err := GetOpsRun(database, ""); err == nil {
		t.Fatal("expected error for blank id")
	}
}

// ─── 草稿（未归档的现场） ─────────────────────────────

func opsSampleDraft() OpsDraftInput {
	return OpsDraftInput{
		Title:      "刚采完还没分析",
		Keywords:   []string{"AI 编辑器", "出海"},
		Profile:    "写工具测评的独立作者",
		Brief:      "## 可以先写这三条\n- 第一条",
		BriefModel: "mo-gallery/gpt-4o-mini",
		Meta: map[string]any{
			"keywordInput":  "AI 编辑器, 出海",
			"limit":         float64(12),
			"notes":         []any{"有检索源没取到结果"},
			"analysisModel": "mo-gallery/gpt-4o-mini",
		},
		Items: []OpsItemInput{
			{Title: "某编辑器发布了新版本", Summary: "重点是把对话接进了编辑器。", URL: "https://example.com/a", Platform: "hackernews", Score: 0.91},
			{Title: "手动加的一条", Summary: "从链接抓来的。", URL: "https://example.com/b", Score: 0},
		},
	}
}

// opsDraftItemsToInput 把草稿读回的条目转成归档输入。前端走的是同一套映射
// （草稿读回来 → 页面状态 → 分析后回传），这里只是让测试能复用真实的草稿数据。
func opsDraftItemsToInput(items []OpsItemDTO) []OpsItemInput {
	out := make([]OpsItemInput, 0, len(items))
	for _, item := range items {
		out = append(out, item.OpsItemInput)
	}
	return out
}

func TestLoadOpsDraftReturnsNilWhenEmpty(t *testing.T) {
	database := opsTestDB(t)

	draft, err := LoadOpsDraft(database)
	if err != nil {
		t.Fatalf("load empty: %v", err)
	}
	// 干净开局是最常见的情况：这里必须是 (nil, nil)，不是错误。
	if draft != nil {
		t.Fatalf("expected nil draft for a fresh database, got %#v", draft)
	}
}

func TestSaveOpsDraftRoundTrip(t *testing.T) {
	database := opsTestDB(t)

	saved, err := SaveOpsDraft(database, opsSampleDraft())
	if err != nil {
		t.Fatalf("save draft: %v", err)
	}
	if saved.ID == "" {
		t.Fatal("draft should get an id")
	}
	if len(saved.Items) != 2 {
		t.Fatalf("items lost: %d", len(saved.Items))
	}
	if saved.Items[1].Title != "手动加的一条" {
		t.Fatalf("item order/content lost: %#v", saved.Items[1].OpsItemInput)
	}
	// 简报原文要能原样回来（草稿期是 Markdown 字符串，不是结构化 JSON）。
	if !strings.Contains(saved.Brief, "可以先写这三条") {
		t.Fatalf("draft brief lost: %q", saved.Brief)
	}
	if saved.BriefModel != "mo-gallery/gpt-4o-mini" {
		t.Fatalf("brief model lost: %q", saved.BriefModel)
	}
	if got, _ := saved.Meta["keywordInput"].(string); got != "AI 编辑器, 出海" {
		t.Fatalf("draft meta lost: %#v", saved.Meta)
	}

	// 读回来的必须和刚存的是同一份。
	loaded, err := LoadOpsDraft(database)
	if err != nil {
		t.Fatalf("load draft: %v", err)
	}
	if loaded == nil || loaded.ID != saved.ID {
		t.Fatalf("draft id mismatch: %#v vs %q", loaded, saved.ID)
	}
	if len(loaded.Items) != 2 || loaded.Items[0].URL != "https://example.com/a" {
		t.Fatalf("loaded items mismatch: %#v", loaded.Items)
	}
}

func TestSaveOpsDraftOverwritesSameRecord(t *testing.T) {
	database := opsTestDB(t)

	first, err := SaveOpsDraft(database, opsSampleDraft())
	if err != nil {
		t.Fatalf("first save: %v", err)
	}

	// 用户又加了一条：带 id 回来覆盖，不应该多出一份现场。
	next := opsSampleDraft()
	next.ID = first.ID
	next.Items = append(next.Items, OpsItemInput{Title: "第三条", URL: "https://example.com/c"})
	second, err := SaveOpsDraft(database, next)
	if err != nil {
		t.Fatalf("second save: %v", err)
	}
	if second.ID != first.ID {
		t.Fatalf("draft id should be stable: %q -> %q", first.ID, second.ID)
	}
	if len(second.Items) != 3 {
		t.Fatalf("items should be replaced wholesale, got %d", len(second.Items))
	}

	var count int64
	if err := database.Model(&db.OpsRun{}).Where("draft = ?", true).Count(&count).Error; err != nil {
		t.Fatalf("count drafts: %v", err)
	}
	if count != 1 {
		t.Fatalf("expected exactly one draft row, got %d", count)
	}
}

func TestDraftIsHiddenFromHistoryUntilArchived(t *testing.T) {
	database := opsTestDB(t)

	draft, err := SaveOpsDraft(database, opsSampleDraft())
	if err != nil {
		t.Fatalf("save draft: %v", err)
	}

	summaries, err := ListOpsRuns(database, 0)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(summaries) != 0 {
		t.Fatalf("draft must not show up in history, got %d rows", len(summaries))
	}

	// 点「分析」：前端带着草稿的 id 调 SaveOpsRun，同一条记录原地转成归档。
	archived, err := SaveOpsRun(database, OpsRunInput{
		ID:       draft.ID,
		Title:    "分析完了",
		Keywords: draft.Keywords,
		Profile:  draft.Profile,
		Items:    opsDraftItemsToInput(draft.Items),
	})
	if err != nil {
		t.Fatalf("archive draft: %v", err)
	}
	if archived.ID != draft.ID {
		t.Fatalf("archiving should reuse the draft row: %q -> %q", draft.ID, archived.ID)
	}

	summaries, err = ListOpsRuns(database, 0)
	if err != nil {
		t.Fatalf("list after archive: %v", err)
	}
	if len(summaries) != 1 {
		t.Fatalf("archived run should appear in history, got %d rows", len(summaries))
	}

	// 归档之后现场就空了：刷新不会再把已经进历史的这批当成草稿恢复出来。
	loaded, err := LoadOpsDraft(database)
	if err != nil {
		t.Fatalf("load after archive: %v", err)
	}
	if loaded != nil {
		t.Fatalf("archived run must not be loaded as a draft, got %#v", loaded)
	}

	// 草稿期的现场说明也该一并清掉，不留没人查的 JSON。
	var row db.OpsRun
	if err := database.Where("id = ?", draft.ID).First(&row).Error; err != nil {
		t.Fatalf("read archived row: %v", err)
	}
	if len(row.DraftMeta) != 0 {
		t.Fatalf("draftMeta should be cleared on archive: %s", string(row.DraftMeta))
	}
}

func TestSaveOpsDraftRefusesToResurrectArchivedRun(t *testing.T) {
	database := opsTestDB(t)

	draft, err := SaveOpsDraft(database, opsSampleDraft())
	if err != nil {
		t.Fatalf("save draft: %v", err)
	}
	if _, err := SaveOpsRun(database, OpsRunInput{ID: draft.ID, Title: "已归档", Keywords: draft.Keywords}); err != nil {
		t.Fatalf("archive: %v", err)
	}

	// 另一个窗口还拿着旧 id 在写现场：不能把一条已归档的任务退回草稿。
	stale := opsSampleDraft()
	stale.ID = draft.ID
	if _, err := SaveOpsDraft(database, stale); err == nil {
		t.Fatal("expected error when writing over an archived run")
	}

	var row db.OpsRun
	if err := database.Where("id = ?", draft.ID).First(&row).Error; err != nil {
		t.Fatalf("read row: %v", err)
	}
	if row.Draft {
		t.Fatal("archived run must stay archived")
	}
}

func TestClearOpsDraftKeepsArchivedRuns(t *testing.T) {
	database := opsTestDB(t)

	archived, err := SaveOpsRun(database, opsSampleInput())
	if err != nil {
		t.Fatalf("save run: %v", err)
	}
	if _, err := SaveOpsDraft(database, opsSampleDraft()); err != nil {
		t.Fatalf("save draft: %v", err)
	}

	if err := ClearOpsDraft(database); err != nil {
		t.Fatalf("clear draft: %v", err)
	}

	if draft, err := LoadOpsDraft(database); err != nil || draft != nil {
		t.Fatalf("draft should be gone: %#v / %v", draft, err)
	}
	if _, err := GetOpsRun(database, archived.ID); err != nil {
		t.Fatalf("archived run must survive clearing the draft: %v", err)
	}

	// 幂等：没有草稿时清空不算错误（用户连点两下不该弹红字）。
	if err := ClearOpsDraft(database); err != nil {
		t.Fatalf("clearing twice should be a no-op: %v", err)
	}
}

func TestSaveOpsDraftCapsItemsAndClipsText(t *testing.T) {
	database := opsTestDB(t)

	input := opsSampleDraft()
	input.Title = strings.Repeat("标", OpsRunTitleChars+50)
	input.Items = make([]OpsItemInput, OpsRunMaxItems+8)
	for index := range input.Items {
		input.Items[index] = OpsItemInput{
			Title:   strings.Repeat("题", OpsItemTitleChars+10),
			Summary: strings.Repeat("要", OpsItemSummaryChar+10),
			URL:     "https://example.com/" + strings.Repeat("x", 3),
		}
	}

	saved, err := SaveOpsDraft(database, input)
	if err != nil {
		t.Fatalf("save draft: %v", err)
	}
	if len(saved.Items) != OpsRunMaxItems {
		t.Fatalf("items should be capped at %d, got %d", OpsRunMaxItems, len(saved.Items))
	}
	if runes := []rune(saved.Title); len(runes) != OpsRunTitleChars {
		t.Fatalf("title should be clipped to %d runes, got %d", OpsRunTitleChars, len(runes))
	}
	if runes := []rune(saved.Items[0].Title); len(runes) != OpsItemTitleChars {
		t.Fatalf("item title should be clipped to %d runes, got %d", OpsItemTitleChars, len(runes))
	}
	if runes := []rune(saved.Items[0].Summary); len(runes) != OpsItemSummaryChar {
		t.Fatalf("item summary should be clipped to %d runes, got %d", OpsItemSummaryChar, len(runes))
	}
}
