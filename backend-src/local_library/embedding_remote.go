package local_library

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"math"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/storage_plugins"
)

// 语义检索的第二个后端：把编码交给模型站的 HTTP 接口，而不是本机跑 ONNX。
//
// 它与 embedding@1 插件实现同一个 EmbeddingInferenceEngine，所以批处理、向量表、
// KNN、RRF 融合这些上层一行都不用改——切后端只换「去哪儿要向量」。
//
// 这里刻意不做归一化和截断：宿主在处理返回值时会统一截到目标维度再 L2 归一化
// (embeddingVectorForSpace)，两条后端走同一个收尾步骤，向量空间才不会因为换了后端
// 就悄悄换了含义。

// 支持的请求方言。同一个模型站可能同时提供多种，默认按 OpenAI 兼容格式发。
const (
	remoteEmbeddingProtocolOpenAI = "openai"
	remoteEmbeddingProtocolCohere = "cohere"
	remoteEmbeddingProtocolJina   = "jina"
)

const (
	// remoteEmbeddingCallTimeout 是单次 HTTP 往返的上限。向量接口通常 1s 内返回，
	// 30s 已经是很宽松的「端点挂了」判据。
	remoteEmbeddingCallTimeout = 30 * time.Second
	// remoteEmbeddingAttempts 含首次。限流与 5xx 值得重试，4xx 不值得。
	remoteEmbeddingAttempts = 3
	// remoteEmbeddingRetryBase 是退避基数：第 n 次重试等 base*2^(n-1)。
	remoteEmbeddingRetryBase = 500 * time.Millisecond
	// remoteEmbeddingProbeText 用来问出端点的原生维度。一个词的向量和一万个词的
	// 向量维度一样，没必要发长的。
	remoteEmbeddingProbeText = "ok"
	// remoteEmbeddingResponseLimit 防止某个端点返回一坨 HTML 时把内存吃光。
	remoteEmbeddingResponseLimit = 8 << 20

	remoteEmbeddingDefaultCohereBase = "https://api.cohere.com/v2"
	remoteEmbeddingDefaultJinaBase   = "https://api.jina.ai/v1"

	remoteEmbeddingDocumentPrompt = "document"
	remoteEmbeddingQueryPrompt    = "searchQuery"
)

// remoteEmbeddingEngine 是一个模型站端点的 EmbeddingInferenceEngine 实现。
type remoteEmbeddingEngine struct {
	cfg      config.EmbeddingRemoteConfig
	protocol string
	endpoint string
	client   *http.Client

	mu     sync.Mutex
	dim    int
	closed bool
}

// NewRemoteEmbeddingEngine 校验配置并（必要时）探一次维度。
//
// 维度是必须提前知道的：它进 model_version，而 model_version 是向量空间的主键。等到
// 第一次编码才拿到的维度会让「建索引」这一步没有空间可用，所以这里宁可多打一个极小的
// 请求。配置里已经写了 Dim 就直接信它，不再探。
func NewRemoteEmbeddingEngine(ctx context.Context, cfg config.EmbeddingRemoteConfig) (*remoteEmbeddingEngine, error) {
	normalized, err := normalizeRemoteEmbeddingConfig(cfg)
	if err != nil {
		return nil, err
	}
	engine := &remoteEmbeddingEngine{
		cfg:      normalized,
		protocol: normalized.Protocol,
		client:   &http.Client{Timeout: remoteEmbeddingCallTimeout},
	}
	engine.endpoint = remoteEmbeddingRequestURL(normalized.BaseURL, normalized.Protocol)
	if normalized.Dim > 0 {
		engine.dim = normalized.Dim
		return engine, nil
	}
	dim, err := engine.probeDim(ctx)
	if err != nil {
		return nil, err
	}
	engine.dim = dim
	return engine, nil
}

