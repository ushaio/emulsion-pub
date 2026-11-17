package editorai

// 阿里百炼（DashScope）图像协议适配。
//
// 百炼与「兼容 OpenAI」的差别集中在改图：
//   - 千问图像（qwen-image 系列）在兼容模式下把文生图与图生图合并在
//     POST {BaseURL}/images/generations，靠 image 字段区分，没有 /images/edits，
//     也不接受 mask；尺寸只能取它自己那几档（1328x1328 等），所以这里按档位换算。
//   - 局部重绘必须走万相图像编辑的异步接口
//     POST {host}/api/v1/services/aigc/image2image/image-synthesis
//     （必须带 X-DashScope-Async: enable，提交后轮询 GET {host}/api/v1/tasks/{task_id}），
//     输出尺寸跟随底图，因此这条路径不发送尺寸。
//
// 另一处差别是蒙版极性：本地（OpenAI 兼容）用「透明 = 要重绘」，百炼用
// 「白色 = 要重绘」，因此这里会先把蒙版反相再发出去。

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"strings"
	"time"

	"mo-gallery-desktop/config"
)

// dashScopeImageSynthesisPath 是万相图像编辑（含局部重绘）的异步提交路径。
const dashScopeImageSynthesisPath = "/api/v1/services/aigc/image2image/image-synthesis"

// dashScopeTaskPathPrefix 是异步任务查询路径前缀。
const dashScopeTaskPathPrefix = "/api/v1/tasks/"

// dashScopeMaskEditFunction 是万相 imageedit 的局部重绘指令。
const dashScopeMaskEditFunction = "description_edit_with_mask"

// 异步任务轮询节奏与总超时：万相图像编辑通常十几秒返回，给到 5 分钟与生图请求一致。
const (
	dashScopeTaskPollInterval = 2 * time.Second
	dashScopeTaskTimeout      = 5 * time.Minute
)

// dashScopeMaskEditModelHint 是给用户的模型建议：百炼侧只有万相图像编辑系列接受蒙版。
const dashScopeMaskEditModelHint = "wanx2.1-imageedit"

// dashScopeSupportsMaskEdit 判断某个百炼模型能否跑「蒙版局部重绘」。
//
// 百炼把生成与编辑分在两个协议上：万相图像编辑系列（wanx2.1-imageedit 一类，名称里带
// imageedit，旧版的局部重绘模型带 painting）走 image2image 图像编辑的异步接口，吃 mask；
// 千问图像（qwen-image-2.1-pro 等）把文生图 / 图生图合并在兼容模式的同步接口上，既不吃
// mask、也不支持异步调用 —— 把它选进局部重绘，上游只会回一句
// 403 AccessDenied「current user api does not support asynchronous calls」，与「密钥没权限」
// 长得几乎一样，用户根本看不出是模型选错了。所以这里按模型名把「支持蒙版」的那一族认出来，
// 提交前就拦住并给出可执行的建议。
func dashScopeSupportsMaskEdit(model string) bool {
	name := strings.ToLower(strings.TrimSpace(model))
	if name == "" {
		return false
	}
	return strings.Contains(name, "imageedit") || strings.Contains(name, "painting")
}

