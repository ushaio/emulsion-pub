package ops

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"

	"mo-gallery-desktop/db"
)

// 「个人画像」的本地存档（editor-ai.db 的 PersonalProfile 单行表）。
//
// 存本地而不是云端站点设置：画像由设置页手工维护、由「读文章生成」覆写、还会被运营页
// 当成账号定位的底稿，三件事都在本机；云端 settings 需要站点会话，MO云 模式下不一定有。
//
// 与 services/ops/ops.go 分开：那边是「一次任务的存档」，这边是「我是谁」的长期资料，
// 生命周期完全不同（任务可以删，画像不该因为删了一次任务就没了）。
const (
	// PersonalProfileID 是单行表的主键：桌面端只有一个使用者。
	PersonalProfileID = "default"

	ProfileNameChars     = 80
	ProfileHeadlineChars = 200
	ProfileAudienceChars = 400
	ProfileToneChars     = 200
	ProfileBioChars      = 12000
	ProfileTopicsMax     = 12
	ProfileTopicChars    = 40
)

// PersonalProfileInput 是前端回传的画像。空字段表示「清空这一项」。
//
// GeneratedAt 空串表示「这次没有新的生成记录」：手工编辑不清掉上一次的生成时间，
// 否则改个错别字就会把「上次生成于…」抹掉。
type PersonalProfileInput struct {
	DisplayName string         `json:"displayName"`
	Headline    string         `json:"headline"`
	Audience    string         `json:"audience"`
	Topics      []string       `json:"topics"`
	Tone        string         `json:"tone"`
	Bio         string         `json:"bio"`
	Source      string         `json:"source"`
	SourceMeta  map[string]any `json:"sourceMeta,omitempty"`
	GeneratedAt string         `json:"generatedAt,omitempty"`
}

// PersonalProfileDTO 是读回的画像。没有任何记录时返回空画像（ID 已填好），
// 而不是报错——「还没写过」是首次进入设置页的正常状态。
type PersonalProfileDTO struct {
	ID          string         `json:"id"`
	DisplayName string         `json:"displayName"`
	Headline    string         `json:"headline"`
	Audience    string         `json:"audience"`
	Topics      []string       `json:"topics"`
	Tone        string         `json:"tone"`
	Bio         string         `json:"bio"`
	Source      string         `json:"source"`
	SourceMeta  map[string]any `json:"sourceMeta,omitempty"`
	GeneratedAt string         `json:"generatedAt,omitempty"`
	CreatedAt   time.Time      `json:"createdAt"`
	UpdatedAt   time.Time      `json:"updatedAt"`
}

func profileCleanTopics(raw []string) []string {
	cleaned := make([]string, 0, len(raw))
	seen := make(map[string]struct{}, len(raw))
	for _, value := range raw {
		text := strings.TrimSpace(value)
		if text == "" {
			continue
		}
		text = opsClipRunes(text, ProfileTopicChars)
		if _, ok := seen[text]; ok {
			continue
		}
		seen[text] = struct{}{}
		cleaned = append(cleaned, text)
		if len(cleaned) >= ProfileTopicsMax {
			break
		}
	}
	return cleaned
}

func profileDTO(row db.PersonalProfile) PersonalProfileDTO {
	dto := PersonalProfileDTO{
		ID:          row.ID,
		DisplayName: row.DisplayName,
		Headline:    row.Headline,
		Audience:    row.Audience,
		Topics:      opsFromJSON[[]string](row.Topics),
		Tone:        row.Tone,
		Bio:         row.Bio,
		Source:      row.Source,
		SourceMeta:  opsFromJSON[map[string]any](row.SourceMeta),
		CreatedAt:   row.CreatedAt,
		UpdatedAt:   row.UpdatedAt,
	}
	if dto.Topics == nil {
		dto.Topics = []string{}
	}
	if row.GeneratedAt != nil {
		dto.GeneratedAt = row.GeneratedAt.Format(time.RFC3339)
	}
	return dto
}

