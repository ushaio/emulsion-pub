package editorai

import (
	"encoding/json"
	"sort"
	"strings"
	"time"

	"mo-gallery-desktop/db"
)

// ─── AI 用量统计 ─────────────────────────────────────
//
// 数据来源只有一个：本地 `editor-ai.db` 的 `AiMessage`。
//   1. 带 `metadata.usage` 的 assistant 消息 = 一轮对话的真实 token 消耗
//      （前端编排放最后一条 assistant 消息时写入，见 lib/api/editor-ai-local.ts
//      的 buildTraceMetadata）——本地模型、Mastra、外部 CLI 三条链路最终都落到同一个字段；
//   2. `metadata.type === "image"` 的 assistant 消息 = 一次生图（图片按张计费，
//      没有 token 概念，所以单独计数，不和 token 相加）。
//
// 为什么不新建一张「用量表」：消息本身就是那条记录，另存一份要么双写、要么对账，
// 删除对话时还会留下孤儿行。统计是读模型，读的时候聚合一遍即可（本地库量级在
// 十万行以内，一次全量扫描是毫秒级）。
//
// 口径与输入框状态行（frontend/src/lib/ai-assistant/utils.ts 的
// summarizeSessionUsage）保持完全一致：totalTokens = 输入 + 输出，
// 命中率 = 缓存读取 / 输入（输入本身已含缓存），速度 = 输出 / 生成耗时。
// 两处口径若分叉，用户会在同一个 UI 里看到两个互相矛盾的数字。

// AiUsageTotals 是一段时间内的累计用量。token 与张数分开记：生图没有 token 消耗。
type AiUsageTotals struct {
	// Turns 是带用量记录的回答条数（一次模型调用算一轮）。
	Turns int `json:"turns"`
	// Images 是生成的图片张数（与 token 无关，单独计）。
	Images       int   `json:"images"`
	InputTokens  int64 `json:"inputTokens"`
	OutputTokens int64 `json:"outputTokens"`
	// ReasoningTokens 是输出里属于思考过程的那部分，已包含在 OutputTokens 内，
	// 只用于展示「其中思考 N」，不再重复累加。
	ReasoningTokens int64 `json:"reasoningTokens"`
	CacheReadTokens int64 `json:"cacheReadTokens"`
	TotalTokens     int64 `json:"totalTokens"`
	// GenerationMs 是累计生成耗时，只累加带 durationMs 的回答。
	GenerationMs int64 `json:"generationMs"`
}

// AiUsageDayBucket 是某一天（本地时区）的用量。
type AiUsageDayBucket struct {
	Date   string        `json:"date"`
	Totals AiUsageTotals `json:"totals"`
}

// AiUsageModelBucket 是按模型聚合的一行。
type AiUsageModelBucket struct {
	// Model 是完整模型标识（`provider:model`，与消息里记的一致）。
	Model string `json:"model"`
	// Provider 是冒号前那一段，仅用于界面上分组显示；无冒号时为空串。
	Provider string        `json:"provider"`
	Totals   AiUsageTotals `json:"totals"`
	// CacheHitRate 是 0–1 的比例；没有输入时为 0（前端显示「—」）。
	CacheHitRate float64 `json:"cacheHitRate"`
	// TokensPerSecond 是平均输出速度；没有耗时记录时为 0。
	TokensPerSecond float64 `json:"tokensPerSecond"`
}

// AiUsageScopeBucket 是按功能场景聚合的一行。Scene 是归一化后的场景键
// （assistant / floating / zine / repaint / image / other），不把 `zine:<id>`
// 这类每项目一个的 scopeId 直接铺出来。
type AiUsageScopeBucket struct {
	Scene  string        `json:"scene"`
	Totals AiUsageTotals `json:"totals"`
}

// AiUsageSessionRow 是消耗最高的一批对话。
type AiUsageSessionRow struct {
	ID          string        `json:"id"`
	Title       string        `json:"title"`
	Scene       string        `json:"scene"`
	ScopeID     string        `json:"scopeId"`
	Workspace   string        `json:"workspace"`
	Model       string        `json:"model"`
	Totals      AiUsageTotals `json:"totals"`
	LastMessage string        `json:"lastMessage"`
}

