package editorai

import (
	"path/filepath"
	"strings"
	"testing"

	"gorm.io/gorm"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/db"
)

// newEditImageTestService 起一个只属于本用例的本地 AI 库。
// 与 editor_ai_library_test.go 的 newLibraryTestService 同一套做法，区别是这里还要
// 拿到 db 句柄本身 —— 用例要断言「一条消息都没写进去」。
func newEditImageTestService(t *testing.T) (*EditorAiService, *gorm.DB) {
	t.Helper()
	database, err := db.OpenLocalAI(filepath.Join(t.TempDir(), "editor-ai.db"))
	if err != nil {
		t.Fatalf("open local AI database: %v", err)
	}
	previous := db.AiDB
	db.AiDB = database
	t.Cleanup(func() {
		db.AiDB = previous
		if sqlDB, err := database.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	return &EditorAiService{database: database, cfg: &config.Config{}}, database
}

// 空提示词要在**任何模型调用之前**就挡下来：这条链路不落会话，也就没有一条失败消息
// 能让用户回头看出「那次什么都没发生」。
func TestEditImageRejectsEmptyPrompt(t *testing.T) {
	service, _ := newEditImageTestService(t)

	_, err := service.EditImage(EditorImageEditInput{Prompt: "   "}, nil)
	if err == nil {
		t.Fatal("expected an error for an empty prompt")
	}
	if !strings.Contains(err.Error(), "提示词不能为空") {
		t.Fatalf("unexpected error: %v", err)
	}
}

// 局部重绘必须恰好一张参考图 —— 蒙版是按参考图的像素尺寸画的，张数不匹配时
// 上游会给出难懂的报错，不如在这里先说清楚。
func TestEditImageRejectsMaskWithoutSingleReference(t *testing.T) {
	service, _ := newEditImageTestService(t)

	cases := []struct {
		name   string
		images []string
	}{
		{name: "no reference", images: nil},
		{name: "two references", images: []string{"data:image/png;base64,AA==", "data:image/png;base64,BB=="}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := service.EditImage(EditorImageEditInput{
				Prompt: "把这面墙刷成绿色",
				Images: tc.images,
				Mask:   "data:image/png;base64,CC==",
			}, nil)
			if err == nil {
				t.Fatal("expected an error for a mask without exactly one reference")
			}
			if !strings.Contains(err.Error(), "局部重绘需要且只需要一张参考图") {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}
}

// 图像模型没配时要给出指向设置的报错，而不是一个空模型名打上去游。
func TestEditImageRequiresImageModel(t *testing.T) {
	service, _ := newEditImageTestService(t)

	_, err := service.EditImage(EditorImageEditInput{Prompt: "一只猫"}, nil)
	if err == nil {
		t.Fatal("expected an error when no image model is configured")
	}
	if !strings.Contains(err.Error(), "未配置默认图像模型") {
		t.Fatalf("unexpected error: %v", err)
	}
}

// 这条链路的**核心承诺**：不落会话。
//
// 任何一次调用（包括失败的那些）都不该在 AiConversation / AiMessage 里留下记录 ——
// 改一张素材不是一次对话。用「未配置图像模型」这个必定失败的入参跑一遍，然后数表。
func TestEditImageNeverPersistsConversationOrMessage(t *testing.T) {
	service, database := newEditImageTestService(t)

	for _, prompt := range []string{"把背景换成纯白", "改成水彩风格", "去掉背景"} {
		if _, err := service.EditImage(EditorImageEditInput{Prompt: prompt}, nil); err == nil {
			t.Fatal("expected the call to fail without an image model")
		}
	}

	var conversations int64
	if err := database.Model(&db.AiConversation{}).Count(&conversations).Error; err != nil {
		t.Fatalf("count conversations: %v", err)
	}
	if conversations != 0 {
		t.Fatalf("expected no conversations to be created, got %d", conversations)
	}

	var messages int64
	if err := database.Model(&db.AiMessage{}).Count(&messages).Error; err != nil {
		t.Fatalf("count messages: %v", err)
	}
	if messages != 0 {
		t.Fatalf("expected no messages to be created, got %d", messages)
	}
}

// 相册里这张新照片的名字要认得出是怎么来的：有标题用标题，没有就截提示词。
func TestImageEditPhotoTitle(t *testing.T) {
	if got := imageEditPhotoTitle("  落日  ", "ignored"); got != "落日" {
		t.Fatalf("expected the trimmed title, got %q", got)
	}
	got := imageEditPhotoTitle("", "把这张图变成水彩画风格")
	if !strings.HasPrefix(got, "AI 改图 - ") || !strings.Contains(got, "水彩") {
		t.Fatalf("expected a prompt-derived title, got %q", got)
	}
	// 超长标题按 rune 截断，不能把多字节汉字切坏。
	long := imageEditPhotoTitle("", strings.Repeat("风", 200))
	if len([]rune(long)) > 80 {
		t.Fatalf("expected the title to be capped at 80 runes, got %d", len([]rune(long)))
	}
}
