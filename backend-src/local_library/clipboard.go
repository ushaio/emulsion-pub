package local_library

// CopyImageBytesToClipboard 把一份图片字节（PNG/JPEG/WebP/GIF/AVIF/HEIC 均可）写进系统剪贴板。
//
// 给「AI 对话里右键复制图片」这类场景用：字节由调用方拿到（data URL 或远端地址已经读过），
// 这里只负责落剪贴板，不做解码之外的任何判断 —— 解不开就当失败报出去，不静默塞空图。
func CopyImageBytesToClipboard(data []byte) error {
	return setImageClipboard(data)
}

func (m *Manager) OriginalPaths(ids []AssetID) ([]string, error) {
	m.assetFileMutationMu.RLock()
	defer m.assetFileMutationMu.RUnlock()
	return m.originalPathsUnlocked(ids)
}

func (m *Manager) CopyAssetsToClipboard(ids []AssetID, cut bool) error {
	paths, err := m.OriginalPaths(ids)
	if err != nil {
		return err
	}
	return setFileClipboard(paths, cut)
}
