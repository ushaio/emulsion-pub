package editorai

import "testing"

// newTestCatalogSnapshot 用「provider → 模型键」建一份最小目录快照，
// 走真实的 indexModel，确保 byModelName 的两个桶（全名 / 去 vendor 基名）都填好。
func newTestCatalogSnapshot(providers map[string][]string) *modelCatalogSnapshot {
	snapshot := &modelCatalogSnapshot{
		providers:   make(map[string]*modelCatalogProviderData, len(providers)),
		providerIDs: make([]string, 0, len(providers)),
		byModelName: make(map[string][]modelCatalogIndexEntry),
		byHost:      make(map[string]string),
	}
	for providerID, models := range providers {
		data := &modelCatalogProviderData{models: make(map[string]ModelCatalogSpec, len(models))}
		snapshot.providers[providerID] = data
		snapshot.providerIDs = append(snapshot.providerIDs, providerID)
		for _, modelID := range models {
			data.models[modelID] = ModelCatalogSpec{CatalogModelID: modelID, ProviderID: providerID}
			snapshot.indexModel(providerID, modelID)
		}
	}
	return snapshot
}

func TestModelCatalogNameCandidatesStripsVendorAndRoutePrefixes(t *testing.T) {
	cases := []struct {
		name string
		want []string
	}{
		{
			// 厂商原名：第一个候选就是它自己，后面那些是兜底，不会先命中。
			name: "deepseek-v4-1-flash",
			want: []string{"deepseek-v4-1-flash", "v4-1-flash", "1-flash", "flash"},
		},
		{
			// vendor/ 前缀：先原样、再去 `/` 前段。
			name: "chickener-x0-2-gemini/gemini-3.8-flash",
			want: []string{"chickener-x0-2-gemini/gemini-3.8-flash", "gemini-3.8-flash", "3.8-flash", "flash"},
		},
		{
			// 路由前缀：`group/` 之后还要剥 `router-`。
			name: "group/router-deepseek-v4-1-flash",
			want: []string{
				"group/router-deepseek-v4-1-flash",
				"router-deepseek-v4-1-flash",
				"deepseek-v4-1-flash",
				"v4-1-flash",
				"1-flash",
			},
		},
		{name: "  spaced-model  ", want: []string{"spaced-model", "model"}},
		{name: "", want: nil},
	}

	for _, testCase := range cases {
		got := modelCatalogNameCandidates(testCase.name)
		if len(got) != len(testCase.want) {
			t.Fatalf("candidates(%q) = %v, 期望 %v", testCase.name, got, testCase.want)
		}
		for i := range got {
			if got[i] != testCase.want[i] {
				t.Fatalf("candidates(%q)[%d] = %q, 期望 %q（完整结果 %v）", testCase.name, i, got[i], testCase.want[i], got)
			}
		}
	}
}

func TestModelCatalogLookupMatchesRoutePrefixedModelName(t *testing.T) {
	snapshot := newTestCatalogSnapshot(map[string][]string{
		"deepseek": {"deepseek/deepseek-v4-1-flash", "deepseek-v4-1-pro"},
	})

	// 中转站把路由写进了模型名：`group/` 与 `router-` 都得剥掉才对得上目录。
	result := snapshot.lookup(ModelCatalogLookupInput{ModelName: "group/router-deepseek-v4-1-flash"})
	if !result.Found || result.Spec == nil {
		t.Fatalf("route 前缀模型名没有匹配到目录: %+v", result)
	}
	if result.Spec.CatalogModelID != "deepseek/deepseek-v4-1-flash" {
		t.Fatalf("匹配到 %q，期望 deepseek/deepseek-v4-1-flash", result.Spec.CatalogModelID)
	}
	if result.MatchedBy != "global" {
		t.Fatalf("MatchedBy = %q，期望 global", result.MatchedBy)
	}

	// 正常名字仍然精确命中，不受路由剥离影响。
	plain := snapshot.lookup(ModelCatalogLookupInput{ModelName: "deepseek-v4-1-pro"})
	if !plain.Found || plain.Spec == nil || plain.Spec.CatalogModelID != "deepseek-v4-1-pro" {
		t.Fatalf("普通模型名匹配异常: %+v", plain)
	}

	// vendor/ 形态（模型自带前缀）同样要能命中。
	nested := snapshot.lookup(ModelCatalogLookupInput{ModelName: "chickener-x0-2-gemini/gemini-3.8-flash"})
	if nested.Found {
		t.Fatalf("目录里没有该模型，不应匹配: %+v", nested)
	}
}