// RemoteEmbeddingProvider 把一份端点配置接成 provider。每次懒启动都重新探一次——用户
// 可能刚在设置页把地址改对，不该因为上一次的失败就一直用旧结论。
func RemoteEmbeddingProvider(cfg config.EmbeddingRemoteConfig) EmbeddingInferenceProvider {
	return func(ctx context.Context) (EmbeddingInferenceEngine, func(), error) {
		engine, err := NewRemoteEmbeddingEngine(ctx, cfg)
		if err != nil {
			return nil, nil, err
		}
		return engine, func() { _ = engine.Close() }, nil
	}
}

// ProbeRemoteEmbedding 是设置页「测试连接」按钮：真的打一次编码请求，返回端点给出的
// 原生维度。它不复用缓存，因为用户点这个按钮的目的就是「现在到底通不通」。
func ProbeRemoteEmbedding(ctx context.Context, cfg config.EmbeddingRemoteConfig) (int, error) {
	normalized, err := normalizeRemoteEmbeddingConfig(cfg)
	if err != nil {
		return 0, err
	}
	engine := &remoteEmbeddingEngine{
		cfg:      normalized,
		protocol: normalized.Protocol,
		endpoint: remoteEmbeddingRequestURL(normalized.BaseURL, normalized.Protocol),
		client:   &http.Client{Timeout: remoteEmbeddingCallTimeout},
	}
	vector, err := engine.embedText(ctx, false, remoteEmbeddingProbeText)
	if err != nil {
		return 0, err
	}
	return len(vector), nil
}

// NormalizeRemoteEmbeddingConfig 补齐协议默认值并做最小校验。返回的配置里的 BaseURL
// 已经去掉尾部斜杠，避免拼出 //embeddings。
//
// 导出它是为了让设置页能在**保存之前**就报出「地址没填 / 模型名没填」，而不是等到第
// 一次建索引时才失败。
func NormalizeRemoteEmbeddingConfig(cfg config.EmbeddingRemoteConfig) (config.EmbeddingRemoteConfig, error) {
	return normalizeRemoteEmbeddingConfig(cfg)
}

// normalizeRemoteEmbeddingConfig 补齐协议默认值并做最小校验。返回的配置里的 BaseURL
// 已经去掉尾部斜杠，避免拼出 //embeddings。
func normalizeRemoteEmbeddingConfig(cfg config.EmbeddingRemoteConfig) (config.EmbeddingRemoteConfig, error) {
	normalized := cfg
	normalized.Protocol = normalizeRemoteEmbeddingProtocol(cfg.Protocol)
	normalized.BaseURL = strings.TrimSpace(cfg.BaseURL)
	if normalized.BaseURL == "" {
		// Cohere 与 Jina 各有唯一的官方地址，填错还不如不填；OpenAI 兼容端点有无数
		// 家，猜一个反而是错的。
		switch normalized.Protocol {
		case remoteEmbeddingProtocolCohere:
			normalized.BaseURL = remoteEmbeddingDefaultCohereBase
		case remoteEmbeddingProtocolJina:
			normalized.BaseURL = remoteEmbeddingDefaultJinaBase
		}
	}
	if normalized.BaseURL == "" {
		return normalized, embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "还没有填写模型站地址")
	}
	if _, err := url.Parse(normalized.BaseURL); err != nil {
		return normalized, embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "模型站地址不合法：%v", err)
	}
	normalized.BaseURL = strings.TrimRight(normalized.BaseURL, "/")
	normalized.Model = strings.TrimSpace(cfg.Model)
	if normalized.Model == "" {
		return normalized, embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "还没有填写 embedding 模型名")
	}
	if normalized.Dim < 0 {
		normalized.Dim = 0
	}
	return normalized, nil
}

func normalizeRemoteEmbeddingProtocol(protocol string) string {
	switch strings.ToLower(strings.TrimSpace(protocol)) {
	case remoteEmbeddingProtocolCohere:
		return remoteEmbeddingProtocolCohere
	case remoteEmbeddingProtocolJina:
		return remoteEmbeddingProtocolJina
	default:
		return remoteEmbeddingProtocolOpenAI
	}
}