// generateImageDashScope 是百炼分支入口：文生图 / 图生图走兼容模式，局部重绘走异步任务。
// 签名与 editor-ai-image.go 的 imageGenerationProviders 登记表一致（普通函数、不带接收者）。
func generateImageDashScope(provider config.AIProviderConfig, prompt, model, size string, sourceImages []string, mask string, onStatus func(string)) ([]byte, string, string, error) {
	if mask != "" {
		return editImageDashScope(provider, prompt, model, sourceImages, mask, onStatus)
	}

	body := map[string]interface{}{
		"model":  model,
		"prompt": prompt,
		"n":      1,
	}
	// 千问图像只支持固定几档尺寸，换算过去；其他模型交给服务端默认值，避免尺寸不被支持而报错。
	if dashSize := dashScopeSizeForModel(model, size); dashSize != "" {
		body["size"] = dashSize
	}
	switch len(sourceImages) {
	case 0:
		// 文生图
	case 1:
		body["image"] = sourceImages[0]
	default:
		body["image"] = sourceImages
	}

	payload, err := json.Marshal(body)
	if err != nil {
		return nil, "", "", err
	}
	upstreamURL := strings.TrimRight(provider.BaseURL, "/") + "/images/generations"
	req, err := http.NewRequest("POST", upstreamURL, bytes.NewReader(payload))
	if err != nil {
		return nil, "", "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+provider.APIKey)
	return executeImageRequest(req)
}

// editImageDashScope 走万相图像编辑的异步接口完成局部重绘。
func editImageDashScope(provider config.AIProviderConfig, prompt, model string, sourceImages []string, mask string, onStatus func(string)) ([]byte, string, string, error) {
	// 先按能力拦一次：模型选错时上游的 403 与「密钥没权限」无法区分，这里直接讲清楚，
	// 也省掉一次注定失败、还要等异步任务的提交。
	if !dashScopeSupportsMaskEdit(model) {
		return nil, "", "", fmt.Errorf("百炼的蒙版局部重绘只能用万相图像编辑模型（如 %s）；当前模型 %s 走的是同步图像生成接口，不接受蒙版。请在「系统设置 → AI」里为该模型源添加一个图像编辑模型后再试。", dashScopeMaskEditModelHint, model)
	}
	if len(sourceImages) != 1 {
		return nil, "", "", errors.New("局部重绘需要且只需要一张参考图")
	}
	baseImage := strings.TrimSpace(sourceImages[0])
	if baseImage == "" {
		return nil, "", "", errors.New("局部重绘需要一张参考图")
	}

	maskData, maskMime, err := ReadImageInput(mask)
	if err != nil {
		return nil, "", "", fmt.Errorf("read mask: %w", err)
	}
	if maskMime != "image/png" {
		return nil, "", "", fmt.Errorf("蒙版必须是 PNG（透明区域为需要重绘的部分），当前为 %s", maskMime)
	}
	if len(maskData) > maxRepaintMaskBytes {
		return nil, "", "", fmt.Errorf("蒙版超过 %dMB，请减少涂抹范围", maxRepaintMaskBytes>>20)
	}
	invertedMask, err := invertRepaintMaskDataURL(maskData)
	if err != nil {
		return nil, "", "", err
	}

	host, err := dashScopeHost(provider.BaseURL)
	if err != nil {
		return nil, "", "", err
	}

	payload, err := json.Marshal(map[string]interface{}{
		"model": model,
		"input": map[string]interface{}{
			"function":       dashScopeMaskEditFunction,
			"prompt":         prompt,
			"base_image_url": baseImage,
			"mask_image_url": invertedMask,
		},
		"parameters": map[string]interface{}{"n": 1},
	})
	if err != nil {
		return nil, "", "", err
	}

	req, err := http.NewRequest("POST", host+dashScopeImageSynthesisPath, bytes.NewReader(payload))
	if err != nil {
		return nil, "", "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+provider.APIKey)
	req.Header.Set("X-DashScope-Async", "enable")

	taskID, err := submitDashScopeTask(req, model)
	if err != nil {
		return nil, "", "", err
	}
	if onStatus != nil {
		onStatus("正在重绘（百炼异步任务，通常需要十几秒）...")
	}

	imageURL, err := waitDashScopeTask(host, provider.APIKey, taskID)
	if err != nil {
		return nil, "", "", err
	}
	data, mimeType, err := DownloadImage(imageURL)
	if err != nil {
		return nil, "", "", err
	}
	return data, mimeType, "", nil
}

// dashScopeSizeForModel 把界面上的尺寸换算成千问图像认的那几档。
//
// 千问图像只接受它自己那几档（1328x1328 / 928x1664 / 1664x928），其他模型一律不发送
// 尺寸，交由服务端按模型默认值处理。
//
// 分隔符必须是 x 不能是 *：这条链路走的是兼容模式（POST {BaseURL}/images/generations），
// 该端点按 OpenAI 的写法校验这个字段，传 `1328*1328` 会被上游以 400 打回
// 「Field 'size' must use '<width>x<height>' with positive integers.」。
// 「宽*高」是百炼原生接口（image2image 那套）的写法，两边不能混用 —— 万相图像编辑的
// 异步请求不发尺寸，所以这里只服务兼容模式。
func dashScopeSizeForModel(model string, size string) string {
	if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(model)), "qwen-image") {
		return ""
	}
	switch size {
	case "1024x1792":
		return "928x1664"
	case "1792x1024":
		return "1664x928"
	default:
		return "1328x1328"
	}
}

