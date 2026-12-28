package mcp

// 工具目录的结构测试。
//
// catalog.json 是模型可见的界面，所以这里守两类不能坏的性质：
//  1. 结构自洽：每个场景都有说明、工具名唯一且非空、schema 是顶层 object 的合法 JSON；
//  2. 与 Go 常量一一对应：代码里引用工具名走的是 DesktopMCPPageReadContext 这类常量，
//     常量集合与目录集合漂移，就会出现「代码调了目录里没有的工具」。
//
// 注意这里**不**比对整份目录快照。目录改动本身就是要 review 的 diff —— catalog.json
// 是纯文本，描述改动一目了然；再钉一份 40KB 的快照副本只会让每次有意修改都多一道
// 「重新生成黄金文件」的手续。

import (
	"encoding/json"
	"testing"
)

func TestCatalogInvariants(t *testing.T) {
	for _, scene := range []string{catalogSceneDesktop, catalogSceneZine, catalogSceneEditor, catalogSceneExtensions} {
		if catalogInstructions(scene) == "" {
			t.Fatalf("场景 %s 缺少场景说明", scene)
		}
		tools := catalogTools(scene)
		if len(tools) == 0 {
			t.Fatalf("场景 %s 的工具目录为空", scene)
		}
		seen := make(map[string]struct{}, len(tools))
		for _, tool := range tools {
			if tool.Name == "" {
				t.Fatalf("场景 %s 存在空工具名", scene)
			}
			if tool.Description == "" {
				t.Fatalf("场景 %s 工具 %s 缺少描述", scene, tool.Name)
			}
			if _, duplicated := seen[tool.Name]; duplicated {
				t.Fatalf("场景 %s 的工具名重复: %s", scene, tool.Name)
			}
			seen[tool.Name] = struct{}{}
			var schema map[string]any
			if err := json.Unmarshal(tool.InputSchema, &schema); err != nil {
				t.Fatalf("场景 %s 工具 %s 的 schema 不是合法 JSON: %v", scene, tool.Name, err)
			}
			if schema["type"] != "object" {
				t.Fatalf("场景 %s 工具 %s 的 schema 顶层 type = %v，want object", scene, tool.Name, schema["type"])
			}
		}
	}
}

func TestCatalogCoversToolNameConstants(t *testing.T) {
	cases := []struct {
		scene string
		names []string
	}{
		{catalogSceneDesktop, []string{
			DesktopMCPPageReadContext,
			DesktopMCPPageApplyEdit,
			DesktopMCPWebSearch,
			DesktopMCPDecide,
			DesktopMCPOpsReadRadar,
			DesktopMCPOpsAddLink,
			DesktopMCPPhotosContext,
			DesktopMCPArticleProposeDraft,
			DesktopMCPListArticles,
			DesktopMCPReadArticle,
			DesktopMCPReadConversation,
			DesktopMCPLibrarySearchAssets,
			DesktopMCPLibraryList,
			DesktopMCPCurrentDateTime,
			DesktopMCPRunCommand,
			DesktopMCPAskUserQuestion,
			DesktopMCPGenerateImage,
			DesktopMCPLibraryReadView,
			DesktopMCPLibraryUpdateView,
			DesktopMCPSocialListPlatforms,
			DesktopMCPSocialListAccounts,
			DesktopMCPSocialSaveAccount,
			DesktopMCPSocialDeleteAccount,
			DesktopMCPSocialLoginAccount,
		}},
		{catalogSceneZine, []string{
			ZineMCPReadSpread,
			ZineMCPOperationsGuide,
			ZineMCPSubmitOperations,
		}},
		{catalogSceneEditor, []string{
			EditorMCPEditorStatus,
			EditorMCPEditorOpenDocument,
			EditorMCPEditorGetState,
			EditorMCPEditorGetFormatState,
			EditorMCPEditorSetContent,
			EditorMCPEditorTypeText,
			EditorMCPEditorPressKey,
			EditorMCPEditorSetSelection,
			EditorMCPEditorApplyFormat,
			EditorMCPEditorListMetrics,
			EditorMCPDraftGet,
			EditorMCPDraftWaitSaved,
			EditorMCPDraftRestore,
			EditorMCPEditorCompareDraft,
		}},
		{catalogSceneExtensions, []string{
			ExtensionsMCPListAgentSkills,
			ExtensionsMCPReadAgentSkill,
		}},
	}
	for _, tc := range cases {
		catalogNames := make(map[string]struct{}, len(tc.names))
		for _, tool := range catalogTools(tc.scene) {
			catalogNames[tool.Name] = struct{}{}
		}
		for _, name := range tc.names {
			if _, ok := catalogNames[name]; !ok {
				t.Fatalf("场景 %s 的常量 %s 在 catalog.json 里没有对应工具", tc.scene, name)
			}
			delete(catalogNames, name)
		}
		if len(catalogNames) != 0 {
			t.Fatalf("场景 %s 的 catalog.json 有常量未覆盖的工具: %v", tc.scene, catalogNames)
		}
	}
}