// remoteEmbeddingRequestURL 拼出真正要 POST 的地址。用户填的常常是「/v1」这种基址，
// 也常有人直接把完整的 /embeddings 贴进来，两种都得认。
func remoteEmbeddingRequestURL(baseURL, protocol string) string {
	trimmed := strings.TrimRight(baseURL, "/")
	if strings.HasSuffix(trimmed, "/embeddings") || strings.HasSuffix(trimmed, "/embed") {
		return trimmed
	}
	if protocol == remoteEmbeddingProtocolCohere {
		return trimmed + "/embed"
	}
	return trimmed + "/embeddings"
}

// RemoteEmbeddingEndpoint 暴露拼接后的请求地址，供设置页「测试连接」显示实际打到哪里。
// 界面若自己再拼一次，两个地方就会慢慢走散（比如这里刚支持「用户直接贴完整 /embeddings」）。
func RemoteEmbeddingEndpoint(cfg config.EmbeddingRemoteConfig) string {
	return remoteEmbeddingRequestURL(cfg.BaseURL, normalizeRemoteEmbeddingProtocol(cfg.Protocol))
}

func (e *remoteEmbeddingEngine) nativeDim() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.dim
}

func (e *remoteEmbeddingEngine) isClosed() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.closed
}

// Text 编码一段文本。Prompt 是宿主的任务前缀（document / searchQuery），这里把它翻成
// 各协议自己的「这条是文档还是查询」的表达。
func (e *remoteEmbeddingEngine) Text(ctx context.Context, request storage_plugins.EmbeddingTextRequest) (storage_plugins.EmbeddingVector, error) {
	if e.isClosed() {
		return storage_plugins.EmbeddingVector{}, embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "embedding 后端已关闭")
	}
	text := strings.TrimSpace(request.Text)
	title := strings.TrimSpace(request.Title)
	switch {
	case title != "" && text != "":
		// 本地插件收到的是分列的两段；远程端点只有一条输入，就按同样顺序拼起来，语义
		// 上等价于「标题在前、正文在后」。
		text = title + "\n" + text
	case text == "":
		text = title
	}
	if text == "" {
		return storage_plugins.EmbeddingVector{}, embeddingInferenceErrorf(EmbeddingInferenceCodeBadRequest, "空文本没有可编码的内容")
	}
	values, err := e.embedText(ctx, request.Prompt == remoteEmbeddingQueryPrompt, text)
	if err != nil {
		return storage_plugins.EmbeddingVector{}, err
	}
	return remoteEmbeddingVector(values)
}

// Image 编码一张图。只有声明了 Images 的端点才走得到这里，否则明确报不支持——拿一条
// 文本向量当图像语义，会让以图搜图返回看似合理其实无关的结果。
func (e *remoteEmbeddingEngine) Image(ctx context.Context, request storage_plugins.EmbeddingImageRequest) (storage_plugins.EmbeddingVector, error) {
	if e.isClosed() {
		return storage_plugins.EmbeddingVector{}, embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "embedding 后端已关闭")
	}
	if !e.cfg.Images {
		return storage_plugins.EmbeddingVector{}, embeddingInferenceErrorf(EmbeddingInferenceCodeUnsupported, "模型站端点没有勾选「支持图像输入」")
	}
	dataURL, err := remoteEmbeddingImageDataURL(request.Image)
	if err != nil {
		return storage_plugins.EmbeddingVector{}, err
	}
	payload, err := e.buildImagePayload(dataURL)
	if err != nil {
		return storage_plugins.EmbeddingVector{}, err
	}
	body, err := e.post(ctx, payload)
	if err != nil {
		return storage_plugins.EmbeddingVector{}, err
	}
	values, err := e.parseVector(body)
	if err != nil {
		return storage_plugins.EmbeddingVector{}, err
	}
	return remoteEmbeddingVector(values)
}

