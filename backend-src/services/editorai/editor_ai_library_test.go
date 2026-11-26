package editorai

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"mo-gallery-desktop/db"
)

// newLibraryTestService 起一个只属于本用例的本地 AI 库，并把 db.AiDB 指向它 ——
// 与 editor-ai-input-image_test.go 同一套做法（迁移会一并跑到最新版本）。
func newLibraryTestService(t *testing.T) *EditorAiService {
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
	return &EditorAiService{database: database}
}

func TestAiLibraryDefaultTextTitles(t *testing.T) {
	service := newLibraryTestService(t)
	create := func(scope, kind, title string) *AiLibraryItemDTO {
		t.Helper()
		url := ""
		if kind == AiLibraryKindImage {
			url = "https://example.com/image.png"
		}
		item, err := service.CreateLibraryItem("", scope, AiLibraryItemCreateInput{
			Kind: kind, Title: title, Text: "正文完整保留，不参与默认标题生成。", URL: url,
		})
		if err != nil {
			t.Fatal(err)
		}
		return item
	}
	create("ai-assistant", AiLibraryKindImage, "文本99")
	custom := create("ai-assistant", AiLibraryKindText, "自定义标题")
	if custom.Title != "自定义标题" {
		t.Fatalf("custom title changed: %q", custom.Title)
	}
	first := create("ai-assistant", AiLibraryKindText, "")
	second := create("ai-assistant", AiLibraryKindText, "")
	third := create("ai-assistant", AiLibraryKindText, "")
	if first.Title != "文本1" || second.Title != "文本2" || third.Title != "文本3" {
		t.Fatalf("unexpected numbering: %q, %q, %q", first.Title, second.Title, third.Title)
	}
	if err := service.DeleteLibraryItem("", second.ID); err != nil {
		t.Fatal(err)
	}
	service = &EditorAiService{database: service.database}
	fourth := create("ai-assistant", AiLibraryKindText, "")
	if fourth.Title != "文本4" || fourth.Text != "正文完整保留，不参与默认标题生成。" {
		t.Fatalf("unexpected item after reload: %+v", fourth)
	}
	otherScope := create("other-scope", AiLibraryKindText, "")
	if otherScope.Title != "文本1" {
		t.Fatalf("scope should number independently: %q", otherScope.Title)
	}
	items, err := service.ListLibraryItems("", "ai-assistant", "", AiLibraryKindText, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if item.ID == fourth.ID && item.Title == "文本4" {
			return
		}
	}
	t.Fatal("numbered title was not persisted")
}

func TestAiLibraryManualTextLifecycle(t *testing.T) {
	service := newLibraryTestService(t)

	created, err := service.CreateLibraryItem("", "ai-assistant", AiLibraryItemCreateInput{
		Workspace: AiWorkspaceLibrary,
		Kind:      AiLibraryKindText,
		Title:     "  摘录  ",
		Text:      "  第一段摘录  ",
	})
	if err != nil {
		t.Fatalf("create library item: %v", err)
	}
	if created.Text != "第一段摘录" {
		t.Fatalf("剪藏的正文应该掐掉首尾空白，得到 %q", created.Text)
	}
	if created.Title != "摘录" {
		t.Fatalf("标题应该掐掉首尾空白，得到 %q", created.Title)
	}
	if created.Source != AiLibrarySourceManual {
		t.Fatalf("手动收的素材 source 应该是 manual，得到 %q", created.Source)
	}

	// 未知类型 / 空文本 / 空图片地址 / 未知工作区都要挡住，不能悄悄写进库里。
	if _, err := service.CreateLibraryItem("", "ai-assistant", AiLibraryItemCreateInput{Kind: "video", Text: "x"}); err == nil {
		t.Fatal("未知素材类型应该报错")
	}
	if _, err := service.CreateLibraryItem("", "ai-assistant", AiLibraryItemCreateInput{Kind: AiLibraryKindText, Text: "   "}); err == nil {
		t.Fatal("空文本应该报错")
	}
	if _, err := service.CreateLibraryItem("", "ai-assistant", AiLibraryItemCreateInput{Kind: AiLibraryKindImage}); err == nil {
		t.Fatal("空图片地址应该报错")
	}
	if _, err := service.CreateLibraryItem("", "ai-assistant", AiLibraryItemCreateInput{Kind: AiLibraryKindText, Text: "x", Workspace: "unknown"}); err == nil {
		t.Fatal("未知工作区应该报错")
	}

	items, err := service.ListLibraryItems("", "ai-assistant", "", "", 0, 50)
	if err != nil {
		t.Fatalf("list library items: %v", err)
	}
	if len(items) != 1 || items[0].ID != created.ID {
		t.Fatalf("want the created item, got %+v", items)
	}
	// 按工作区筛：这条挂在资源库下，文章区那一栏不该看到它。
	other, err := service.ListLibraryItems("", "ai-assistant", AiWorkspaceArticle, "", 0, 50)
	if err != nil {
		t.Fatalf("list by workspace: %v", err)
	}
	if len(other) != 0 {
		t.Fatalf("文章区不该看到资源库的素材，得到 %d 条", len(other))
	}

	// 按类型筛：文本素材不会被「只看图片」捞出来。
	images, err := service.ListLibraryItems("", "ai-assistant", "", AiLibraryKindImage, 0, 50)
	if err != nil {
		t.Fatalf("list by kind: %v", err)
	}
	if len(images) != 0 {
		t.Fatalf("只看图片时不该有文本素材，得到 %d 条", len(images))
	}

	if _, err := service.PinLibraryItem("", created.ID, true); err != nil {
		t.Fatalf("pin library item: %v", err)
	}
	if err := service.DeleteLibraryItem("", created.ID); err != nil {
		t.Fatalf("delete library item: %v", err)
	}
	if err := service.DeleteLibraryItem("", created.ID); err == nil {
		t.Fatal("删第二次应该报「素材不存在」")
	}
	empty, err := service.ListLibraryItems("", "ai-assistant", "", "", 0, 50)
	if err != nil {
		t.Fatalf("list after delete: %v", err)
	}
	if len(empty) != 0 {
		t.Fatalf("want empty library, got %+v", empty)
	}
}

