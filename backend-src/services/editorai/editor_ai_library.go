package editorai

import (
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"mo-gallery-desktop/db"
)

// AI 资源库：对话里产生的素材留在这里给下一个动作当输入（再提问、写进文章、存进相册）。
//
// 分工是产品定的：**图片自动收、文本手动剪藏**。图片是模型的产物，用户不会记得逐张去存；
// 文本是阅读中的判断，只有用户自己知道要哪一段，所以由选中后浮出的工具栏负责送来。
const (
	AiLibraryKindImage = "image"
	AiLibraryKindText  = "text"

	AiLibrarySourceAuto   = "auto"
	AiLibrarySourceManual = "manual"

	// 右栏一屏能看的条数就这么多。素材是「随手攒的」，翻页需求远小于会话列表，
	// 与其做一个永远点不到底的「加载更多」，不如把上限摆在这里。
	maxAiLibraryPageSize   = 200
	maxAiLibraryTitleRunes = 120
)

// AiLibraryItemDTO 是给界面的一条素材。
//
// URL 已经按**当前**进程的端口改写：库里存的是写入那一刻的回环地址，应用重启后旧端口
// 已经没人监听，不改写就是一张打不开的图（与消息 metadata 同一套处理）。
type AiLibraryItemDTO struct {
	ID              string `json:"id"`
	ScopeID         string `json:"scopeId"`
	Workspace       string `json:"workspace"`
	WorkspaceTarget string `json:"workspaceTarget"`
	ConversationID  string `json:"conversationId,omitempty"`
	MessageID       string `json:"messageId,omitempty"`
	Kind            string `json:"kind"`
	Title           string `json:"title,omitempty"`
	Text            string `json:"text,omitempty"`
	URL             string `json:"url,omitempty"`
	Source          string `json:"source"`
	Pinned          bool   `json:"pinned"`
	CreatedAt       string `json:"createdAt"`
}

// AiLibraryItemCreateInput 是手动剪藏进来的一条素材。
type AiLibraryItemCreateInput struct {
	Workspace       string `json:"workspace,omitempty"`
	WorkspaceTarget string `json:"workspaceTarget,omitempty"`
	ConversationID  string `json:"conversationId,omitempty"`
	MessageID       string `json:"messageId,omitempty"`
	Kind            string `json:"kind"`
	Title           string `json:"title,omitempty"`
	Text            string `json:"text,omitempty"`
	URL             string `json:"url,omitempty"`
}

// ListLibraryItems 读一页素材。
//
// workspace 是「筛哪一栏」：空串＝不筛（右栏的「全部」），非空必须是已知工作区。
// kind 同理，空串＝图片与文本都要。
func (s *EditorAiService) ListLibraryItems(_ string, scopeID, workspace, kind string, offset, limit int) ([]AiLibraryItemDTO, error) {
	if strings.TrimSpace(scopeID) == "" {
		return nil, errors.New("scopeId 必填")
	}
	if limit <= 0 || limit > maxAiLibraryPageSize {
		limit = maxAiLibraryPageSize
	}
	if offset < 0 {
		offset = 0
	}

	query := s.persistenceDB().Model(&db.AiLibraryItem{}).Where("scopeId = ?", scopeID)
	if strings.TrimSpace(workspace) != "" {
		normalized, err := normalizeAiWorkspace(workspace)
		if err != nil {
			return nil, err
		}
		// 显式写列名而不是把条件塞进 struct：GORM 会跳过零值字段，`workspace = ''`
		// 这种「就要未分组的」查询在 struct 条件下会静默变成「不过滤」。
		query = query.Where(`"workspace" = ?`, normalized)
	}
	if strings.TrimSpace(kind) != "" {
		normalized, err := normalizeAiLibraryKind(kind)
		if err != nil {
			return nil, err
		}
		query = query.Where(`"kind" = ?`, normalized)
	}

	var rows []db.AiLibraryItem
	if err := query.Order("pinned DESC, createdAt DESC").Offset(offset).Limit(limit).Find(&rows).Error; err != nil {
		return nil, fmt.Errorf("读取 AI 资源库失败: %w", err)
	}
	items := make([]AiLibraryItemDTO, 0, len(rows))
	for _, row := range rows {
		items = append(items, s.toLibraryItemDTO(row))
	}
	return items, nil
}