// Health 不真的发请求：设置页一千毫秒轮询一次，让它每次都打远端会既慢又贵。真正的
// 连通性由「测试连接」按钮负责。
func (e *remoteEmbeddingEngine) Health(ctx context.Context) (storage_plugins.EmbeddingHealth, error) {
	return storage_plugins.EmbeddingHealth{
		Engine:   storage_plugins.EmbeddingEngine{Name: e.cfg.Model, Version: "remote"},
		Protocol: storage_plugins.EmbeddingProtocol,
		Models: []storage_plugins.EmbeddingModelHealth{{
			File:        e.cfg.Model,
			Kind:        "remote",
			Present:     true,
			SizeMatches: true,
		}},
		Ready: !e.isClosed(),
	}, nil
}

// ModelSpecs 让远程端点看起来像「一个已经装好的插件」。上层只认这份声明，所以只要
// 维度、提示词、模态三项对得上，整条流水线就照常工作。
func (e *remoteEmbeddingEngine) ModelSpecs() storage_plugins.EmbeddingModelSpecs {
	dim := e.nativeDim()
	return storage_plugins.EmbeddingModelSpecs{
		Protocol: storage_plugins.EmbeddingProtocol,
		Engine:   storage_plugins.EmbeddingEngine{Name: e.cfg.Model, Version: "remote"},
		// Revision 进 model_version，取主机名而不是完整 URL：同一个模型站在 http 与
		// https、带不带尾斜杠下应该被认成同一个空间。
		Revision: remoteEmbeddingRevision(e.cfg.BaseURL),
		Variant:  e.protocol,
		Dims: storage_plugins.EmbeddingDims{
			Native:  dim,
			Default: dim,
			Choices: []int{dim},
		},
		Prompts: []string{remoteEmbeddingDocumentPrompt, remoteEmbeddingQueryPrompt},
		Models: []storage_plugins.EmbeddingModelSpec{{
			ID:         e.cfg.Model,
			Kind:       "remote",
			Version:    "remote",
			File:       e.cfg.Model,
			License:    "模型站服务条款",
			LicenseURL: e.cfg.BaseURL,
			Source:     e.cfg.BaseURL,
		}},
		// 端点不吃图像时，宿主据此只建文本空间，界面上「全库（含图像）」也随之禁用。
		TextOnly: !e.cfg.Images,
	}
}

func (e *remoteEmbeddingEngine) Close() error {
	e.mu.Lock()
	e.closed = true
	e.mu.Unlock()
	return nil
}

// remoteEmbeddingRevision 提取主机名做版本串的一段。model_version 用「+」拼各段，所以
// 这里必须把可能出现的「+」换掉，否则空间的键会被切错。
func remoteEmbeddingRevision(baseURL string) string {
	parsed, err := url.Parse(baseURL)
	if err != nil || parsed.Host == "" {
		return strings.ReplaceAll(baseURL, "+", "-")
	}
	return strings.ReplaceAll(parsed.Host, "+", "-")
}

// probeDim 用一段极短的文本问出端点的原生维度。
func (e *remoteEmbeddingEngine) probeDim(ctx context.Context) (int, error) {
	values, err := e.embedText(ctx, false, remoteEmbeddingProbeText)
	if err != nil {
		return 0, err
	}
	if len(values) == 0 {
		return 0, embeddingInferenceErrorf(EmbeddingInferenceCodeUpstream, "模型站返回了空向量，无法确定维度")
	}
	return len(values), nil
}

// embedText 是一次完整的「拼请求 → 发（含重试）→ 解出向量」。
func (e *remoteEmbeddingEngine) embedText(ctx context.Context, query bool, text string) ([]float32, error) {
	body, err := e.post(ctx, e.buildTextPayload(query, text))
	if err != nil {
		return nil, err
	}
	return e.parseVector(body)
}

