package ops

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"gorm.io/datatypes"
	"gorm.io/gorm"

	"mo-gallery-desktop/db"
)

// 运营任务的本地存档（editor-ai.db 的 OpsRun / OpsItem 两张表）。
//
// 这里只做「存与取」，不碰网络：采集、分析、蒸馏都在别处产生结果，本文件负责
// 把它们落盘并原样读回来。分开的好处是存储逻辑可以被 httptest 之外的单测直接
// 用临时库跑，不需要伪造官网。
const (
	OpsRunMaxItems     = 20
	OpsRunListLimit    = 50
	OpsRunTitleChars   = 120
	OpsItemTitleChars  = 300
	OpsItemSummaryChar = 4000
)

// OpsItemInput 是前端回传的一条热点及其分析结论。
type OpsItemInput struct {
	Title       string         `json:"title"`
	Summary     string         `json:"summary"`
	URL         string         `json:"url"`
	Platform    string         `json:"platform"`
	PublishedAt string         `json:"publishedAt,omitempty"`
	Score       float64        `json:"score"`
	Signals     map[string]any `json:"signals,omitempty"`
	// 分析结论：nil / 空串表示这次没做这一题，或者该题没拿到有效答案。
	Worth       *float64       `json:"worth,omitempty"`
	Angle       string         `json:"angle,omitempty"`
	Heat        *float64       `json:"heat,omitempty"`
	Selected    bool           `json:"selected"`
	DecisionRaw map[string]any `json:"decisionRaw,omitempty"`
}

// OpsRunInput 是一次运营任务的完整结果。
type OpsRunInput struct {
	// ID 为空表示新建；非空表示覆盖同一条任务（用户在同一个任务里补做分析/蒸馏）。
	ID             string         `json:"id,omitempty"`
	Title          string         `json:"title"`
	Keywords       []string       `json:"keywords"`
	Profile        string         `json:"profile"`
	DerivedProfile map[string]any `json:"derivedProfile,omitempty"`
	Degraded       []string       `json:"degraded,omitempty"`
	RequestID      string         `json:"requestId,omitempty"`
	Brief          map[string]any `json:"brief,omitempty"`
	BriefModel     string         `json:"briefModel,omitempty"`
	Items          []OpsItemInput `json:"items"`
}

// OpsItemDTO 是读回的一条条目。Position 是它在本次采集里的原始名次，
// 用来在「按分析结论重排」之后仍然能看出服务端当初的排序。
type OpsItemDTO struct {
	ID string `json:"id"`
	OpsItemInput
	Position int `json:"position"`
}

// OpsRunDTO 是读回的一次任务。
type OpsRunDTO struct {
	ID             string         `json:"id"`
	Title          string         `json:"title"`
	Keywords       []string       `json:"keywords"`
	Profile        string         `json:"profile"`
	DerivedProfile map[string]any `json:"derivedProfile,omitempty"`
	Degraded       []string       `json:"degraded,omitempty"`
	RequestID      string         `json:"requestId,omitempty"`
	Brief          map[string]any `json:"brief,omitempty"`
	BriefModel     string         `json:"briefModel,omitempty"`
	CreatedAt      time.Time      `json:"createdAt"`
	UpdatedAt      time.Time      `json:"updatedAt"`
	Items          []OpsItemDTO   `json:"items"`
}

