package ops

import (
	"strings"
	"testing"
)

// 画像存档的测试同样跑真实迁移的临时库：要守的是「单行不重复、更新不丢生成记录、
// 脏值不写进库」，换成假仓储就只是在测自己的 map。

func TestPersonalProfileStartsEmpty(t *testing.T) {
	database := opsTestDB(t)

	profile, err := GetPersonalProfile(database)
	if err != nil {
		t.Fatalf("get empty profile: %v", err)
	}
	// 首次进入设置页是正常状态，不该报错；ID 要填好，前端据此知道「这一行还没建」。
	if profile.ID != PersonalProfileID {
		t.Fatalf("id = %q", profile.ID)
	}
	if profile.DisplayName != "" || profile.Bio != "" || len(profile.Topics) != 0 {
		t.Fatalf("empty profile has data: %+v", profile)
	}
}

func TestPersonalProfileRoundTrip(t *testing.T) {
	database := opsTestDB(t)

	saved, err := SavePersonalProfile(database, PersonalProfileInput{
		DisplayName: "  林一  ",
		Headline:    "用数据讲城市商业的独立作者",
		Audience:    "关注街区与小店经营的 25–40 岁读者",
		Topics:      []string{"城市商业", "  ", "城市商业", "独立书店"},
		Tone:        "克制、具体、少形容词",
		Bio:         "写了三年老街区观察，习惯先算账再下判断。",
		Source:      "manual",
	})
	if err != nil {
		t.Fatalf("save profile: %v", err)
	}
	if saved.DisplayName != "林一" {
		t.Fatalf("displayName = %q", saved.DisplayName)
	}
	// 主题去重后保留顺序，空串丢掉。
	if len(saved.Topics) != 2 || saved.Topics[0] != "城市商业" || saved.Topics[1] != "独立书店" {
		t.Fatalf("topics = %#v", saved.Topics)
	}

	loaded, err := GetPersonalProfile(database)
	if err != nil {
		t.Fatalf("get profile: %v", err)
	}
	if loaded.Bio != "写了三年老街区观察，习惯先算账再下判断。" || loaded.Tone != "克制、具体、少形容词" {
		t.Fatalf("round trip mismatch: %+v", loaded)
	}
}

func TestPersonalProfileKeepsSingleRow(t *testing.T) {
	database := opsTestDB(t)

	first, err := SavePersonalProfile(database, PersonalProfileInput{DisplayName: "甲", Source: "manual"})
	if err != nil {
		t.Fatalf("first save: %v", err)
	}
	second, err := SavePersonalProfile(database, PersonalProfileInput{DisplayName: "乙", Source: "manual"})
	if err != nil {
		t.Fatalf("second save: %v", err)
	}
	if second.DisplayName != "乙" {
		t.Fatalf("displayName after update = %q", second.DisplayName)
	}
	if !second.CreatedAt.Equal(first.CreatedAt) {
		t.Fatalf("createdAt changed: %v -> %v", first.CreatedAt, second.CreatedAt)
	}

	var count int64
	if err := database.Table("PersonalProfile").Count(&count).Error; err != nil {
		t.Fatalf("count rows: %v", err)
	}
	// 单行表：多行会让「哪一行生效」变成需要额外规则回答的问题。
	if count != 1 {
		t.Fatalf("rows = %d, want 1", count)
	}
}

func TestPersonalProfileKeepsGenerationRecord(t *testing.T) {
	database := opsTestDB(t)

	generatedAt := "2026-10-21T10:00:00+08:00"
	created, err := SavePersonalProfile(database, PersonalProfileInput{
		DisplayName: "林一",
		Bio:         "由文章生成的自述",
		Source:      "articles",
		GeneratedAt: generatedAt,
		SourceMeta:  map[string]any{"articleCount": float64(6), "titles": []any{"甲", "乙"}},
	})
	if err != nil {
		t.Fatalf("save generated profile: %v", err)
	}
	if created.GeneratedAt == "" {
		t.Fatal("generatedAt not stored")
	}

	// 手工改一个字段：生成时间与依据都要留着，否则改个错别字就会把
	// 「上次生成于…、读了哪几篇」抹掉。
	updated, err := SavePersonalProfile(database, PersonalProfileInput{
		DisplayName: "林一（改）",
		Bio:         "由文章生成的自述，手工补了一句",
		Source:      "manual",
	})
	if err != nil {
		t.Fatalf("manual save: %v", err)
	}
	if updated.GeneratedAt != created.GeneratedAt {
		t.Fatalf("generatedAt lost: %q -> %q", created.GeneratedAt, updated.GeneratedAt)
	}
	if updated.SourceMeta == nil || updated.SourceMeta["articleCount"] == nil {
		t.Fatalf("sourceMeta lost: %+v", updated.SourceMeta)
	}
	if updated.Source != "manual" {
		t.Fatalf("source = %q", updated.Source)
	}
}

func TestPersonalProfileRejectsBadGeneratedAt(t *testing.T) {
	database := opsTestDB(t)
	if _, err := SavePersonalProfile(database, PersonalProfileInput{
		DisplayName: "林一",
		GeneratedAt: "2026-10-21 10:00",
	}); err == nil || !strings.Contains(err.Error(), "生成时间") {
		t.Fatalf("err = %v", err)
	}
}

func TestPersonalProfileNormalizesInput(t *testing.T) {
	database := opsTestDB(t)

	topics := make([]string, 0, 20)
	for index := 0; index < 20; index += 1 {
		topics = append(topics, strings.Repeat("题", 60))
	}
	saved, err := SavePersonalProfile(database, PersonalProfileInput{
		DisplayName: strings.Repeat("名", 200),
		Topics:      topics,
		Source:      "whatever",
	})
	if err != nil {
		t.Fatalf("save profile: %v", err)
	}

	if len([]rune(saved.DisplayName)) != ProfileNameChars {
		t.Fatalf("displayName runes = %d, want %d", len([]rune(saved.DisplayName)), ProfileNameChars)
	}
	// 全部是同一串字符，去重后只剩一个；上限 12 条只是兜底。
	if len(saved.Topics) != 1 {
		t.Fatalf("topics = %d, want 1 after dedupe", len(saved.Topics))
	}
	if len([]rune(saved.Topics[0])) != ProfileTopicChars {
		t.Fatalf("topic runes = %d, want %d", len([]rune(saved.Topics[0])), ProfileTopicChars)
	}
	if saved.Source != "manual" {
		t.Fatalf("unknown source should fall back to manual, got %q", saved.Source)
	}
}