func TestAiLibraryRenamePersistsOnlyTitle(t *testing.T) {
	service := newLibraryTestService(t)
	created, err := service.CreateLibraryItem("", "ai-assistant", AiLibraryItemCreateInput{
		Workspace: AiWorkspaceLibrary,
		Kind:      AiLibraryKindText,
		Title:     "旧标题",
		Text:      "天苍苍，野茫茫，风吹草低见牛羊",
	})
	if err != nil {
		t.Fatal(err)
	}
	pinned, err := service.PinLibraryItem("", created.ID, true)
	if err != nil {
		t.Fatal(err)
	}
	savedTitle, err := service.RenameLibraryItem("", created.ID, "  敕勒歌\n 草原  ")
	if err != nil || savedTitle != "敕勒歌 草原" {
		t.Fatalf("rename: title=%q err=%v", savedTitle, err)
	}
	items, err := service.ListLibraryItems("", "ai-assistant", "", "", 0, 50)
	if err != nil || len(items) != 1 {
		t.Fatalf("read renamed item: %+v, %v", items, err)
	}
	want := *pinned
	want.Title = savedTitle
	if items[0] != want {
		t.Fatalf("rename changed more than title: got %+v, want %+v", items[0], want)
	}
	for _, input := range []struct{ id, title string }{
		{"", "标题"}, {"missing", "标题"}, {created.ID, " \n "}, {created.ID, strings.Repeat("草", 121)},
	} {
		if _, err := service.RenameLibraryItem("", input.id, input.title); err == nil {
			t.Errorf("expected rename error for %+v", input)
		}
	}
	items, err = service.ListLibraryItems("", "ai-assistant", "", "", 0, 50)
	if err != nil || len(items) != 1 || items[0] != want {
		t.Fatalf("invalid rename modified stored item: %+v, %v", items, err)
	}
}

func TestAiLibraryAutoCollectsAssistantMessageImagesOnce(t *testing.T) {
	service := newLibraryTestService(t)

	conversation := db.AiConversation{ID: "c1", ScopeID: "ai-assistant", Workspace: AiWorkspaceLibrary, WorkspaceTarget: "photos", Title: strPtr("封面实验")}
	if err := db.AiDB.Create(&conversation).Error; err != nil {
		t.Fatalf("seed conversation: %v", err)
	}
	message := db.AiMessage{ID: "m1", ConversationID: "c1", Role: "assistant", Status: "streaming"}
	if err := db.AiDB.Create(&message).Error; err != nil {
		t.Fatalf("seed message: %v", err)
	}
	// 两种写法都要认：字符串引用与带 photoId 的对象引用（生成图片写的就是对象）。
	metadata := json.RawMessage(`{"images":["http://127.0.0.1:52009/ai/input-image/abc",{"url":"http://127.0.0.1:52009/ai/input-image/def","photoId":"p1"}]}`)

	for attempt := 0; attempt < 2; attempt++ {
		if _, err := service.FinishMessage("", EditorAiMessageFinishInput{
			MessageID: "m1",
			Status:    "completed",
			Content:   "画好了",
			Model:     "m1-model",
			Metadata:  metadata,
		}); err != nil {
			t.Fatalf("finish message (attempt %d): %v", attempt, err)
		}
	}

	items, err := service.ListLibraryItems("", "ai-assistant", AiWorkspaceLibrary, AiLibraryKindImage, 0, 50)
	if err != nil {
		t.Fatalf("list library items: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("同一张图只该收一次，want 2 collected images, got %d (%+v)", len(items), items)
	}
	for _, item := range items {
		if item.Source != AiLibrarySourceAuto {
			t.Errorf("自动收集的素材 source 应该是 auto，得到 %q", item.Source)
		}
		if item.Workspace != AiWorkspaceLibrary || item.WorkspaceTarget != "photos" {
			t.Errorf("素材应该记下收集当时的工作区与落点，得到 %q / %q", item.Workspace, item.WorkspaceTarget)
		}
		if item.ConversationID != "c1" || item.MessageID != "m1" {
			t.Errorf("素材应该指回来源对话与消息，得到 %q / %q", item.ConversationID, item.MessageID)
		}
		if !strings.Contains(item.Title, "封面实验") {
			t.Errorf("素材标题应该带上来源对话名，得到 %q", item.Title)
		}
	}

	// 用户自己贴上来的图是输入、不是对话的产物，不该被收。
	userMessage := db.AiMessage{ID: "m2", ConversationID: "c1", Role: "user", Status: "streaming"}
	if err := db.AiDB.Create(&userMessage).Error; err != nil {
		t.Fatalf("seed user message: %v", err)
	}
	if _, err := service.FinishMessage("", EditorAiMessageFinishInput{MessageID: "m2", Status: "completed", Content: "看图", Metadata: metadata}); err != nil {
		t.Fatalf("finish user message: %v", err)
	}
	after, err := service.ListLibraryItems("", "ai-assistant", "", "", 0, 50)
	if err != nil {
		t.Fatalf("list after user message: %v", err)
	}
	if len(after) != 2 {
		t.Fatalf("用户消息不该收集素材（仍是 2 条），得到 %d", len(after))
	}
}