// AiUsageOverview 是「用量统计」整页要的全部数据，一次取回。
type AiUsageOverview struct {
	// Days 是统计窗口；0 表示不限时间（全部历史）。
	Days int `json:"days"`
	// Since 是窗口起点（本地时区当天 0 点，RFC3339）；Days == 0 时为空串。
	Since       string `json:"since"`
	GeneratedAt string `json:"generatedAt"`
	// HasOlder 表示窗口之外还有更早的 AI 消息，界面上提示「更早的用量未计入」，
	// 否则用户会以为总量无故变少。
	HasOlder bool `json:"hasOlder"`
	// Conversations 是窗口内有用的对话数。
	Conversations int                  `json:"conversations"`
	Totals        AiUsageTotals        `json:"totals"`
	Daily         []AiUsageDayBucket   `json:"daily"`
	Models        []AiUsageModelBucket `json:"models"`
	Scenes        []AiUsageScopeBucket `json:"scenes"`
	Sessions      []AiUsageSessionRow  `json:"sessions"`
}

// maxAiUsageSessionRows 是「消耗最高的对话」条数上限。再多用户也不会看，
// 但每次都要把全部对话带上总耗时。
const maxAiUsageSessionRows = 20

// usageMetadata 只取统计需要的字段，其余（blocks 等 trace 内容）一律不解析。
type usageMetadata struct {
	Type       string          `json:"type"`
	DurationMs json.RawMessage `json:"durationMs"`
	Usage      *struct {
		InputTokens     float64 `json:"inputTokens"`
		OutputTokens    float64 `json:"outputTokens"`
		ReasoningTokens float64 `json:"reasoningTokens"`
		CacheReadTokens float64 `json:"cacheReadTokens"`
		// Used 是外部 CLI 只报总量的形态（见 agent_runtime.Usage.Used）。前端
		// 归一化时不会写进 metadata，但历史数据里出现过，这里兜底成输出。
		Used float64 `json:"used"`
	} `json:"usage"`
	Model string `json:"model"`
}

type aiUsageMessageRow struct {
	ID             string    `gorm:"column:id"`
	ConversationID string    `gorm:"column:conversationId"`
	Model          *string   `gorm:"column:model"`
	Metadata       []byte    `gorm:"column:metadata"`
	CreatedAt      time.Time `gorm:"column:createdAt"`
}

type aiUsageConversationRow struct {
	ID        string    `gorm:"column:id"`
	ScopeID   string    `gorm:"column:scopeId"`
	Workspace string    `gorm:"column:workspace"`
	Title     *string   `gorm:"column:title"`
	UpdatedAt time.Time `gorm:"column:updatedAt"`
}