// applyPrefix 处理 BGE / gte / m3 这类需要指令前缀的模型。前缀由用户填，因为同一种
// 模型在不同模型站上的约定并不统一。
func (e *remoteEmbeddingEngine) applyPrefix(query bool, text string) string {
	prefix := e.cfg.DocumentPrefix
	if query {
		prefix = e.cfg.QueryPrefix
	}
	if prefix == "" {
		return text
	}
	return prefix + text
}

func (e *remoteEmbeddingEngine) buildTextPayload(query bool, text string) any {
	input := e.applyPrefix(query, text)
	switch e.protocol {
	case remoteEmbeddingProtocolCohere:
		// Cohere 用 input_type 区分文档/查询，指令已经由字段表达，不再拼文字前缀。
		inputType := "search_document"
		if query {
			inputType = "search_query"
		}
		return map[string]any{
			"model":           e.cfg.Model,
			"texts":           []string{input},
			"input_type":      inputType,
			"embedding_types": []string{"float"},
		}
	case remoteEmbeddingProtocolJina:
		task := "retrieval.passage"
		if query {
			task = "retrieval.query"
		}
		return map[string]any{
			"model": e.cfg.Model,
			"input": []string{input},
			"task":  task,
		}
	default:
		return map[string]any{
			"model": e.cfg.Model,
			"input": []string{input},
		}
	}
}

// buildImagePayload 里只有 Cohere 与 Jina 认图像；OpenAI 兼容协议没有标准的图像
// embedding 字段，与其猜一个各家不同的写法，不如明确不支持。
func (e *remoteEmbeddingEngine) buildImagePayload(dataURL string) (any, error) {
	switch e.protocol {
	case remoteEmbeddingProtocolCohere:
		return map[string]any{
			"model":           e.cfg.Model,
			"images":          []string{dataURL},
			"input_type":      "search_document",
			"embedding_types": []string{"float"},
		}, nil
	case remoteEmbeddingProtocolJina:
		return map[string]any{
			"model": e.cfg.Model,
			"input": []string{dataURL},
		}, nil
	default:
		return nil, embeddingInferenceErrorf(EmbeddingInferenceCodeUnsupported, "%s 协议的端点不支持图像输入", e.protocol)
	}
}

// post 发送请求并在限流/5xx/网络错误上退避重试。重试全部失败时返回最后一次的错。
func (e *remoteEmbeddingEngine) post(ctx context.Context, payload any) ([]byte, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, embeddingInferenceErrorf(EmbeddingInferenceCodeInternal, "拼 embedding 请求失败：%v", err)
	}
	var lastErr error
	for attempt := 0; attempt < remoteEmbeddingAttempts; attempt++ {
		if attempt > 0 {
			delay := time.Duration(1<<(attempt-1)) * remoteEmbeddingRetryBase
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil, ctx.Err()
			case <-timer.C:
			}
		}
		body, err := e.postOnce(ctx, raw)
		if err == nil {
			return body, nil
		}
		lastErr = err
		if !remoteEmbeddingRetryable(err) {
			break
		}
	}
	if lastErr == nil {
		lastErr = embeddingInferenceErrorf(EmbeddingInferenceCodeUpstream, "模型站没有响应")
	}
	return nil, lastErr
}