// CreateLibraryItem 手动收一条素材（当前只有用户剪藏的文本走这里；图片由对话自动收）。
func (s *EditorAiService) CreateLibraryItem(_ string, scopeID string, input AiLibraryItemCreateInput) (*AiLibraryItemDTO, error) {
	if strings.TrimSpace(scopeID) == "" {
		return nil, errors.New("scopeId 必填")
	}
	kind, err := normalizeAiLibraryKind(input.Kind)
	if err != nil {
		return nil, err
	}
	workspace, err := normalizeAiWorkspace(input.Workspace)
	if err != nil {
		return nil, err
	}
	target := ""
	if strings.TrimSpace(input.WorkspaceTarget) != "" {
		target, err = normalizeAiWorkspaceTarget(workspace, input.WorkspaceTarget)
		if err != nil {
			return nil, err
		}
	}

	text := strings.TrimSpace(input.Text)
	url := strings.TrimSpace(input.URL)
	switch kind {
	case AiLibraryKindText:
		if text == "" {
			return nil, errors.New("剪藏的文本不能为空")
		}
	case AiLibraryKindImage:
		if url == "" {
			return nil, errors.New("图片地址不能为空")
		}
	}

	item := db.AiLibraryItem{
		ID:              cuid(),
		ScopeID:         scopeID,
		Workspace:       workspace,
		WorkspaceTarget: target,
		ConversationID:  strings.TrimSpace(input.ConversationID),
		MessageID:       strings.TrimSpace(input.MessageID),
		Kind:            kind,
		Title:           truncateRunes(strings.TrimSpace(input.Title), maxAiLibraryTitleRunes),
		Text:            text,
		URL:             url,
		Source:          AiLibrarySourceManual,
	}
	if err := s.persistenceDB().Transaction(func(tx *gorm.DB) error {
		if kind == AiLibraryKindText && item.Title == "" {
			var titles []string
			if err := tx.Model(&db.AiLibraryItem{}).Where("scopeId = ? AND kind = ?", scopeID, AiLibraryKindText).Pluck("title", &titles).Error; err != nil {
				return err
			}
			next := 1
			for _, title := range titles {
				suffix, numbered := strings.CutPrefix(title, "文本")
				if !numbered {
					continue
				}
				number, err := strconv.Atoi(suffix)
				if err == nil && number >= next && strconv.Itoa(number) == suffix {
					next = number + 1
				}
			}
			item.Title = "文本" + strconv.Itoa(next)
		}
		return tx.Create(&item).Error
	}); err != nil {
		return nil, fmt.Errorf("写入 AI 资源库失败: %w", err)
	}
	dto := s.toLibraryItemDTO(item)
	return &dto, nil
}

