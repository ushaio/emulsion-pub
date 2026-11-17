package ops

import (
	"strings"
	"testing"
)

// 排期存储的测试与 ops_test.go 一样跑真实迁移出来的临时库：
// 这一层要守的是「日期能不能原样读回来、范围过滤是否闭区间、更新会不会动 createdAt」，
// 换成假仓储就只剩在测自己写的 map。

func TestOpsPlanRoundTrip(t *testing.T) {
	database := opsTestDB(t)

	saved, err := SaveOpsPlan(database, OpsPlanInput{
		RunID:    "ops-1",
		Title:    "  老城区改造三年后  ",
		URL:      " https://example.com/a ",
		Platform: "公众号",
		PlanDate: "2026-11-02",
		Note:     "配三张店面照",
	})
	if err != nil {
		t.Fatalf("save plan: %v", err)
	}
	if saved.ID == "" {
		t.Fatal("save plan: id is empty")
	}
	// 首尾空白必须清掉：标题会被拿去与选题比对去重，带空格的「同一条」会被当成两条。
	if saved.Title != "老城区改造三年后" {
		t.Fatalf("title = %q", saved.Title)
	}
	if saved.URL != "https://example.com/a" {
		t.Fatalf("url = %q", saved.URL)
	}

	rows, err := ListOpsPlans(database, "", "")
	if err != nil {
		t.Fatalf("list plans: %v", err)
	}
	if len(rows) != 1 {
		t.Fatalf("list plans = %d rows, want 1", len(rows))
	}
	if rows[0].PlanDate != "2026-11-02" || rows[0].Platform != "公众号" || rows[0].Note != "配三张店面照" {
		t.Fatalf("round trip mismatch: %+v", rows[0])
	}
	if rows[0].Done {
		t.Fatal("new plan should not be done")
	}
}

func TestOpsPlanRangeFilter(t *testing.T) {
	database := opsTestDB(t)
	for _, date := range []string{"2026-10-31", "2026-11-01", "2026-11-15", "2026-12-01"} {
		if _, err := SaveOpsPlan(database, OpsPlanInput{Title: "选题 " + date, PlanDate: date}); err != nil {
			t.Fatalf("save %s: %v", date, err)
		}
	}

	rows, err := ListOpsPlans(database, "2026-11-01", "2026-11-30")
	if err != nil {
		t.Fatalf("list range: %v", err)
	}
	// 闭区间：起止两天都要在，边界少一天会让日历漏掉月初/月末。
	if len(rows) != 2 || rows[0].PlanDate != "2026-11-01" || rows[1].PlanDate != "2026-11-15" {
		t.Fatalf("range rows = %+v", rows)
	}
}

func TestOpsPlanSortedByDate(t *testing.T) {
	database := opsTestDB(t)
	for _, date := range []string{"2026-11-05", "2026-11-01", "2026-11-03"} {
		if _, err := SaveOpsPlan(database, OpsPlanInput{Title: "选题 " + date, PlanDate: date}); err != nil {
			t.Fatalf("save %s: %v", date, err)
		}
	}

	rows, err := ListOpsPlans(database, "", "")
	if err != nil {
		t.Fatalf("list plans: %v", err)
	}
	want := []string{"2026-11-01", "2026-11-03", "2026-11-05"}
	for index, date := range want {
		if rows[index].PlanDate != date {
			t.Fatalf("row %d = %s, want %s", index, rows[index].PlanDate, date)
		}
	}
}

func TestOpsPlanUpdateKeepsCreatedAt(t *testing.T) {
	database := opsTestDB(t)
	created, err := SaveOpsPlan(database, OpsPlanInput{Title: "选题", PlanDate: "2026-11-01"})
	if err != nil {
		t.Fatalf("save plan: %v", err)
	}

	// 拖拽改期 + 勾完成：同一个 id，日期与 done 变了，createdAt 不能跟着变
	// （它是「什么时候排的这条」，改期不该重置）。
	updated, err := SaveOpsPlan(database, OpsPlanInput{
		ID:       created.ID,
		Title:    "选题",
		PlanDate: "2026-11-08",
		Done:     true,
	})
	if err != nil {
		t.Fatalf("update plan: %v", err)
	}
	if updated.PlanDate != "2026-11-08" || !updated.Done {
		t.Fatalf("update mismatch: %+v", updated)
	}
	if !updated.CreatedAt.Equal(created.CreatedAt) {
		t.Fatalf("createdAt changed: %v -> %v", created.CreatedAt, updated.CreatedAt)
	}

	rows, err := ListOpsPlans(database, "", "")
	if err != nil {
		t.Fatalf("list plans: %v", err)
	}
	if len(rows) != 1 {
		t.Fatalf("update should not create a new row, got %d", len(rows))
	}
}

func TestOpsPlanRejectsBadInput(t *testing.T) {
	database := opsTestDB(t)

	cases := []struct {
		name  string
		input OpsPlanInput
		want  string
	}{
		{name: "empty date", input: OpsPlanInput{Title: "选题"}, want: "日期"},
		{name: "bad date", input: OpsPlanInput{Title: "选题", PlanDate: "2026/11/01"}, want: "YYYY-MM-DD"},
		{name: "no title no url", input: OpsPlanInput{Title: "   ", PlanDate: "2026-11-01"}, want: "标题或原文链接"},
	}
	for _, item := range cases {
		t.Run(item.name, func(t *testing.T) {
			if _, err := SaveOpsPlan(database, item.input); err == nil || !strings.Contains(err.Error(), item.want) {
				t.Fatalf("err = %v, want contains %q", err, item.want)
			}
		})
	}

	if _, err := SaveOpsPlan(database, OpsPlanInput{ID: "missing", Title: "选题", PlanDate: "2026-11-01"}); err == nil {
		t.Fatal("updating a missing plan should fail")
	}
}

func TestOpsPlanDelete(t *testing.T) {
	database := opsTestDB(t)
	saved, err := SaveOpsPlan(database, OpsPlanInput{Title: "选题", PlanDate: "2026-11-01"})
	if err != nil {
		t.Fatalf("save plan: %v", err)
	}

	if err := DeleteOpsPlan(database, saved.ID); err != nil {
		t.Fatalf("delete plan: %v", err)
	}
	rows, err := ListOpsPlans(database, "", "")
	if err != nil {
		t.Fatalf("list plans: %v", err)
	}
	if len(rows) != 0 {
		t.Fatalf("plans after delete = %d, want 0", len(rows))
	}

	// 再删一次要报「不存在」，而不是静默成功：前端据此提示另一台窗口已经删掉了。
	if err := DeleteOpsPlan(database, saved.ID); err == nil {
		t.Fatal("deleting a missing plan should fail")
	}
	if err := DeleteOpsPlan(database, "  "); err == nil {
		t.Fatal("deleting with empty id should fail")
	}
}
