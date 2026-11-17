package local_library

import (
	"database/sql"
	"errors"
	"os"
	"strings"
)

// BrowserBridgeImport 是给浏览器扩展用的导入入口。
//
// 与 ImportFiles 的区别：
//  1. 先按 path_key 查重 —— 扩展会算好 SHA-256 并把短哈希嵌进文件名，
//     同一张图重复采集时文件名相同，这里直接返回既有资产，不产生第二个文件。
//  2. 需要逐级创建目录时由调用方（browser bridge）负责，这里只保证目标目录存在。
//  3. 导入成功后写入来源说明与标签。
//
// 之所以不直接扩展 ImportFiles：那个函数是 Wails 绑定给前端用的，签名改动
// 会波及渲染层；这里保持它不动，另开一条语义更明确的路径。
type BrowserBridgeImportRequest struct {
	// Folder 是资源库内相对路径，空串表示根目录。
	Folder string
	// FileName 必须已包含短哈希后缀，由扩展侧生成。
	FileName string
	// AbsolutePath 是已经落到磁盘上的临时文件路径。
	AbsolutePath string
	// SourceNote 写入资产 notes，形如「来源：标题\nURL」。
	SourceNote string
	// Tags 是要打上的标签名（不存在的会被忽略）。
	Tags []string
	// MarkFavorite 是否标记为收藏。
	MarkFavorite bool
}

type BrowserBridgeImportResult struct {
	Status       string `json:"status"` // imported | duplicate
	AssetID      string `json:"assetId"`
	RelativePath string `json:"relativePath"`
}

// LookupAssetByRelativePath 按相对路径查资产，用于导入前查重。
// 返回空 AssetID 表示不存在。
func (m *Manager) LookupAssetByRelativePath(relativePath string) (AssetID, string, error) {
	normalized, pathKey, err := normalizeRelative(relativePath)
	if err != nil {
		return "", "", err
	}
	if string(normalized) == "" {
		return "", "", nil
	}

	session, err := m.requireAvailableSession()
	if err != nil {
		return "", "", err
	}

	var id string
	queryErr := session.store.db.QueryRowContext(
		session.ctx,
		`SELECT id FROM assets WHERE path_key=? AND availability='active'`,
		pathKey,
	).Scan(&id)
	if queryErr != nil {
		// sql.ErrNoRows 是正常情况（没查重命中），其余错误交给调用方判断。
		if errors.Is(queryErr, sql.ErrNoRows) {
			return "", string(normalized), nil
		}
		return "", "", queryErr
	}
	return AssetID(id), string(normalized), nil
}

// ImportForBrowserBridge 执行浏览器扩展的投递。
func (m *Manager) ImportForBrowserBridge(req BrowserBridgeImportRequest) (BrowserBridgeImportResult, error) {
	fileName := strings.TrimSpace(req.FileName)
	if fileName == "" {
		return BrowserBridgeImportResult{}, newError(ErrInvalidPath, "文件名不能为空", nil)
	}
	if strings.ContainsAny(fileName, "/\\") {
		return BrowserBridgeImportResult{}, newError(ErrInvalidPath, "文件名不能包含路径分隔符", nil)
	}

	// 目标相对路径
	targetRelative := fileName
	if folder := strings.TrimSpace(req.Folder); folder != "" {
		targetRelative = strings.TrimSuffix(folder, "/") + "/" + fileName
	}

	// 查重：文件名带短哈希，同名即同内容
	existingID, normalized, err := m.LookupAssetByRelativePath(targetRelative)
	if err != nil {
		return BrowserBridgeImportResult{}, err
	}
	if existingID != "" {
		return BrowserBridgeImportResult{
			Status:       "duplicate",
			AssetID:      string(existingID),
			RelativePath: normalized,
		}, nil
	}

	// 目标目录必须存在
	destination := ""
	if folder := strings.TrimSpace(req.Folder); folder != "" {
		destination = strings.TrimSuffix(folder, "/")
	}
	if destination != "" {
		session, sessionErr := m.requireAvailableSession()
		if sessionErr != nil {
			return BrowserBridgeImportResult{}, sessionErr
		}
		target, resolveErr := resolveWithinRoot(session.root, destination)
		if resolveErr != nil {
			return BrowserBridgeImportResult{}, newError(ErrInvalidPath, "导入目标必须是资源库内文件夹", nil)
		}
		info, statErr := os.Stat(target)
		if statErr != nil || !info.IsDir() {
			return BrowserBridgeImportResult{}, newError(ErrInvalidPath, "目标目录不存在："+destination, map[string]any{"folder": destination})
		}
	}

	// 走既有导入链路（copy + 索引 + reconcile）
	results, err := m.ImportFiles([]string{req.AbsolutePath}, destination)
	if err != nil {
		return BrowserBridgeImportResult{}, err
	}
	if len(results) == 0 {
		return BrowserBridgeImportResult{}, newError(ErrInvalidPath, "导入未返回结果", nil)
	}

	result := results[0]
	if result.Status != "imported" {
		reason := result.Error
		if reason == "" {
			reason = "导入失败"
		}
		return BrowserBridgeImportResult{}, newError(ErrInvalidPath, reason, nil)
	}

	// 补充元数据：来源说明 + 收藏 + 标签。这些失败不应让整次投递失败。
	assetID := result.AssetID
	if assetID != "" {
		if note := strings.TrimSpace(req.SourceNote); note != "" {
			_ = m.UpdateAsset(assetID, "", note, 0, "", req.MarkFavorite)
		} else if req.MarkFavorite {
			_ = m.UpdateAsset(assetID, "", "", 0, "", true)
		}

		if len(req.Tags) > 0 {
			if tagIDs, tagErr := m.resolveTagIDs(req.Tags); tagErr == nil && len(tagIDs) > 0 {
				_ = m.SetAssetTags(assetID, tagIDs)
			}
		}
	}

	return BrowserBridgeImportResult{
		Status:       "imported",
		AssetID:      string(assetID),
		RelativePath: result.Destination,
	}, nil
}

// resolveTagIDs 把标签名映射成 ID，不存在的标签自动创建。
func (m *Manager) resolveTagIDs(names []string) ([]string, error) {
	existing, err := m.ListTags()
	if err != nil {
		return nil, err
	}
	byName := make(map[string]string, len(existing))
	for _, tag := range existing {
		byName[tag.Name] = tag.ID
	}

	ids := make([]string, 0, len(names))
	for _, name := range names {
		trimmed := strings.TrimSpace(name)
		if trimmed == "" {
			continue
		}
		if id, ok := byName[trimmed]; ok {
			ids = append(ids, id)
			continue
		}
		created, createErr := m.CreateTag(trimmed, "")
		if createErr != nil {
			continue
		}
		byName[trimmed] = created.ID
		ids = append(ids, created.ID)
	}
	return ids, nil
}
