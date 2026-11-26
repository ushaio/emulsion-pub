package agent

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/agent_runtime"
)

// mastraTestModel 是本轮实际使用的模型。带上 provider 前缀，因为错误文本里回显的就是
// 它（`provider:model`），用户在设置里按这一串找模型源。
const mastraTestModel = "local:gpt-vision"

// newMastraTestService 组一份「Mastra 后端 + 单个模型源」的最小配置。
//
// primaryModel 决定本轮模型；visionModels 里有它就等于设置页勾了「视觉理解」。nodePath /
// port 故意由调用方给：图片相关的用例在 Node / 代理检查之前就该有结果，所以它们留空。
func newMastraTestService(t *testing.T, primaryModel string, visionModels []string, nodePath string, port int) (*AgentRuntimeService, string) {
	t.Helper()
	articles := resolvedTempDir(t)
	configuration := config.AIConfig{
		DefaultModel: mastraTestModel,
		Providers: map[string]config.AIProviderConfig{
			"local": {
				BaseURL:      "http://127.0.0.1:1/v1",
				APIKey:       "local-test-key",
				Models:       []string{"gpt-vision", "gpt-text"},
				VisionModels: visionModels,
			},
		},
		Agents: []config.AIAgentProfile{{
			ID:           "mastra",
			Name:         "Mastra",
			Enabled:      true,
			Backend:      config.AIAgentBackendMastra,
			PrimaryModel: primaryModel,
			MaxSteps:     4,
		}},
	}
	service := NewAgentRuntimeService(t.TempDir(), nodePath, true, func() config.AIConfig { return configuration }, nil, func() string { return articles })
	service.SetHTTPPortGetter(func() int { return port })
	t.Cleanup(service.Close)
	return service, articles
}

// mastraPNG 是一张最小的「PNG」（只借它的魔数，不追求可解码）：图片校验只看 MIME 与
// 字节数，data: URL 又是 ReadImageInput 的纯内存分支，不需要资源库或 HTTP 服务。
func mastraPNG() []byte {
	return []byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x01, 0x02, 0x03}
}

// TestStreamAgentMastraRequiresVisionCapabilityForImages 覆盖契约的两面：带图时只认模型
// 的视觉标记（后端不设限），不带图时连这项都不查。
func TestStreamAgentMastraRequiresVisionCapabilityForImages(t *testing.T) {
	service, _ := newMastraTestService(t, "local:gpt-text", nil, "", 0)

	var events []agent_runtime.Event
	err := service.StreamAgent(context.Background(), "描述这张图", "mastra", "", "", "", "", []string{dataURLImage("image/png", mastraPNG())}, nil, func(event agent_runtime.Event) error {
		events = append(events, event)
		return nil
	})
	want := "所选模型「local:gpt-text」未标记视觉理解，不能处理图片；请在设置中为它开启视觉能力，或换用视觉模型"
	if err == nil || err.Error() != want {
		t.Fatalf("带图的非视觉模型 error = %v，want %q", err, want)
	}
	if len(events) != 0 {
		t.Fatalf("被拒的轮次不该先发出事件: %#v", events)
	}

	// 同一个模型、不带图：不能因为「没有视觉标记」被挡，只会在后面的 Node / 代理检查
	// 上失败（这个 service 两者都没配）。
	err = service.StreamAgent(context.Background(), "只聊文字", "mastra", "", "", "", "", nil, nil, func(agent_runtime.Event) error { return nil })
	if err == nil {
		t.Fatal("没有 Node / 代理端口时纯文本轮次也该失败")
	}
	if strings.Contains(err.Error(), "视觉理解") {
		t.Fatalf("纯文本轮次不该做视觉能力检查: %v", err)
	}
}