// GetUsageOverview 汇总本地 AI 用量。days <= 0 表示全部历史。
func (s *EditorAiService) GetUsageOverview(days int) (*AiUsageOverview, error) {
	now := time.Now()
	overview := &AiUsageOverview{
		Days:        days,
		GeneratedAt: now.Format(time.RFC3339),
		Daily:       []AiUsageDayBucket{},
		Models:      []AiUsageModelBucket{},
		Scenes:      []AiUsageScopeBucket{},
		Sessions:    []AiUsageSessionRow{},
	}

	query := s.persistenceDB().Model(&db.AiMessage{}).
		Where("role = ?", "assistant").
		Where("metadata IS NOT NULL")
	var sinceDay time.Time
	if days > 0 {
		// 「最近 7 天」含今天，所以起点是 6 天前的 0 点。
		sinceDay = startOfLocalDay(now).AddDate(0, 0, -(days - 1))
		overview.Since = sinceDay.Format(time.RFC3339)
		query = query.Where(`"createdAt" >= ?`, sinceDay)
	}

	var older int64
	if days > 0 {
		// 一次计数换一条诚实的提示，比让用户对着变小的总量猜要好。
		if err := s.persistenceDB().Model(&db.AiMessage{}).
			Where("role = ?", "assistant").
			Where(`"createdAt" < ?`, sinceDay).
			Count(&older).Error; err != nil {
			return nil, err
		}
	}
	overview.HasOlder = older > 0

	var rows []aiUsageMessageRow
	if err := query.
		Select(`id, "conversationId", model, metadata, "createdAt"`).
		Order(`"createdAt" ASC`).
		Find(&rows).Error; err != nil {
		return nil, err
	}

	// 场景 / 标题 / 工作区要从对话上取；对话行数远少于消息行数，整表读进内存最省事。
	var conversations []aiUsageConversationRow
	if err := s.persistenceDB().Model(&db.AiConversation{}).
		Select(`id, "scopeId", workspace, title, "updatedAt"`).
		Find(&conversations).Error; err != nil {
		return nil, err
	}
	conversationByID := make(map[string]aiUsageConversationRow, len(conversations))
	for _, conversation := range conversations {
		conversationByID[conversation.ID] = conversation
	}

	dayTotals := make(map[string]*AiUsageTotals, 32)
	modelTotals := make(map[string]*AiUsageTotals, 16)
	sceneTotals := make(map[string]*AiUsageTotals, 8)
	sessionTotals := make(map[string]*AiUsageTotals, 32)
	sessionLast := make(map[string]time.Time, 32)
	sessionModel := make(map[string]string, 32)

	for _, row := range rows {
		metadata := parseUsageMetadata(row.Metadata)
		if metadata == nil {
			continue
		}
		messageModel := ""
		if row.Model != nil {
			messageModel = strings.TrimSpace(*row.Model)
		}

		var rowTotals AiUsageTotals
		durationMs := parseDurationMs(metadata.DurationMs)

		switch {
		case metadata.Usage != nil:
			usage := metadata.Usage
			input := roundTokenCount(usage.InputTokens)
			output := roundTokenCount(usage.OutputTokens)
			// 只有总量的历史记录：差额算输出，别让它们从统计里消失。
			if used := roundTokenCount(usage.Used); used > input+output {
				output += used - input - output
			}
			if input == 0 && output == 0 && roundTokenCount(usage.CacheReadTokens) == 0 {
				// 空 usage（有的模型什么都不报）：不算一轮，也不占模型分布的行。
				continue
			}
			rowTotals = AiUsageTotals{
				Turns:           1,
				InputTokens:     input,
				OutputTokens:    output,
				ReasoningTokens: roundTokenCount(usage.ReasoningTokens),
				CacheReadTokens: roundTokenCount(usage.CacheReadTokens),
				TotalTokens:     input + output,
				GenerationMs:    durationMs,
			}
		case metadata.Type == "image":
			// 生图消息：没有 token，只有一张（局部重绘同样算一张）。
			rowTotals = AiUsageTotals{Images: 1}
			if messageModel == "" {
				messageModel = strings.TrimSpace(metadata.Model)
			}
		default:
			// 没用量也没有图片的 assistant 消息（失败的、被中断的）：不计入。
			continue
		}

		day := startOfLocalDay(row.CreatedAt).Format("2006-01-02")
		addAiUsageTotals(dayTotals, day, rowTotals)

		modelKey := messageModel
		if modelKey == "" {
			modelKey = "未标注模型"
		}
		addAiUsageTotals(modelTotals, modelKey, rowTotals)

		conversation := conversationByID[row.ConversationID]
		scene := aiUsageScene(conversation.ScopeID)
		addAiUsageTotals(sceneTotals, scene, rowTotals)
		addAiUsageTotals(sessionTotals, row.ConversationID, rowTotals)
		if row.CreatedAt.After(sessionLast[row.ConversationID]) {
			sessionLast[row.ConversationID] = row.CreatedAt
		}
		// 会话行上的模型取最近一条有用量的消息，代表「这场对话后来用的是什么」。
		if messageModel != "" {
			sessionModel[row.ConversationID] = messageModel
		}

		overview.Totals = sumAiUsageTotals(overview.Totals, rowTotals)
	}

	// 日序列：窗口内补齐空白天（连续的时间轴才读得出趋势）；全部历史只给有数据的日子。
	if days > 0 {
		for offset := 0; offset < days; offset++ {
			date := sinceDay.AddDate(0, 0, offset).Format("2006-01-02")
			bucket := AiUsageDayBucket{Date: date}
			if totals, ok := dayTotals[date]; ok {
				bucket.Totals = *totals
			}
			overview.Daily = append(overview.Daily, bucket)
		}
	} else {
		dates := make([]string, 0, len(dayTotals))
		for date := range dayTotals {
			dates = append(dates, date)
		}
		sort.Strings(dates)
		for _, date := range dates {
			overview.Daily = append(overview.Daily, AiUsageDayBucket{Date: date, Totals: *dayTotals[date]})
		}
	}

	for model, totals := range modelTotals {
		provider, _, hasProvider := strings.Cut(model, ":")
		if !hasProvider {
			provider = ""
		}
		overview.Models = append(overview.Models, AiUsageModelBucket{
			Model:           model,
			Provider:        provider,
			Totals:          *totals,
			CacheHitRate:    cacheHitRate(totals),
			TokensPerSecond: tokensPerSecond(totals),
		})
	}
	sort.Slice(overview.Models, func(a, b int) bool {
		left, right := overview.Models[a], overview.Models[b]
		if left.Totals.TotalTokens != right.Totals.TotalTokens {
			return left.Totals.TotalTokens > right.Totals.TotalTokens
		}
		if left.Totals.Images != right.Totals.Images {
			return left.Totals.Images > right.Totals.Images
		}
		return left.Model < right.Model
	})

	for scene, totals := range sceneTotals {
		overview.Scenes = append(overview.Scenes, AiUsageScopeBucket{Scene: scene, Totals: *totals})
	}
	sort.Slice(overview.Scenes, func(a, b int) bool {
		left, right := overview.Scenes[a].Totals.TotalTokens, overview.Scenes[b].Totals.TotalTokens
		if left != right {
			return left > right
		}
		return overview.Scenes[a].Scene < overview.Scenes[b].Scene
	})

	overview.Conversations = len(sessionTotals)
	for conversationID, totals := range sessionTotals {
		conversation := conversationByID[conversationID]
		title := strings.TrimSpace(derefString(conversation.Title))
		if title == "" {
			title = "未命名对话"
		}
		last := sessionLast[conversationID]
		if last.IsZero() {
			last = conversation.UpdatedAt
		}
		overview.Sessions = append(overview.Sessions, AiUsageSessionRow{
			ID:          conversationID,
			Title:       title,
			Scene:       aiUsageScene(conversation.ScopeID),
			ScopeID:     conversation.ScopeID,
			Workspace:   conversation.Workspace,
			Model:       sessionModel[conversationID],
			Totals:      *totals,
			LastMessage: last.Format(time.RFC3339),
		})
	}
	sort.Slice(overview.Sessions, func(a, b int) bool {
		left, right := overview.Sessions[a], overview.Sessions[b]
		if left.Totals.TotalTokens != right.Totals.TotalTokens {
			return left.Totals.TotalTokens > right.Totals.TotalTokens
		}
		if left.Totals.Images != right.Totals.Images {
			return left.Totals.Images > right.Totals.Images
		}
		return left.LastMessage > right.LastMessage
	})
	if len(overview.Sessions) > maxAiUsageSessionRows {
		overview.Sessions = overview.Sessions[:maxAiUsageSessionRows]
	}

	return overview, nil
}