// DeleteLibraryItem 移出一条素材。素材是「攒下来备用的」，删错了大不了再从对话里收一次，
// 所以不做二次确认也不做软删除——留在库里的是那条消息，不是这条素材。
func (s *EditorAiService) DeleteLibraryItem(_ string, id string) error {
	if strings.TrimSpace(id) == "" {
		return errors.New("id 必填")
	}
	result := s.persistenceDB().Where("id = ?", id).Delete(&db.AiLibraryItem{})
	if result.Error != nil {
		return fmt.Errorf("移除素材失败: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return errors.New("素材不存在")
	}
	return nil
}

func (s *EditorAiService) RenameLibraryItem(_ string, id, title string) (string, error) {
	if strings.TrimSpace(id) == "" {
		return "", errors.New("id 必填")
	}
	title = strings.Join(strings.Fields(title), " ")
	if title == "" {
		return "", errors.New("标题不能为空")
	}
	if len([]rune(title)) > maxAiLibraryTitleRunes {
		return "", fmt.Errorf("标题不能超过 %d 个字符", maxAiLibraryTitleRunes)
	}
	result := s.persistenceDB().Model(&db.AiLibraryItem{}).Where("id = ?", id).Update("title", title)
	if result.Error != nil {
		return "", fmt.Errorf("修改素材标题失败: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return "", errors.New("素材不存在")
	}
	return title, nil
}

// PinLibraryItem 置顶 / 取消置顶。右栏按「置顶优先、其余按收集时间倒序」排。
func (s *EditorAiService) PinLibraryItem(_ string, id string, pinned bool) (*AiLibraryItemDTO, error) {
	if strings.TrimSpace(id) == "" {
		return nil, errors.New("id 必填")
	}
	if err := s.persistenceDB().Model(&db.AiLibraryItem{}).Where("id = ?", id).Update("pinned", pinned).Error; err != nil {
		return nil, fmt.Errorf("置顶素材失败: %w", err)
	}
	var row db.AiLibraryItem
	if err := s.persistenceDB().Where("id = ?", id).First(&row).Error; err != nil {
		return nil, errors.New("素材不存在")
	}
	dto := s.toLibraryItemDTO(row)
	return &dto, nil
}

// collectLibraryImages 把一条助手消息里生成的图片收进 AI 资源库。
//
// 只认「助手 + 有 metadata.images」：用户自己贴上来的图是输入而不是对话的产物。同一张图
// 被收两遍（一轮回答可能先落一次部分内容、再落一次终稿）由 (messageId, url) 上的部分
// 唯一索引挡掉；这里用 ON CONFLICT DO NOTHING 而不是「先查后写」——少一次往返，也不会在
// 两次调用交错时漏。
//
// 调用方是 FinishMessage，收集失败不该把那条已经落地的消息一起拖下水，所以它的错误由
// 调用方吞掉：素材丢了下一次还能再收，消息卡住用户看到的是「回答没结束」。
func (s *EditorAiService) collectLibraryImages(message db.AiMessage, raw json.RawMessage) error {
	if message.Role != "assistant" {
		return nil
	}
	urls := messageImageURLs(raw)
	if len(urls) == 0 {
		return nil
	}

	var conversation db.AiConversation
	if err := s.persistenceDB().Where("id = ?", message.ConversationID).First(&conversation).Error; err != nil {
		return fmt.Errorf("读取素材所属对话失败: %w", err)
	}
	// 归属取对话当下的工作区；落点单独存在目标列上，右栏的「范围」显示的也是它。
	workspace := conversation.Workspace
	if _, err := normalizeAiWorkspace(workspace); err != nil {
		workspace = ""
	}
	conversationTitle := ""
	if conversation.Title != nil {
		conversationTitle = strings.TrimSpace(*conversation.Title)
	}

	items := make([]db.AiLibraryItem, 0, len(urls))
	for index, url := range urls {
		title := fmt.Sprintf("图片 %d", index+1)
		if conversationTitle != "" {
			// 标题带上来源对话：右栏里十几张图长得很像，只靠「图片 3」分不清哪张是哪轮。
			title = fmt.Sprintf("%s · 图片 %d", conversationTitle, index+1)
		}
		items = append(items, db.AiLibraryItem{
			ID:              cuid(),
			ScopeID:         conversation.ScopeID,
			Workspace:       workspace,
			WorkspaceTarget: conversation.WorkspaceTarget,
			ConversationID:  message.ConversationID,
			MessageID:       message.ID,
			Kind:            AiLibraryKindImage,
			Title:           truncateRunes(title, maxAiLibraryTitleRunes),
			URL:             url,
			Source:          AiLibrarySourceAuto,
		})
	}
	return s.persistenceDB().Clauses(clause.OnConflict{DoNothing: true}).Create(&items).Error
}

// messageImageURLs 取出消息 metadata 里的图片引用，与前端 images.ts 的 getMessageImages
// 同一口径：数组元素既可能是字符串，也可能是带 photoId 的对象（生成图片时写的就是对象）。
func messageImageURLs(raw json.RawMessage) []string {
	if len(raw) == 0 {
		return nil
	}
	var meta struct {
		Images []json.RawMessage `json:"images"`
	}
	if err := json.Unmarshal(raw, &meta); err != nil {
		return nil
	}
	urls := make([]string, 0, len(meta.Images))
	for _, item := range meta.Images {
		var plain string
		if err := json.Unmarshal(item, &plain); err == nil {
			if trimmed := strings.TrimSpace(plain); trimmed != "" {
				urls = append(urls, trimmed)
			}
			continue
		}
		var reference struct {
			URL string `json:"url"`
		}
		if err := json.Unmarshal(item, &reference); err == nil {
			if trimmed := strings.TrimSpace(reference.URL); trimmed != "" {
				urls = append(urls, trimmed)
			}
		}
	}
	return urls
}

func (s *EditorAiService) toLibraryItemDTO(item db.AiLibraryItem) AiLibraryItemDTO {
	url := item.URL
	if url != "" && s.httpPort > 0 {
		if rewritten, changed := rewriteLoopbackInputImageURL(url, s.httpPort); changed {
			url = rewritten
		}
	}
	return AiLibraryItemDTO{
		ID:              item.ID,
		ScopeID:         item.ScopeID,
		Workspace:       item.Workspace,
		WorkspaceTarget: item.WorkspaceTarget,
		ConversationID:  item.ConversationID,
		MessageID:       item.MessageID,
		Kind:            item.Kind,
		Title:           item.Title,
		Text:            item.Text,
		URL:             url,
		Source:          item.Source,
		Pinned:          item.Pinned,
		CreatedAt:       item.CreatedAt.Format(time.RFC3339Nano),
	}
}

func normalizeAiLibraryKind(kind string) (string, error) {
	switch strings.TrimSpace(kind) {
	case AiLibraryKindImage, AiLibraryKindText:
		return strings.TrimSpace(kind), nil
	}
	return "", fmt.Errorf("未知的素材类型: %s", kind)
}

func truncateRunes(text string, limit int) string {
	if limit <= 0 {
		return text
	}
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit])
}
