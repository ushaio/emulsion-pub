package editorai

import (
	"testing"
)

// TestConversationAgentKind 覆盖「会话是哪种 Agent 跑的」这一列的写入、清空与回读。
// 绑定本身由前端在第一轮发送时发起，Go 侧只负责把种类归一后如实落库，
// 因此这里也按同样的口径断言：存进去什么，读出来就是什么。
func TestConversationAgentKind(t *testing.T) {
	service := newLibraryTestService(t)

	created, err := service.CreateConversation("", EditorAiConversationCreateInput{
		ScopeID:   "ai-assistant",
		AgentKind: "  ClaudeCode  ",
	})
	if err != nil {
		t.Fatalf("create conversation: %v", err)
	}
	if created.AgentKind != AiAgentKindClaudeCode {
		t.Fatalf("创建时应把来源归一成 claude-code，得到 %q", created.AgentKind)
	}

	empty := ""
	cleared, err := service.UpdateConversation("", created.ID, EditorAiConversationUpdateInput{AgentKind: &empty})
	if err != nil {
		t.Fatalf("clear conversation agent kind: %v", err)
	}
	if cleared.AgentKind != "" {
		t.Fatalf("显式传空串应清掉记录，得到 %q", cleared.AgentKind)
	}

	mastra := "mastra"
	if _, err := service.UpdateConversation("", created.ID, EditorAiConversationUpdateInput{AgentKind: &mastra}); err != nil {
		t.Fatalf("update conversation agent kind: %v", err)
	}

	got, err := service.GetConversation("", created.ID)
	if err != nil {
		t.Fatalf("get conversation: %v", err)
	}
	if got.AgentKind != AiAgentKindMastra {
		t.Fatalf("读取时应带回 Agent 种类，得到 %q", got.AgentKind)
	}

	listed, err := service.ListConversations("", "ai-assistant")
	if err != nil {
		t.Fatalf("list conversations: %v", err)
	}
	if len(listed) != 1 || listed[0].AgentKind != AiAgentKindMastra {
		t.Fatalf("列表里也应带 Agent 种类，得到 %#v", listed)
	}
}
