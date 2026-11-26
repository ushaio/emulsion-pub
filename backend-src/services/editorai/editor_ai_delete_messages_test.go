package editorai

import (
	"path/filepath"
	"testing"

	"mo-gallery-desktop/db"
)

// 「编辑并重发」的底座：改掉某一条用户消息之后，它后面的回答与更晚的轮次必须一起消失，
// 否则下一轮模型会同时看到改过的问题和原来那个问题的答案。这里只验后端截断的边界。
func TestDeleteMessagesFromTruncatesTailIncludingBoundary(t *testing.T) {
	database, err := db.OpenLocalAI(filepath.Join(t.TempDir(), "editor-ai.db"))
	if err != nil {
		t.Fatalf("open local AI database: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, err := database.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	service := &EditorAiService{database: database}

	conversation, err := service.CreateConversation("", EditorAiConversationCreateInput{ScopeID: "test"})
	if err != nil {
		t.Fatalf("create conversation: %v", err)
	}
	appendMessage := func(role, content string) *EditorAiMessageDTO {
		t.Helper()
		message, err := service.AppendMessage("", EditorAiMessageAppendInput{
			ConversationID: conversation.ID,
			Role:           role,
			Content:        content,
		})
		if err != nil {
			t.Fatalf("append %s message: %v", role, err)
		}
		return message
	}

	question := appendMessage("user", "第一问")
	appendMessage("assistant", "第一答")
	appendMessage("user", "第二问")
	appendMessage("assistant", "第二答")

	deleted, err := service.DeleteMessagesFrom("", conversation.ID, question.ID)
	if err != nil {
		t.Fatalf("DeleteMessagesFrom: %v", err)
	}
	// 含边界那条本身：第一问、第一答、第二问、第二答，一共四条。
	if deleted != 4 {
		t.Fatalf("deleted = %d, want 4", deleted)
	}

	remaining, err := service.GetConversation("", conversation.ID)
	if err != nil {
		t.Fatalf("GetConversation: %v", err)
	}
	if len(remaining.Messages) != 0 {
		t.Fatalf("remaining messages = %d, want 0", len(remaining.Messages))
	}

	// 只截后半段：从第一答开始删，第一问必须留着。
	second := appendMessage("user", "再问一次")
	appendMessage("assistant", "再答一次")
	answer := appendMessage("assistant", "中间的回答")
	deleted, err = service.DeleteMessagesFrom("", conversation.ID, answer.ID)
	if err != nil {
		t.Fatalf("second DeleteMessagesFrom: %v", err)
	}
	if deleted != 1 {
		t.Fatalf("second deleted = %d, want 1", deleted)
	}
	remaining, err = service.GetConversation("", conversation.ID)
	if err != nil {
		t.Fatalf("GetConversation after second truncate: %v", err)
	}
	if len(remaining.Messages) != 2 || remaining.Messages[0].Content != "再问一次" || remaining.Messages[1].Content != "再答一次" {
		t.Fatalf("unexpected remaining messages: %+v", remaining.Messages)
	}
	if remaining.Messages[0].ID != second.ID {
		t.Fatalf("第一问的 id 变了: %s != %s", remaining.Messages[0].ID, second.ID)
	}
}