// dashScopeHost 从兼容模式地址（…/compatible-mode/v1 或 …/v1）还原出百炼的主机前缀：
// 异步任务接口挂在 /api/v1/... 下，不在兼容模式路径里。
func dashScopeHost(baseURL string) (string, error) {
	host := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if host == "" {
		return "", errors.New("请先填写 API 地址")
	}
	for _, suffix := range []string{"/compatible-mode/v1", "/compatible-mode", "/api/v1", "/v1"} {
		if strings.HasSuffix(host, suffix) {
			host = strings.TrimSuffix(host, suffix)
			break
		}
	}
	if host == "" {
		return "", fmt.Errorf("无法从 API 地址 %s 推断百炼接入点", baseURL)
	}
	return host, nil
}

// submitDashScopeTask 提交异步任务并返回 task_id。model 只用于把失败响应翻成可读提示。
func submitDashScopeTask(req *http.Request, model string) (string, error) {
	resp, err := (&http.Client{Timeout: 2 * time.Minute}).Do(req)
	if err != nil {
		return "", fmt.Errorf("提交百炼异步任务失败: %w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024*1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", dashScopeEditAPIError(resp.StatusCode, body, model)
	}

	var payload struct {
		Output struct {
			TaskID     string `json:"task_id"`
			TaskStatus string `json:"task_status"`
		} `json:"output"`
		Code    string `json:"code"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return "", fmt.Errorf("解析百炼异步任务响应失败: %w", err)
	}
	if payload.Output.TaskID == "" {
		message := strings.TrimSpace(payload.Message)
		if message == "" {
			message = strings.TrimSpace(payload.Code)
		}
		if message == "" {
			message = string(body)
		}
		return "", fmt.Errorf("百炼图像编辑未返回任务号: %s", message)
	}
	return payload.Output.TaskID, nil
}

// dashScopeEditAPIError 把百炼图像编辑接口的非 2xx 响应翻成可读的中文提示。
//
// 上游 body 是一段 JSON（{"code":"AccessDenied","message":"…","request_id":"…"}），原样抛给
// 用户既看不懂、也指不出下一步该做什么；而这几类失败各有各的处理方式（换模型 / 查密钥 /
// 等一会儿），所以按状态码与关键信息分派，并始终把上游原文留在末尾便于排查。
func dashScopeEditAPIError(status int, body []byte, model string) error {
	raw := strings.TrimSpace(string(body))
	code, message := dashScopeErrorFields(body)
	detail := message
	if detail == "" {
		detail = code
	}
	if detail == "" {
		detail = raw
	}
	lower := strings.ToLower(detail)

	switch {
	case status == http.StatusForbidden && strings.Contains(lower, "asynchronous"):
		return fmt.Errorf("百炼不接受异步调用（403）：模型 %s 不支持蒙版局部重绘，请改用万相图像编辑模型（如 %s）。上游原文：%s", model, dashScopeMaskEditModelHint, detail)
	case status == http.StatusUnauthorized:
		return fmt.Errorf("百炼鉴权失败（401）：请检查 API Key 是否正确、是否已开通该模型。上游原文：%s", detail)
	case status == http.StatusForbidden:
		return fmt.Errorf("百炼拒绝访问（403）：请确认该账号已开通此模型、且模型名与接口匹配。上游原文：%s", detail)
	case status == http.StatusTooManyRequests:
		return fmt.Errorf("百炼限流（429）：请稍后重试。上游原文：%s", detail)
	case status >= 500:
		return fmt.Errorf("百炼服务异常（%d）：请稍后重试。上游原文：%s", status, detail)
	case strings.Contains(lower, "model") && (strings.Contains(lower, "not exist") || strings.Contains(lower, "not found") || strings.Contains(lower, "invalid") || strings.Contains(lower, "unsupported")):
		return fmt.Errorf("百炼模型不可用（%d）：请检查模型名是否拼对、是否已开通。上游原文：%s", status, detail)
	}
	return fmt.Errorf("百炼图像编辑 API 错误 (%d): %s", status, raw)
}

// dashScopeErrorFields 从百炼的错误 JSON 里取出 code / message；不是 JSON 时都返回空串。
func dashScopeErrorFields(body []byte) (string, string) {
	var payload struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return "", ""
	}
	return strings.TrimSpace(payload.Code), strings.TrimSpace(payload.Message)
}

// waitDashScopeTask 轮询异步任务直到成功，返回结果图地址。
func waitDashScopeTask(host string, apiKey string, taskID string) (string, error) {
	deadline := time.Now().Add(dashScopeTaskTimeout)
	client := &http.Client{Timeout: 30 * time.Second}
	taskURL := host + dashScopeTaskPathPrefix + taskID

	for {
		req, err := http.NewRequest("GET", taskURL, nil)
		if err != nil {
			return "", err
		}
		req.Header.Set("Authorization", "Bearer "+apiKey)

		resp, err := client.Do(req)
		if err != nil {
			return "", fmt.Errorf("查询百炼异步任务失败: %w", err)
		}
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, 1024*1024))
		resp.Body.Close()
		if readErr != nil {
			return "", fmt.Errorf("读取百炼异步任务响应失败: %w", readErr)
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return "", fmt.Errorf("百炼异步任务查询错误 (%d): %s", resp.StatusCode, string(body))
		}

		var payload struct {
			Output struct {
				TaskStatus string `json:"task_status"`
				Code       string `json:"code"`
				Message    string `json:"message"`
				Results    []struct {
					URL string `json:"url"`
				} `json:"results"`
			} `json:"output"`
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		if err := json.Unmarshal(body, &payload); err != nil {
			return "", fmt.Errorf("解析百炼异步任务响应失败: %w", err)
		}

		switch strings.ToUpper(strings.TrimSpace(payload.Output.TaskStatus)) {
		case "SUCCEEDED":
			for _, result := range payload.Output.Results {
				if url := strings.TrimSpace(result.URL); url != "" {
					return url, nil
				}
			}
			return "", errors.New("百炼图像编辑返回成功但没有结果图")
		case "FAILED", "CANCELED", "UNKNOWN":
			return "", fmt.Errorf("百炼图像编辑失败: %s", dashScopeTaskFailureMessage(payload.Output.Message, payload.Output.Code, payload.Message, payload.Code))
		}

		if time.Now().After(deadline) {
			return "", errors.New("百炼图像编辑超时，请稍后重试")
		}
		time.Sleep(dashScopeTaskPollInterval)
	}
}

// dashScopeTaskFailureMessage 取第一条非空的失败说明，全部为空时给一句兜底文案。
func dashScopeTaskFailureMessage(candidates ...string) string {
	for _, candidate := range candidates {
		if message := strings.TrimSpace(candidate); message != "" {
			return message
		}
	}
	return "上游未给出原因"
}

// invertRepaintMaskDataURL 把「透明 = 要重绘」的蒙版反相成百炼的「白色 = 要重绘」，
// 返回可直接放进 mask_image_url 的 PNG data URL。
func invertRepaintMaskDataURL(maskData []byte) (string, error) {
	source, err := png.Decode(bytes.NewReader(maskData))
	if err != nil {
		return "", fmt.Errorf("解析蒙版失败: %w", err)
	}
	bounds := source.Bounds()
	target := image.NewRGBA(bounds)
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			if _, _, _, alpha := source.At(x, y).RGBA(); alpha < 0x8000 {
				target.SetRGBA(x, y, color.RGBA{R: 255, G: 255, B: 255, A: 255})
				continue
			}
			target.SetRGBA(x, y, color.RGBA{A: 255})
		}
	}

	var encoded bytes.Buffer
	if err := png.Encode(&encoded, target); err != nil {
		return "", fmt.Errorf("生成百炼蒙版失败: %w", err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(encoded.Bytes()), nil
}
