package ops

import (
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"

	"mo-gallery-desktop/db"
)

// 内容日历的排期存储（editor-ai.db 的 OpsPlan 表）。
//
// 与 services/ops/ops.go 分开：那边是「一次采集/分析任务的存档」，这边是「哪天发」的
// 安排。两者唯一的联系是 RunID —— 排期可以指向某个任务里的素材，但任务被删掉时
// 排期**不跟着删**：用户可能只是想清掉一次失败的采集，日历上已经定好的发布计划
// 不该跟着消失（删任务时排期退回手写条目，标题与链接本身就是快照）。
const (
	OpsPlanTitleChars   = 300
	OpsPlanNoteChars    = 500
	OpsPlanURLChars     = 2000
	OpsPlanPlatformChar = 64
	OpsPlanListLimit    = 500
)

// OpsPlanInput 是前端回传的一条排期。ID 为空表示新建。
type OpsPlanInput struct {
	ID       string `json:"id,omitempty"`
	RunID    string `json:"runId,omitempty"`
	Title    string `json:"title"`
	URL      string `json:"url,omitempty"`
	Platform string `json:"platform,omitempty"`
	PlanDate string `json:"planDate"`
	Note     string `json:"note,omitempty"`
	Done     bool   `json:"done"`
}

// OpsPlanDTO 是读回的一条排期。
type OpsPlanDTO struct {
	ID        string    `json:"id"`
	RunID     string    `json:"runId,omitempty"`
	Title     string    `json:"title"`
	URL       string    `json:"url,omitempty"`
	Platform  string    `json:"platform,omitempty"`
	PlanDate  string    `json:"planDate"`
	Note      string    `json:"note,omitempty"`
	Done      bool      `json:"done"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

/**
 * 日期只认 YYYY-MM-DD。
 *
 * 用 `ParseInLocation` 而不是 `Parse`：后者按 UTC 解析，「2026-10-21」在 UTC+8 的
 * 机器上会被理解成当地 08:00，再格式化回来还是同一天，但只要代码里出现一次
 * `AddDate` / `UTC()` 就会跨日。日期本身没有时区，按本地解析可避免这类偏移。
 */
func opsPlanDate(value string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "", fmt.Errorf("排期日期不能为空")
	}
	parsed, err := time.ParseInLocation("2006-01-02", trimmed, time.Local)
	if err != nil {
		return "", fmt.Errorf("排期日期必须是 YYYY-MM-DD：%q", trimmed)
	}
	return parsed.Format("2006-01-02"), nil
}

func opsPlanDTO(row db.OpsPlan) OpsPlanDTO {
	return OpsPlanDTO{
		ID:        row.ID,
		RunID:     row.RunID,
		Title:     row.Title,
		URL:       row.URL,
		Platform:  row.Platform,
		PlanDate:  row.PlanDate,
		Note:      row.Note,
		Done:      row.Done,
		CreatedAt: row.CreatedAt,
		UpdatedAt: row.UpdatedAt,
	}
}

// ListOpsPlans 按日期升序返回排期。from / to 为空表示不限（传 YYYY-MM-DD）。
//
// 日历一次只显示一个月，但默认也允许全量取：排期是几十条量级，多取一点比
// 「翻页时再请求一次、翻回来又要等」更省事；上限 500 条兜底。
func ListOpsPlans(database *gorm.DB, from string, to string) ([]OpsPlanDTO, error) {
	if database == nil {
		return nil, fmt.Errorf("本地数据库尚未打开")
	}

	query := database.Model(&db.OpsPlan{})
	if strings.TrimSpace(from) != "" {
		normalized, err := opsPlanDate(from)
		if err != nil {
			return nil, err
		}
		query = query.Where("planDate >= ?", normalized)
	}
	if strings.TrimSpace(to) != "" {
		normalized, err := opsPlanDate(to)
		if err != nil {
			return nil, err
		}
		query = query.Where("planDate <= ?", normalized)
	}

	var rows []db.OpsPlan
	if err := query.Order("planDate ASC").Order("createdAt ASC").Limit(OpsPlanListLimit).Find(&rows).Error; err != nil {
		return nil, err
	}

	plans := make([]OpsPlanDTO, 0, len(rows))
	for _, row := range rows {
		plans = append(plans, opsPlanDTO(row))
	}
	return plans, nil
}

// SaveOpsPlan 新建或更新一条排期，返回落盘后的记录。
//
// 更新走「按 id 覆盖可编辑字段」而不是整条 Delete+Create：id 稳定，前端拖拽改期时
// 只要回传同一个 id，不必先删后建（那样中途失败会丢排期）。
func SaveOpsPlan(database *gorm.DB, input OpsPlanInput) (OpsPlanDTO, error) {
	if database == nil {
		return OpsPlanDTO{}, fmt.Errorf("本地数据库尚未打开")
	}

	planDate, err := opsPlanDate(input.PlanDate)
	if err != nil {
		return OpsPlanDTO{}, err
	}

	title := opsClipRunes(strings.TrimSpace(input.Title), OpsPlanTitleChars)
	url := strings.TrimSpace(input.URL)
	if len([]rune(url)) > OpsPlanURLChars {
		url = string([]rune(url)[:OpsPlanURLChars])
	}
	if title == "" && url == "" {
		return OpsPlanDTO{}, fmt.Errorf("排期至少要有标题或原文链接")
	}
	if title == "" {
		title = "未命名选题"
	}

	now := time.Now()
	record := db.OpsPlan{
		RunID:     strings.TrimSpace(input.RunID),
		Title:     title,
		URL:       url,
		Platform:  opsClipRunes(strings.TrimSpace(input.Platform), OpsPlanPlatformChar),
		PlanDate:  planDate,
		Note:      opsClipRunes(strings.TrimSpace(input.Note), OpsPlanNoteChars),
		Done:      input.Done,
		UpdatedAt: now,
	}

	planID := strings.TrimSpace(input.ID)
	if planID == "" {
		generated, idErr := opsRandomID("opsplan")
		if idErr != nil {
			return OpsPlanDTO{}, fmt.Errorf("生成排期标识失败: %w", idErr)
		}
		record.ID = generated
		record.CreatedAt = now
		if err := database.Create(&record).Error; err != nil {
			return OpsPlanDTO{}, fmt.Errorf("保存排期失败: %w", err)
		}
		return opsPlanDTO(record), nil
	}

	result := database.Model(&db.OpsPlan{}).Where("id = ?", planID).Updates(map[string]any{
		"runId":     record.RunID,
		"title":     record.Title,
		"url":       record.URL,
		"platform":  record.Platform,
		"planDate":  record.PlanDate,
		"note":      record.Note,
		"done":      record.Done,
		"updatedAt": now,
	})
	if result.Error != nil {
		return OpsPlanDTO{}, result.Error
	}
	if result.RowsAffected == 0 {
		return OpsPlanDTO{}, fmt.Errorf("排期不存在或已被删除")
	}

	var saved db.OpsPlan
	if err := database.Where("id = ?", planID).First(&saved).Error; err != nil {
		return OpsPlanDTO{}, err
	}
	return opsPlanDTO(saved), nil
}

// DeleteOpsPlan 删掉一条排期。
func DeleteOpsPlan(database *gorm.DB, id string) error {
	if database == nil {
		return fmt.Errorf("本地数据库尚未打开")
	}
	planID := strings.TrimSpace(id)
	if planID == "" {
		return fmt.Errorf("排期标识为空")
	}
	result := database.Where("id = ?", planID).Delete(&db.OpsPlan{})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return fmt.Errorf("排期不存在或已被删除")
	}
	return nil
}