func (e *remoteEmbeddingEngine) postOnce(ctx context.Context, raw []byte) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, e.endpoint, bytes.NewReader(raw))
	if err != nil {
		return nil, embeddingInferenceErrorf(EmbeddingInferenceCodeInternal, "构造 embedding 请求失败：%v", err)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	if key := strings.TrimSpace(e.cfg.APIKey); key != "" {
		request.Header.Set("Authorization", "Bearer "+key)
	}
	response, err := e.client.Do(request)
	if err != nil {
		return nil, &EmbeddingInferenceError{
			Code:    EmbeddingInferenceCodeUpstream,
			Message: fmt.Sprintf("请求模型站失败：%v", err),
			Cause:   err,
		}
	}
	defer func() { _ = response.Body.Close() }()
	body, readErr := io.ReadAll(io.LimitReader(response.Body, remoteEmbeddingResponseLimit))
	if readErr != nil {
		return nil, &EmbeddingInferenceError{
			Code:    EmbeddingInferenceCodeUpstream,
			Message: fmt.Sprintf("读取模型站响应失败：%v", readErr),
			Cause:   readErr,
		}
	}
	if response.StatusCode >= 200 && response.StatusCode < 300 {
		return body, nil
	}
	return nil, remoteEmbeddingHTTPError(response.StatusCode, body)
}

// remoteEmbeddingRetryable 只有「通道问题」值得重试。400 是这条内容有问题，重发一次
// 只会得到同一个 400。
func remoteEmbeddingRetryable(err error) bool {
	switch EmbeddingInferenceErrorCode(err) {
	case EmbeddingInferenceCodeRateLimited, EmbeddingInferenceCodeUpstream:
		return true
	default:
		return false
	}
}

// remoteEmbeddingHTTPError 把 HTTP 状态翻成错误码。这里的分类直接决定批处理是「跳过
// 这一条」还是「停下整轮」，所以不能一律当致命错误：
//   - 401/403/404：配置本身不对（Key、模型名、路径），每次都会一样失败 → 报不可用，
//     让它浮到界面上，而不是被 consecutiveFailures 悄悄吞掉。
//   - 429/5xx：通道暂时不好 → 可重试，批处理继续。
//   - 400/422：这条输入有问题 → 跳过这一条。
func remoteEmbeddingHTTPError(status int, body []byte) error {
	detail := remoteEmbeddingErrorDetail(body)
	message := fmt.Sprintf("模型站返回 %d", status)
	if detail != "" {
		message += "：" + detail
	}
	switch {
	case status == http.StatusTooManyRequests:
		return embeddingInferenceErrorf(EmbeddingInferenceCodeRateLimited, "%s", message)
	case status >= 500:
		return embeddingInferenceErrorf(EmbeddingInferenceCodeUpstream, "%s", message)
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "%s（API Key 可能无效或权限不足）", message)
	case status == http.StatusNotFound:
		return embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "%s（模型名或接口地址可能不对）", message)
	default:
		return embeddingInferenceErrorf(EmbeddingInferenceCodeBadRequest, "%s", message)
	}
}

// remoteEmbeddingErrorDetail 尽量从错误体里挖出一句人话。各家格式不同，所以按
// {"error":{"message"}} → {"error":"..."} → {"message"} → 裸文本 的顺序试。
func remoteEmbeddingErrorDetail(body []byte) string {
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return ""
	}
	var structured struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
		Message string `json:"message"`
	}
	if json.Unmarshal(trimmed, &structured) == nil {
		if message := strings.TrimSpace(structured.Error.Message); message != "" {
			return remoteEmbeddingTruncate(message)
		}
		if message := strings.TrimSpace(structured.Message); message != "" {
			return remoteEmbeddingTruncate(message)
		}
	}
	var plain struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(trimmed, &plain) == nil {
		if message := strings.TrimSpace(plain.Error); message != "" {
			return remoteEmbeddingTruncate(message)
		}
	}
	if !json.Valid(trimmed) {
		return remoteEmbeddingTruncate(string(trimmed))
	}
	return ""
}

func remoteEmbeddingTruncate(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	if len(text) <= 200 {
		return text
	}
	return text[:200] + "…"
}