// OpsRunSummary 是历史列表里的一行：不带条目正文，只够画列表与判断进度。
type OpsRunSummary struct {
	ID        string    `json:"id"`
	Title     string    `json:"title"`
	Keywords  []string  `json:"keywords"`
	ItemCount int       `json:"itemCount"`
	Selected  int       `json:"selected"`
	HasBrief  bool      `json:"hasBrief"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// SaveOpsRun 写入（或覆盖）一次运营任务，返回落盘后的完整记录。
//
// 覆盖时条目整批替换而不是逐条 diff：条目没有稳定身份（服务端每次采集给的 URL
// 集合都可能变），逐条合并只会留下上一次的残留条目，让「这条还在不在」变成
// 一个需要额外状态才能回答的问题。
//
// 这里同时是「草稿转归档」的唯一入口：用户点分析时前端可能正拿着一条草稿的 id
// 回来，走同一条记录把 draft 置回 false 就完成了归档，不新建行、不搬条目。
func SaveOpsRun(database *gorm.DB, input OpsRunInput) (OpsRunDTO, error) {
	if database == nil {
		return OpsRunDTO{}, fmt.Errorf("本地数据库尚未打开")
	}

	runID := strings.TrimSpace(input.ID)
	creating := runID == ""
	if creating {
		generated, err := opsRandomID("ops")
		if err != nil {
			return OpsRunDTO{}, fmt.Errorf("生成任务标识失败: %w", err)
		}
		runID = generated
	}

	title := strings.TrimSpace(input.Title)
	if title == "" {
		title = opsFallbackTitle(input.Keywords)
	}
	if runes := []rune(title); len(runes) > OpsRunTitleChars {
		title = string(runes[:OpsRunTitleChars])
	}

	items := input.Items
	if len(items) > OpsRunMaxItems {
		items = items[:OpsRunMaxItems]
	}

	now := time.Now()
	record := db.OpsRun{
		ID:             runID,
		Title:          title,
		Keywords:       opsToJSON(opsCleanKeywords(input.Keywords)),
		Profile:        strings.TrimSpace(input.Profile),
		DerivedProfile: opsToJSON(input.DerivedProfile),
		Degraded:       opsToJSON(input.Degraded),
		RequestID:      strings.TrimSpace(input.RequestID),
		Brief:          opsToJSON(input.Brief),
		BriefModel:     strings.TrimSpace(input.BriefModel),
		Draft:          false,
		UpdatedAt:      now,
	}
	if creating {
		record.CreatedAt = now
	}

	// 条目先全部转成行，再和任务本体放进同一个事务：
	// 分开写会在「任务已建、条目插入失败」时留下一条看起来正常、点开却是空的任务。
	rows, err := opsItemRows(runID, items, now)
	if err != nil {
		return OpsRunDTO{}, err
	}

	err = database.Transaction(func(tx *gorm.DB) error {
		if creating {
			if err := tx.Create(&record).Error; err != nil {
				return err
			}
		} else {
			// 覆盖：只更新这些列，保留原有 createdAt。
			// draftMeta 一并清空——归档之后那份「现场说明」已经没有读者了，
			// 留着只会在库里积一堆没人查的 JSON。
			result := tx.Model(&db.OpsRun{}).Where("id = ?", runID).Updates(map[string]any{
				"title":          record.Title,
				"keywords":       record.Keywords,
				"profile":        record.Profile,
				"derivedProfile": record.DerivedProfile,
				"degraded":       record.Degraded,
				"requestId":      record.RequestID,
				"brief":          record.Brief,
				"briefModel":     record.BriefModel,
				"draft":          false,
				"draftMeta":      nil,
				"updatedAt":      now,
			})
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected == 0 {
				return fmt.Errorf("任务不存在或已被删除")
			}
			if err := tx.Where("runId = ?", runID).Delete(&db.OpsItem{}).Error; err != nil {
				return err
			}
		}

		if len(rows) > 0 {
			if err := tx.CreateInBatches(&rows, 50).Error; err != nil {
				return fmt.Errorf("保存条目失败: %w", err)
			}
		}
		return nil
	})
	if err != nil {
		return OpsRunDTO{}, err
	}

	return GetOpsRun(database, runID)
}

// opsItemRows 把页面上的条目转成待插入的行。抽出来是因为「归档」与「存草稿」
// 两条写路径都要用它，复制一遍迟早会漏掉某个字段的截断。
func opsItemRows(runID string, items []OpsItemInput, now time.Time) ([]db.OpsItem, error) {
	rows := make([]db.OpsItem, 0, len(items))
	for index, item := range items {
		id, err := opsRandomID("opsitem")
		if err != nil {
			return nil, fmt.Errorf("生成条目标识失败: %w", err)
		}
		rows = append(rows, db.OpsItem{
			ID:          id,
			RunID:       runID,
			Position:    index,
			Title:       opsClipRunes(item.Title, OpsItemTitleChars),
			Summary:     opsClipRunes(item.Summary, OpsItemSummaryChar),
			URL:         strings.TrimSpace(item.URL),
			Platform:    strings.TrimSpace(item.Platform),
			PublishedAt: opsTrimmedPointer(item.PublishedAt),
			Score:       item.Score,
			Signals:     opsToJSON(item.Signals),
			Worth:       item.Worth,
			Angle:       opsTrimmedPointer(item.Angle),
			Heat:        item.Heat,
			Selected:    item.Selected,
			DecisionRaw: opsToJSON(item.DecisionRaw),
			CreatedAt:   now,
		})
	}
	return rows, nil
}

// ─── 未归档的现场（草稿） ─────────────────────────────

// OpsDraftInput 是「还没归档的那批」的完整现场。
//
// 与 OpsRunInput 的区别只在语义，不在表：草稿是同一张表里 draft = true 的那一行。
// Meta 装的是恢复界面要用的琐碎状态，打包成 JSON 存进 draftMeta。
type OpsDraftInput struct {
	// ID 为空表示这是新的一份现场；非空表示覆盖（用户每改一次都在同一条上改）。
	ID         string         `json:"id,omitempty"`
	Title      string         `json:"title"`
	Keywords   []string       `json:"keywords"`
	Profile    string         `json:"profile"`
	Brief      string         `json:"brief"`
	BriefModel string         `json:"briefModel"`
	Meta       map[string]any `json:"meta,omitempty"`
	Items      []OpsItemInput `json:"items"`
}

// OpsDraftDTO 读回来的现场。Brief 单独成字段而不是复用 OpsRun.Brief 那个 JSON：
// 草稿里的简报是模型直接吐出的一段 Markdown 原文，归档之后才包成结构化 JSON。
type OpsDraftDTO struct {
	ID         string         `json:"id"`
	Title      string         `json:"title"`
	Keywords   []string       `json:"keywords"`
	Profile    string         `json:"profile"`
	Brief      string         `json:"brief"`
	BriefModel string         `json:"briefModel"`
	Meta       map[string]any `json:"meta,omitempty"`
	UpdatedAt  time.Time      `json:"updatedAt"`
	Items      []OpsItemDTO   `json:"items"`
}

// SaveOpsDraft 覆盖写入当前这份现场，返回落盘后的记录。
//
// 每次都用同一个 id 覆盖而不是追加：草稿的含义就是「当前这一批」，留多份历史
// 只会让「刷新该恢复哪一份」变成需要额外规则的问题。条目整批替换，理由同 SaveOpsRun。
func SaveOpsDraft(database *gorm.DB, input OpsDraftInput) (OpsDraftDTO, error) {
	if database == nil {
		return OpsDraftDTO{}, fmt.Errorf("本地数据库尚未打开")
	}

	runID := strings.TrimSpace(input.ID)
	creating := runID == ""
	if creating {
		generated, err := opsRandomID("opsdraft")
		if err != nil {
			return OpsDraftDTO{}, fmt.Errorf("生成草稿标识失败: %w", err)
		}
		runID = generated
	}

	title := strings.TrimSpace(input.Title)
	if title == "" {
		title = opsFallbackTitle(input.Keywords)
	}
	title = opsClipRunes(title, OpsRunTitleChars)

	items := input.Items
	if len(items) > OpsRunMaxItems {
		items = items[:OpsRunMaxItems]
	}

	now := time.Now()
	record := db.OpsRun{
		ID:         runID,
		Title:      title,
		Keywords:   opsToJSON(opsCleanKeywords(input.Keywords)),
		Profile:    strings.TrimSpace(input.Profile),
		Brief:      opsToJSON(opsBriefMarkdown(input.Brief)),
		BriefModel: strings.TrimSpace(input.BriefModel),
		Draft:      true,
		DraftMeta:  opsToJSON(input.Meta),
		UpdatedAt:  now,
	}
	if creating {
		record.CreatedAt = now
	}

	rows, err := opsItemRows(runID, items, now)
	if err != nil {
		return OpsDraftDTO{}, err
	}

	err = database.Transaction(func(tx *gorm.DB) error {
		if creating {
			if err := tx.Create(&record).Error; err != nil {
				return err
			}
		} else {
			// 只覆盖草稿。若这一行已经被归档（用户刚好在另一个窗口点了分析），
			// 这里的 RowsAffected 会是 0 —— 不能顺手把它改回 draft = true，
			// 那会把一条已经进历史的任务退回去，看起来像凭空消失了一次分析。
			result := tx.Model(&db.OpsRun{}).Where("id = ? AND draft = ?", runID, true).Updates(map[string]any{
				"title":      record.Title,
				"keywords":   record.Keywords,
				"profile":    record.Profile,
				"brief":      record.Brief,
				"briefModel": record.BriefModel,
				"draftMeta":  record.DraftMeta,
				"updatedAt":  now,
			})
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected == 0 {
				return fmt.Errorf("这份现场已经归档或已被删除")
			}
			if err := tx.Where("runId = ?", runID).Delete(&db.OpsItem{}).Error; err != nil {
				return err
			}
		}

		if len(rows) > 0 {
			if err := tx.CreateInBatches(&rows, 50).Error; err != nil {
				return fmt.Errorf("保存草稿条目失败: %w", err)
			}
		}
		return nil
	})
	if err != nil {
		return OpsDraftDTO{}, err
	}

	draft, err := LoadOpsDraft(database)
	if err != nil {
		return OpsDraftDTO{}, err
	}
	if draft == nil {
		return OpsDraftDTO{}, fmt.Errorf("草稿写入后读不回来")
	}
	return *draft, nil
}

// LoadOpsDraft 读回当前那份现场。没有草稿时返回 (nil, nil) 而不是报错：
// 「这次是干净开局」是最常见的情况，用错误表达它会让每个调用方都要先判一次。
//
// 有多份 draft 时取最新那份：正常流程下只可能有一份（SaveOpsDraft 一直覆盖同一个 id），
// 但历史版本或异常退出可能留下多行，取最新的行为最接近用户预期。
func LoadOpsDraft(database *gorm.DB) (*OpsDraftDTO, error) {
	if database == nil {
		return nil, fmt.Errorf("本地数据库尚未打开")
	}

	var record db.OpsRun
	err := database.Where("draft = ?", true).Order("updatedAt DESC").First(&record).Error
	if err != nil {
		if err == gorm.ErrRecordNotFound {
			return nil, nil
		}
		return nil, err
	}

	var rows []db.OpsItem
	if err := database.Where("runId = ?", record.ID).Order("position ASC").Find(&rows).Error; err != nil {
		return nil, err
	}

	dto := &OpsDraftDTO{
		ID:         record.ID,
		Title:      record.Title,
		Keywords:   opsFromJSON[[]string](record.Keywords),
		Profile:    record.Profile,
		Brief:      opsBriefText(record.Brief),
		BriefModel: record.BriefModel,
		Meta:       opsFromJSON[map[string]any](record.DraftMeta),
		UpdatedAt:  record.UpdatedAt,
		Items:      make([]OpsItemDTO, 0, len(rows)),
	}
	if dto.Keywords == nil {
		dto.Keywords = []string{}
	}

	for _, row := range rows {
		item := OpsItemDTO{
			ID:       row.ID,
			Position: row.Position,
			OpsItemInput: OpsItemInput{
				Title:       row.Title,
				Summary:     row.Summary,
				URL:         row.URL,
				Platform:    row.Platform,
				Score:       row.Score,
				Signals:     opsFromJSON[map[string]any](row.Signals),
				Worth:       row.Worth,
				Heat:        row.Heat,
				Selected:    row.Selected,
				DecisionRaw: opsFromJSON[map[string]any](row.DecisionRaw),
			},
		}
		if row.PublishedAt != nil {
			item.PublishedAt = *row.PublishedAt
		}
		if row.Angle != nil {
			item.Angle = *row.Angle
		}
		dto.Items = append(dto.Items, item)
	}
	return dto, nil
}

// ClearOpsDraft 删掉当前这份现场（用户点了「换一批」或清空）。
//
// 只删 draft 行：已经归档的任务不受影响，这让「清空现场」不会误伤历史。
func ClearOpsDraft(database *gorm.DB) error {
	if database == nil {
		return fmt.Errorf("本地数据库尚未打开")
	}
	var records []db.OpsRun
	if err := database.Where("draft = ?", true).Find(&records).Error; err != nil {
		return err
	}
	if len(records) == 0 {
		return nil
	}
	ids := make([]string, 0, len(records))
	for _, record := range records {
		ids = append(ids, record.ID)
	}
	return database.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("runId IN ?", ids).Delete(&db.OpsItem{}).Error; err != nil {
			return err
		}
		return tx.Where("id IN ?", ids).Delete(&db.OpsRun{}).Error
	})
}

// opsBriefMarkdown 把简报原文包成 JSON 存进 brief 列。
//
// 复用同一列而不是加一列，是因为归档后的读取路径只看 OpsRun.Brief；草稿期的
// 简报是一个 markdown 字段，读的时候由 opsBriefText 拆回来。
func opsBriefMarkdown(markdown string) any {
	trimmed := strings.TrimSpace(markdown)
	if trimmed == "" {
		return nil
	}
	return map[string]any{"markdown": trimmed, "draft": true}
}

// opsBriefText 从 brief 列里取出草稿期的简报原文。结构对不上时返回空串——
// 这列在归档任务里存的是结构化简报，那种行不该被当草稿读出来。
func opsBriefText(raw datatypes.JSON) string {
	value := opsFromJSON[map[string]any](raw)
	if value == nil {
		return ""
	}
	if markdown, ok := value["markdown"].(string); ok {
		return markdown
	}
	return ""
}

// GetOpsRun 读回一次完整任务。任务不存在时返回可读错误（前端据此提示「已被删除」）。
func GetOpsRun(database *gorm.DB, id string) (OpsRunDTO, error) {
	if database == nil {
		return OpsRunDTO{}, fmt.Errorf("本地数据库尚未打开")
	}
	runID := strings.TrimSpace(id)
	if runID == "" {
		return OpsRunDTO{}, fmt.Errorf("任务标识为空")
	}

	var record db.OpsRun
	if err := database.Where("id = ?", runID).First(&record).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			return OpsRunDTO{}, fmt.Errorf("任务不存在或已被删除")
		}
		return OpsRunDTO{}, err
	}

	var rows []db.OpsItem
	if err := database.Where("runId = ?", runID).Order("position ASC").Find(&rows).Error; err != nil {
		return OpsRunDTO{}, err
	}

	dto := OpsRunDTO{
		ID:             record.ID,
		Title:          record.Title,
		Keywords:       opsFromJSON[[]string](record.Keywords),
		Profile:        record.Profile,
		DerivedProfile: opsFromJSON[map[string]any](record.DerivedProfile),
		Degraded:       opsFromJSON[[]string](record.Degraded),
		RequestID:      record.RequestID,
		Brief:          opsFromJSON[map[string]any](record.Brief),
		BriefModel:     record.BriefModel,
		CreatedAt:      record.CreatedAt,
		UpdatedAt:      record.UpdatedAt,
		Items:          make([]OpsItemDTO, 0, len(rows)),
	}
	if dto.Keywords == nil {
		dto.Keywords = []string{}
	}

	for _, row := range rows {
		item := OpsItemDTO{
			ID:       row.ID,
			Position: row.Position,
			OpsItemInput: OpsItemInput{
				Title:       row.Title,
				Summary:     row.Summary,
				URL:         row.URL,
				Platform:    row.Platform,
				Score:       row.Score,
				Signals:     opsFromJSON[map[string]any](row.Signals),
				Worth:       row.Worth,
				Heat:        row.Heat,
				Selected:    row.Selected,
				DecisionRaw: opsFromJSON[map[string]any](row.DecisionRaw),
			},
		}
		if row.PublishedAt != nil {
			item.PublishedAt = *row.PublishedAt
		}
		if row.Angle != nil {
			item.Angle = *row.Angle
		}
		dto.Items = append(dto.Items, item)
	}
	return dto, nil
}

// ListOpsRuns 列出历史任务（新的在前）。只取摘要，不碰条目正文——
// 历史列表动辄几十条，把每条的正文一起拉回来会让首屏慢得莫名其妙。
//
// 只列已归档的：草稿是「正在做的那批」，它有自己的读取入口（LoadOpsDraft），
// 混进历史列表会让用户以为这批已经存过了。
func ListOpsRuns(database *gorm.DB, limit int) ([]OpsRunSummary, error) {
	if database == nil {
		return nil, fmt.Errorf("本地数据库尚未打开")
	}
	if limit <= 0 || limit > OpsRunListLimit {
		limit = OpsRunListLimit
	}

	var records []db.OpsRun
	if err := database.Where("draft = ?", false).Order("createdAt DESC").Limit(limit).Find(&records).Error; err != nil {
		return nil, err
	}
	summaries := make([]OpsRunSummary, 0, len(records))
	if len(records) == 0 {
		return summaries, nil
	}

	ids := make([]string, 0, len(records))
	for _, record := range records {
		ids = append(ids, record.ID)
	}

	// 一次聚合拿齐「条目数 / 选中数」，避免逐条任务各查一次。
	// 列名要显式 tag：GORM 扫进自定义结构时按 schema 的 snake_case 列名匹配，
	// 不加 tag 匹配不上 runId，聚合结果会被挂到一个空键上而看着像「每条任务都是 0 条」。
	type countRow struct {
		RunID    string `gorm:"column:runId"`
		Total    int    `gorm:"column:total"`
		Selected int    `gorm:"column:selected"`
	}
	var counts []countRow
	if err := database.Model(&db.OpsItem{}).
		Select("runId, COUNT(*) as total, SUM(CASE WHEN selected THEN 1 ELSE 0 END) as selected").
		Where("runId IN ?", ids).
		Group("runId").
		Scan(&counts).Error; err != nil {
		return nil, err
	}
	countMap := make(map[string]countRow, len(counts))
	for _, row := range counts {
		countMap[row.RunID] = row
	}

	for _, record := range records {
		row := countMap[record.ID]
		summary := OpsRunSummary{
			ID:        record.ID,
			Title:     record.Title,
			Keywords:  opsFromJSON[[]string](record.Keywords),
			ItemCount: row.Total,
			Selected:  row.Selected,
			HasBrief:  len(record.Brief) > 0,
			CreatedAt: record.CreatedAt,
			UpdatedAt: record.UpdatedAt,
		}
		if summary.Keywords == nil {
			summary.Keywords = []string{}
		}
		summaries = append(summaries, summary)
	}
	return summaries, nil
}

// DeleteOpsRun 删掉一次任务及其条目。条目一起删，不留孤儿行。
func DeleteOpsRun(database *gorm.DB, id string) error {
	if database == nil {
		return fmt.Errorf("本地数据库尚未打开")
	}
	runID := strings.TrimSpace(id)
	if runID == "" {
		return fmt.Errorf("任务标识为空")
	}
	return database.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("runId = ?", runID).Delete(&db.OpsItem{}).Error; err != nil {
			return err
		}
		result := tx.Where("id = ?", runID).Delete(&db.OpsRun{})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return fmt.Errorf("任务不存在或已被删除")
		}
		return nil
	})
}

// SaveOpsBrief 只更新蒸馏产出，不动采集与分析结果。
//
// 单独一个入口是因为蒸馏发生在前两步之后很久（用户可能第二天才点），
// 走整条 SaveOpsRun 会让前端必须把几十条条目回传一遍才能存一段简报。
func SaveOpsBrief(database *gorm.DB, id string, brief map[string]any, model string) (OpsRunDTO, error) {
	if database == nil {
		return OpsRunDTO{}, fmt.Errorf("本地数据库尚未打开")
	}
	runID := strings.TrimSpace(id)
	if runID == "" {
		return OpsRunDTO{}, fmt.Errorf("任务标识为空")
	}
	if brief == nil {
		return OpsRunDTO{}, fmt.Errorf("简报内容为空")
	}

	result := database.Model(&db.OpsRun{}).Where("id = ?", runID).Updates(map[string]any{
		"brief":      opsToJSON(brief),
		"briefModel": strings.TrimSpace(model),
		"updatedAt":  time.Now(),
	})
	if result.Error != nil {
		return OpsRunDTO{}, result.Error
	}
	if result.RowsAffected == 0 {
		return OpsRunDTO{}, fmt.Errorf("任务不存在或已被删除")
	}
	return GetOpsRun(database, runID)
}

// opsClipRunes 按字符（而不是字节）截断：中文按 rune 截才不会切出半个字。
func opsClipRunes(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit])
}

// opsTrimmedPointer 把「去空白后可能为空」的字符串转成可空列值。
// 空串写进库会变成「有这个值，值是空」，读回来分不清「没填」与「填了空」。
func opsTrimmedPointer(value string) *string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func opsRandomID(prefix string) (string, error) {
	buffer := make([]byte, 12)
	if _, err := rand.Read(buffer); err != nil {
		return "", err
	}
	return prefix + "-" + hex.EncodeToString(buffer), nil
}

// opsFallbackTitle 在用户没给标题时用关键词拼一个，省得历史列表里全是空行。
func opsFallbackTitle(keywords []string) string {
	cleaned := opsCleanKeywords(keywords)
	if len(cleaned) == 0 {
		return "未命名运营任务"
	}
	return strings.Join(cleaned, " · ")
}

func opsCleanKeywords(raw []string) []string {
	cleaned := make([]string, 0, len(raw))
	seen := make(map[string]struct{}, len(raw))
	for _, value := range raw {
		text := strings.TrimSpace(value)
		if text == "" {
			continue
		}
		if _, ok := seen[text]; ok {
			continue
		}
		seen[text] = struct{}{}
		cleaned = append(cleaned, text)
	}
	return cleaned
}

// opsToJSON 把任意值转成数据库列。nil / 空值统一写 NULL，
// 免得库里出现一堆 "null" 字符串让 len(column) > 0 的判断失真。
func opsToJSON(value any) datatypes.JSON {
	if value == nil {
		return nil
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return nil
	}
	if string(encoded) == "null" {
		return nil
	}
	return datatypes.JSON(encoded)
}

// opsFromJSON 解回具体类型。解不动时回零值而不报错：存档里的历史行可能是
// 旧版本写的，读历史不该因为一列格式不对就整条失败。
func opsFromJSON[T any](raw datatypes.JSON) T {
	var zero T
	if len(raw) == 0 {
		return zero
	}
	var value T
	if err := json.Unmarshal(raw, &value); err != nil {
		return zero
	}
	return value
}