// GetPersonalProfile 读回画像。没有记录时返回空画像（不报错）。
func GetPersonalProfile(database *gorm.DB) (PersonalProfileDTO, error) {
	if database == nil {
		return PersonalProfileDTO{}, fmt.Errorf("本地数据库尚未打开")
	}
	var row db.PersonalProfile
	err := database.Where("id = ?", PersonalProfileID).First(&row).Error
	if err != nil {
		if err == gorm.ErrRecordNotFound {
			return PersonalProfileDTO{ID: PersonalProfileID, Topics: []string{}}, nil
		}
		return PersonalProfileDTO{}, err
	}
	return profileDTO(row), nil
}

// SavePersonalProfile 覆盖保存画像（单行 upsert）。
func SavePersonalProfile(database *gorm.DB, input PersonalProfileInput) (PersonalProfileDTO, error) {
	if database == nil {
		return PersonalProfileDTO{}, fmt.Errorf("本地数据库尚未打开")
	}

	source := strings.TrimSpace(input.Source)
	if source != "articles" {
		// 未知来源一律当手工：界面只认这两种，脏值不该被原样写回。
		source = "manual"
	}

	var generatedAt *time.Time
	if trimmed := strings.TrimSpace(input.GeneratedAt); trimmed != "" {
		parsed, err := time.Parse(time.RFC3339, trimmed)
		if err != nil {
			return PersonalProfileDTO{}, fmt.Errorf("生成时间格式不对：%q", trimmed)
		}
		generatedAt = &parsed
	}

	now := time.Now()
	record := db.PersonalProfile{
		ID:          PersonalProfileID,
		DisplayName: opsClipRunes(strings.TrimSpace(input.DisplayName), ProfileNameChars),
		Headline:    opsClipRunes(strings.TrimSpace(input.Headline), ProfileHeadlineChars),
		Audience:    opsClipRunes(strings.TrimSpace(input.Audience), ProfileAudienceChars),
		Topics:      opsToJSON(profileCleanTopics(input.Topics)),
		Tone:        opsClipRunes(strings.TrimSpace(input.Tone), ProfileToneChars),
		Bio:         opsClipRunes(strings.TrimSpace(input.Bio), ProfileBioChars),
		Source:      source,
		SourceMeta:  opsToJSON(input.SourceMeta),
		GeneratedAt: generatedAt,
		UpdatedAt:   now,
	}

	var existing db.PersonalProfile
	err := database.Where("id = ?", PersonalProfileID).First(&existing).Error
	switch {
	case err == nil:
		// 没带新的生成时间就沿用旧的：GeneratedAt 是「最近一次由文章生成」的历史事实，
		// 手工改几个字段不该抹掉它。
		if record.GeneratedAt == nil {
			record.GeneratedAt = existing.GeneratedAt
		}
		// SourceMeta 同理：只改正文时不该把「依据了哪几篇文章」清空。
		if len(input.SourceMeta) == 0 {
			record.SourceMeta = existing.SourceMeta
		}
		if updateErr := database.Model(&db.PersonalProfile{}).Where("id = ?", PersonalProfileID).Updates(map[string]any{
			"displayName": record.DisplayName,
			"headline":    record.Headline,
			"audience":    record.Audience,
			"topics":      record.Topics,
			"tone":        record.Tone,
			"bio":         record.Bio,
			"source":      record.Source,
			"sourceMeta":  record.SourceMeta,
			"generatedAt": record.GeneratedAt,
			"updatedAt":   now,
		}).Error; updateErr != nil {
			return PersonalProfileDTO{}, fmt.Errorf("保存画像失败: %w", updateErr)
		}
	case errors.Is(err, gorm.ErrRecordNotFound):
		record.CreatedAt = now
		if createErr := database.Create(&record).Error; createErr != nil {
			return PersonalProfileDTO{}, fmt.Errorf("保存画像失败: %w", createErr)
		}
	default:
		return PersonalProfileDTO{}, err
	}

	return GetPersonalProfile(database)
}
