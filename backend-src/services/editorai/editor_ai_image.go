package editorai

// 生图 / 改图的「供应商协议层」：一种供应商类型一个文件，各自负责拼请求与解析响应。
//
//   - editor-ai-image-openai.go     兼容 OpenAI API：文生图 POST /images/generations，
//                                   带参考图或蒙版时走 multipart POST /images/edits。
//   - editor-ai-image-dashscope.go  阿里百炼：文生图 / 图生图留在兼容模式的
//                                   /images/generations（靠 image 字段区分），局部重绘走
//                                   万相图像编辑的异步任务（提交 + 轮询）。
//
// 本文件只放三样东西：按 config.AIProviderConfig.Type 分派、两家共用的辅助（读图、蒙版
// 上限、兼容模式那套响应解析），以及新增一类供应商时唯一要动的那张登记表。加一家的成本
// 就是：新写一个文件 + 在 imageGenerationProviders 里登记一行。
//
// 只影响生图 / 改图：对话模型两家都是 OpenAI 兼容，仍走 editor-ai.go 里那套。

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"mo-gallery-desktop/config"
)

// imageGenerationProvider 是各家实现的统一签名：拿到模型源配置与入参，自己决定打哪个端点、
// 怎么把响应读成图片，并在需要时通过 onStatus 回报进度（只有异步实现会用到）。
type imageGenerationProvider func(provider config.AIProviderConfig, prompt, model, size string, sourceImages []string, mask string, onStatus func(string)) ([]byte, string, string, error)

// imageGenerationProviders 是「供应商类型 → 实现」的登记表。只有协议不同的供应商才需要
// 登记；其余预置（openai-official / deepseek / zhipu / moonshot / siliconflow /
// volcengine / openrouter / ollama）都兼容 OpenAI，查不到时回落到兼容 OpenAI 的实现 ——
// 与 config.NormalizeAIProviderType 的兜底保持一致。
var imageGenerationProviders = map[string]imageGenerationProvider{
	config.AIProviderTypeOpenAI:    generateImageOpenAI,
	config.AIProviderTypeDashScope: generateImageDashScope,
}

// generateImage 是 handleImageGeneration 唯一的出图入口：按供应商类型选实现，再整包转交。
// 分派收在这一层，所以每种协议的细节都留在自己的文件里，调用方不必知道有几种类型。
func (s *EditorAiService) generateImage(provider config.AIProviderConfig, prompt string, model string, size string, sourceImages []string, mask string, onStatus func(string)) ([]byte, string, string, error) {
	generate := imageGenerationProviders[config.NormalizeAIProviderType(provider.Type)]
	if generate == nil {
		generate = generateImageOpenAI
	}
	return generate(provider, prompt, model, size, sourceImages, mask, onStatus)
}

// maxRepaintMaskBytes 是局部重绘蒙版的大小上限。OpenAI 兼容端点在 /images/edits 上普遍把
// mask 限制在 4MB，百炼那边也吃不下更大的图，超限会被上游直接拒绝，这里先在本地拦掉并给出
// 可读提示。两家共用同一档上限，所以放在共用文件里。
const maxRepaintMaskBytes = 4 << 20

// executeImageRequest 解析「兼容 OpenAI」形状的响应 {data:[{url|b64_json,revised_prompt}]}，
// 并把结果统一成（图片字节、MIME、revised_prompt）。百炼的文生图 / 图生图走的就是兼容模式，
// 返回的也是这一形状，因此两家都调用它；万相图像编辑的异步任务是另一套形状，那份解析留在
// 百炼自己的文件里（submitDashScopeTask / waitDashScopeTask）。
func executeImageRequest(req *http.Request) ([]byte, string, string, error) {
	resp, err := (&http.Client{Timeout: 5 * time.Minute}).Do(req)
	if err != nil {
		return nil, "", "", fmt.Errorf("image generation request failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 1024*1024))
		return nil, "", "", fmt.Errorf("image generation API error (%d): %s", resp.StatusCode, string(errBody))
	}

	var payload struct {
		Data []struct {
			URL           string `json:"url"`
			B64JSON       string `json:"b64_json"`
			RevisedPrompt string `json:"revised_prompt"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, "", "", fmt.Errorf("parse image generation response: %w", err)
	}
	if len(payload.Data) == 0 {
		return nil, "", "", errors.New("image generation response is empty")
	}
	item := payload.Data[0]
	if item.B64JSON != "" {
		encoded := strings.TrimSpace(item.B64JSON)
		if strings.HasPrefix(strings.ToLower(encoded), "data:image/") {
			if comma := strings.IndexByte(encoded, ','); comma >= 0 {
				encoded = encoded[comma+1:]
			}
		}
		data, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			return nil, "", "", fmt.Errorf("decode generated image: %w", err)
		}
		if len(data) == 0 || len(data) > 30*1024*1024 {
			return nil, "", "", errors.New("generated image is empty or exceeds 30MB")
		}
		mimeType := http.DetectContentType(data)
		if !IsAllowedImageMime(mimeType) {
			return nil, "", "", fmt.Errorf("unsupported generated image type: %s", mimeType)
		}
		return data, mimeType, item.RevisedPrompt, nil
	}
	if item.URL == "" {
		return nil, "", "", errors.New("image generation response is missing image data")
	}
	data, mimeType, err := DownloadImage(item.URL)
	if err != nil {
		return nil, "", "", err
	}
	return data, mimeType, item.RevisedPrompt, nil
}

// ReadImageInput 把 data URL 或 http(s) 地址读成字节与 MIME。参考图与蒙版两条路都要用它，
// 所以放在共用文件里；agent_runtime_service.go 取持久化图片时也复用同一个函数。
//
// 持久化图片的引用形如 http://127.0.0.1:<port>/ai/input-image/<id>，其中端口是「写入那一刻」
// 的随机端口，应用重启后已经失效。这里先把这类回环引用直接解析成本地数据库里的字节，不再
// 依赖那个写死的端口；解析不到时再退回真实的 HTTP 下载（例如测试里用 httptest 起的服务）。
func ReadImageInput(source string) ([]byte, string, error) {
	if strings.HasPrefix(source, "data:") {
		comma := strings.IndexByte(source, ',')
		if comma < 0 {
			return nil, "", errors.New("invalid image data URL")
		}
		header := source[len("data:"):comma]
		if !strings.HasSuffix(header, ";base64") {
			return nil, "", errors.New("image data URL must be base64 encoded")
		}
		mimeType := strings.TrimSuffix(header, ";base64")
		data, err := base64.StdEncoding.DecodeString(source[comma+1:])
		if err != nil {
			return nil, "", fmt.Errorf("decode image data URL: %w", err)
		}
		if len(data) == 0 || len(data) > 50*1024*1024 {
			return nil, "", errors.New("reference image is empty or exceeds 50MB")
		}
		return data, strings.ToLower(mimeType), nil
	}
	if id, ok := inputImageIDFromLoopbackURL(source); ok {
		if data, mimeType, err := ReadLoopbackInputImage(id); err == nil {
			return data, mimeType, nil
		}
	}
	return DownloadImage(source)
}
