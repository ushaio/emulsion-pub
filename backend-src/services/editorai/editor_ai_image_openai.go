package editorai

// 兼容 OpenAI API 的供应商实现（也是默认档：绝大多数第三方服务与自部署端点走这条）。
//
//   - 文生图：POST {baseURL}/images/generations，JSON {model, prompt, n, size}。
//   - 图生图 / 局部重绘：POST {baseURL}/images/edits，multipart —— 参考图放 image 字段
//     （多张时 image[]），蒙版放 mask 字段，采用「透明像素 = 要重绘」的约定。
//
// 响应统一交给 executeImageRequest 解析（{data:[...]}），因为这条约定本身就是 OpenAI 的，
// 百炼的兼容模式返回同一形状、也复用它（见 editor-ai-image.go）。

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"strings"

	"mo-gallery-desktop/config"
)

// generateImageOpenAI 是这一档的入口：有参考图就去改图，没有才文生图。
// 蒙版必须依附于恰好一张参考图，单独出现属于调用方拼错了入参，直接拦掉而不是硬发。
func generateImageOpenAI(provider config.AIProviderConfig, prompt string, model string, size string, sourceImages []string, mask string, onStatus func(string)) ([]byte, string, string, error) {
	if len(sourceImages) > 0 {
		return editImageOpenAI(provider, prompt, model, size, sourceImages, mask)
	}
	if mask != "" {
		return nil, "", "", errors.New("局部重绘需要且只需要一张参考图")
	}

	upstreamURL := strings.TrimRight(provider.BaseURL, "/") + "/images/generations"
	body, _ := json.Marshal(map[string]interface{}{
		"model":  model,
		"prompt": prompt,
		"n":      1,
		"size":   size,
	})
	req, err := http.NewRequest("POST", upstreamURL, bytes.NewReader(body))
	if err != nil {
		return nil, "", "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+provider.APIKey)

	return executeImageRequest(req)
}

// editImageOpenAI 走 multipart 的 /images/edits：参考图逐张作为文件字段，蒙版单独一个
// mask 字段。参考图最多 16 张（上游普遍的限制），超出直接报错，不浪费一次上传。
func editImageOpenAI(provider config.AIProviderConfig, prompt string, model string, size string, sourceImages []string, mask string) ([]byte, string, string, error) {
	if len(sourceImages) > 16 {
		return nil, "", "", errors.New("image edit supports at most 16 reference images")
	}
	if mask != "" && len(sourceImages) != 1 {
		return nil, "", "", errors.New("局部重绘需要且只需要一张参考图")
	}

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	if err := writer.WriteField("model", model); err != nil {
		return nil, "", "", err
	}
	if err := writer.WriteField("prompt", prompt); err != nil {
		return nil, "", "", err
	}
	if err := writer.WriteField("n", "1"); err != nil {
		return nil, "", "", err
	}
	if err := writer.WriteField("size", size); err != nil {
		return nil, "", "", err
	}

	fieldName := "image"
	if len(sourceImages) > 1 {
		fieldName = "image[]"
	}
	for index, source := range sourceImages {
		imageData, mimeType, err := ReadImageInput(source)
		if err != nil {
			return nil, "", "", fmt.Errorf("read reference image %d: %w", index+1, err)
		}
		if !isSupportedImageEditMime(mimeType) {
			return nil, "", "", fmt.Errorf("unsupported image edit type: %s", mimeType)
		}
		part, err := writer.CreateFormFile(fieldName, fmt.Sprintf("reference-%d%s", index+1, ExtensionForMime(mimeType)))
		if err != nil {
			return nil, "", "", err
		}
		if _, err := part.Write(imageData); err != nil {
			return nil, "", "", err
		}
	}
	if mask != "" {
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
		maskPart, err := writer.CreateFormFile("mask", "mask.png")
		if err != nil {
			return nil, "", "", err
		}
		if _, err := maskPart.Write(maskData); err != nil {
			return nil, "", "", err
		}
	}
	if err := writer.Close(); err != nil {
		return nil, "", "", err
	}

	upstreamURL := strings.TrimRight(provider.BaseURL, "/") + "/images/edits"
	req, err := http.NewRequest("POST", upstreamURL, &body)
	if err != nil {
		return nil, "", "", err
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+provider.APIKey)
	return executeImageRequest(req)
}

// isSupportedImageEditMime 是 /images/edits 能接受的参考图类型；蒙版另有更严的要求（必须
// 是 PNG，见 editImageOpenAI），因为只有带 alpha 的 PNG 才表达得了「哪块要重绘」。
func isSupportedImageEditMime(mimeType string) bool {
	switch strings.ToLower(mimeType) {
	case "image/png", "image/jpeg", "image/jpg", "image/webp":
		return true
	default:
		return false
	}
}