// aiUsageScene 把 scopeId 归一成功能场景。
// `zine:<projectId>` 每本纸刊一个值，直接铺出来会变成几十行同义项。
func aiUsageScene(scopeID string) string {
	scope := strings.TrimSpace(scopeID)
	switch {
	case scope == "ai-assistant":
		return "assistant"
	case scope == "floating-ai":
		return "floating"
	case strings.HasPrefix(scope, "zine:"), scope == "zine":
		return "zine"
	case scope == "photo-repaint":
		return "repaint"
	case scope == "ai-image":
		return "image"
	default:
		return "other"
	}
}

func parseUsageMetadata(raw []byte) *usageMetadata {
	if len(raw) == 0 {
		return nil
	}
	var metadata usageMetadata
	if err := json.Unmarshal(raw, &metadata); err != nil {
		// 元数据是用户库里可能被别的版本写过的自由 JSON：一条解析不了就跳过，
		// 不能让整页统计报错。
		return nil
	}
	return &metadata
}

func parseDurationMs(raw json.RawMessage) int64 {
	if len(raw) == 0 {
		return 0
	}
	var value float64
	if err := json.Unmarshal(raw, &value); err != nil {
		return 0
	}
	if value <= 0 {
		return 0
	}
	return int64(value)
}

func roundTokenCount(value float64) int64 {
	if value <= 0 {
		return 0
	}
	return int64(value + 0.5)
}

func startOfLocalDay(value time.Time) time.Time {
	local := value.In(time.Local)
	return time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.Local)
}

func derefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func addAiUsageTotals(buckets map[string]*AiUsageTotals, key string, delta AiUsageTotals) {
	current, ok := buckets[key]
	if !ok {
		copied := delta
		buckets[key] = &copied
		return
	}
	*current = sumAiUsageTotals(*current, delta)
}

func sumAiUsageTotals(left, right AiUsageTotals) AiUsageTotals {
	return AiUsageTotals{
		Turns:           left.Turns + right.Turns,
		Images:          left.Images + right.Images,
		InputTokens:     left.InputTokens + right.InputTokens,
		OutputTokens:    left.OutputTokens + right.OutputTokens,
		ReasoningTokens: left.ReasoningTokens + right.ReasoningTokens,
		CacheReadTokens: left.CacheReadTokens + right.CacheReadTokens,
		TotalTokens:     left.TotalTokens + right.TotalTokens,
		GenerationMs:    left.GenerationMs + right.GenerationMs,
	}
}

func cacheHitRate(totals *AiUsageTotals) float64 {
	if totals.InputTokens <= 0 {
		return 0
	}
	rate := float64(totals.CacheReadTokens) / float64(totals.InputTokens)
	if rate > 1 {
		return 1
	}
	return rate
}

func tokensPerSecond(totals *AiUsageTotals) float64 {
	if totals.GenerationMs <= 0 {
		return 0
	}
	return float64(totals.OutputTokens) / (float64(totals.GenerationMs) / 1000)
}