// TestStreamAgentMastraRejectsImagesOutsideLimits 覆盖三条上限与 MIME 白名单。四个用例都
// 直接命中图片校验，因此在 Node / 代理检查之前返回。
func TestStreamAgentMastraRejectsImagesOutsideLimits(t *testing.T) {
	service, _ := newMastraTestService(t, mastraTestModel, []string{"gpt-vision"}, "", 0)
	run := func(images []string) error {
		return service.StreamAgent(context.Background(), "看图", "mastra", "", "", "", "", images, nil, func(agent_runtime.Event) error { return nil })
	}

	t.Run("count", func(t *testing.T) {
		images := make([]string, mastraMaxImageCount+1)
		for index := range images {
			images[index] = dataURLImage("image/png", mastraPNG())
		}
		err := run(images)
		if err == nil || !strings.Contains(err.Error(), "超过 Mastra 单轮上限 8 张") {
			t.Fatalf("超过张数上限的 error = %v", err)
		}
	})

	t.Run("single", func(t *testing.T) {
		huge := make([]byte, mastraMaxImageBytes+1)
		err := run([]string{dataURLImage("image/png", huge)})
		if err == nil || !strings.Contains(err.Error(), "超过单张 10 MB 上限") {
			t.Fatalf("超过单张上限的 error = %v", err)
		}
	})

	t.Run("total", func(t *testing.T) {
		// 每张 7MB（各自在单张上限之内），三张合计 21MB 越过合计上限。
		chunk := make([]byte, 7*1024*1024)
		err := run([]string{dataURLImage("image/png", chunk), dataURLImage("image/png", chunk), dataURLImage("image/png", chunk)})
		if err == nil || !strings.Contains(err.Error(), "合计超过 20 MB 上限") {
			t.Fatalf("超过合计上限的 error = %v", err)
		}
	})

	t.Run("mime", func(t *testing.T) {
		err := run([]string{dataURLImage("image/bmp", []byte{0x42, 0x4D, 0x00, 0x00})})
		if err == nil || !strings.Contains(err.Error(), "「image/bmp」不受支持") {
			t.Fatalf("不支持的图片类型 error = %v", err)
		}
	})

	t.Run("blank references", func(t *testing.T) {
		// 全空引用等于没有图片：不查视觉能力，也不该拷出空图。这里用一个没有视觉标记
		// 的模型来证明「先过滤再判能力」的顺序。
		plainService, _ := newMastraTestService(t, "local:gpt-text", nil, "", 0)
		err := plainService.StreamAgent(context.Background(), "看图", "mastra", "", "", "", "", []string{"  ", ""}, nil, func(agent_runtime.Event) error { return nil })
		if err == nil || strings.Contains(err.Error(), "视觉理解") {
			t.Fatalf("全空图片引用应按纯文本轮次处理，实际 error = %v", err)
		}
	})
}

// mastraFakeRuntimeRoot 造一个「装好了」的运行时目录：解析器要求入口文件与
// node_modules 两处标记，测试里不需要真的能跑，只要能通过解析。
func mastraFakeRuntimeRoot(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	entry := filepath.Join(root, agent_runtime.MastraRuntimeEntryFile)
	if err := os.MkdirAll(filepath.Dir(entry), 0o700); err != nil {
		t.Fatalf("创建假运行时入口目录: %v", err)
	}
	if err := os.WriteFile(entry, []byte("// fake\n"), 0o600); err != nil {
		t.Fatalf("写入假运行时入口: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(root, agent_runtime.MastraRuntimeModulesDir), 0o700); err != nil {
		t.Fatalf("创建假依赖树: %v", err)
	}
	return root
}

// TestMastraFakeRuntimeRootIsResolvable 防止上面那个夹具与实际解析逻辑脱节：解析器认的
// 标记一旦变化，这个用例会先失败，而不是让端到端用例莫名其妙地报「运行时未安装」。
func TestMastraFakeRuntimeRootIsResolvable(t *testing.T) {
	root := mastraFakeRuntimeRoot(t)
	t.Setenv("MO_GALLERY_MASTRA_ROOT", root)
	if got := agent_runtime.ResolveMastraRuntimeRoot("", true); got != root {
		t.Fatalf("ResolveMastraRuntimeRoot = %q，want %q", got, root)
	}
}

// TestMastraImagesRejectsUnreadableReference 确保读取失败带上第几张图，且不吞错误。
func TestMastraImagesRejectsUnreadableReference(t *testing.T) {
	provider := config.AIProviderConfig{VisionModels: []string{"gpt-vision"}}
	_, err := mastraImages(mastraTestModel, provider, "gpt-vision", []string{"data:image/png;base64,@@not-base64@@"})
	if err == nil || !strings.Contains(err.Error(), "读取第 1 张图片失败") {
		t.Fatalf("错误 = %v", err)
	}
	if parts, err := mastraImages(mastraTestModel, provider, "gpt-vision", nil); err != nil || parts != nil {
		t.Fatalf("无图片时应返回 nil, nil；实际 %#v, %v", parts, err)
	}
	if _, err := mastraImages(mastraTestModel, provider, "gpt-vision", []string{" "}); err != nil {
		t.Fatalf("纯空白引用应按无图片处理: %v", err)
	}
}