// parseVector 从各协议的响应里取出第一条向量。
func (e *remoteEmbeddingEngine) parseVector(body []byte) ([]float32, error) {
	if e.protocol == remoteEmbeddingProtocolCohere {
		var cohere struct {
			Embeddings json.RawMessage `json:"embeddings"`
		}
		if err := json.Unmarshal(body, &cohere); err != nil {
			return nil, embeddingInferenceErrorf(EmbeddingInferenceCodeUpstream, "解析 Cohere 响应失败：%v", err)
		}
		if len(cohere.Embeddings) > 0 {
			// v2 是 {"float": [[...]]}，v1 是 [[...]]，两种都要认。
			var typed struct {
				Float [][]float32 `json:"float"`
			}
			if json.Unmarshal(cohere.Embeddings, &typed) == nil && len(typed.Float) > 0 {
				return typed.Float[0], nil
			}
			var plain [][]float32
			if json.Unmarshal(cohere.Embeddings, &plain) == nil && len(plain) > 0 {
				return plain[0], nil
			}
		}
		return nil, embeddingInferenceErrorf(EmbeddingInferenceCodeUpstream, "Cohere 响应里没有向量")
	}
	var openAI struct {
		Data []struct {
			Embedding []float32 `json:"embedding"`
			Index     int       `json:"index"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &openAI); err != nil {
		return nil, embeddingInferenceErrorf(EmbeddingInferenceCodeUpstream, "解析模型站响应失败：%v", err)
	}
	if len(openAI.Data) == 0 {
		return nil, embeddingInferenceErrorf(EmbeddingInferenceCodeUpstream, "模型站响应里没有向量")
	}
	return openAI.Data[0].Embedding, nil
}

// remoteEmbeddingVector 把裸切片包成宿主要的结构。范数照样算出来：宿主会重新归一化，
// 但留一个真实的 Norm 方便排查「端点返回了全零向量」这类问题。
func remoteEmbeddingVector(values []float32) (storage_plugins.EmbeddingVector, error) {
	if len(values) == 0 {
		return storage_plugins.EmbeddingVector{}, embeddingInferenceErrorf(EmbeddingInferenceCodeUpstream, "模型站返回了空向量")
	}
	embedding := make([]float32, len(values))
	var square float64
	for i, value := range values {
		embedding[i] = value
		square += float64(value) * float64(value)
	}
	return storage_plugins.EmbeddingVector{
		Embedding: embedding,
		Norm:      math.Sqrt(square),
		Dim:       len(embedding),
	}, nil
}

// remoteEmbeddingImageDataURL 把宿主给的 RGB8 缓冲压成 PNG 的 data URL。端点只吃
// 图片文件或 URL，内联 base64 是最不需要用户额外配置的形式。
func remoteEmbeddingImageDataURL(source storage_plugins.EmbeddingImage) (string, error) {
	if source.Width <= 0 || source.Height <= 0 {
		return "", embeddingInferenceErrorf(EmbeddingInferenceCodeBadRequest, "图像尺寸不合法：%dx%d", source.Width, source.Height)
	}
	expected := source.Width * source.Height * 3
	if len(source.RGB) != expected {
		return "", embeddingInferenceErrorf(EmbeddingInferenceCodeBadRequest, "图像像素长度 %d 与 %dx%d 不符", len(source.RGB), source.Width, source.Height)
	}
	picture := image.NewRGBA(image.Rect(0, 0, source.Width, source.Height))
	for y := 0; y < source.Height; y++ {
		for x := 0; x < source.Width; x++ {
			offset := (y*source.Width + x) * 3
			target := picture.PixOffset(x, y)
			picture.Pix[target] = source.RGB[offset]
			picture.Pix[target+1] = source.RGB[offset+1]
			picture.Pix[target+2] = source.RGB[offset+2]
			picture.Pix[target+3] = 0xff
		}
	}
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, picture); err != nil {
		return "", embeddingInferenceErrorf(EmbeddingInferenceCodeInternal, "图像编码为 PNG 失败：%v", err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buffer.Bytes()), nil
}
