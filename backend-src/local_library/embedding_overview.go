package local_library

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// embeddingVectorCellLimit 限制一次返回的宫格格子数。宫格一格 = 一张照片，整库几万张时
// 全量回传既撑大 JSON 也让前端挂上万个节点；这里按「最近发现的在前」截断，并在结果里
// 明确写出 CellsTotal / CellsShown，让界面自己说「只画了最近 N 张」而不是假装画全了。
const embeddingVectorCellLimit = 4000

// EmbeddingVectorLibrary 是「向量详情」里可选的一个本地资源库。列表来自注册表
// （registry.json），所以没打开过的历史库也在里面——它们不一定还能读（盘拔了、目录删了）。
type EmbeddingVectorLibrary struct {
	LibraryID    string    `json:"libraryId"`
	Name         string    `json:"name"`
	Path         string    `json:"path"`
	Current      bool      `json:"current"`
	Available    bool      `json:"available"`
	Reason       string    `json:"reason,omitempty"`
	LastOpenedAt time.Time `json:"lastOpenedAt"`
}

// EmbeddingVectorSpace 是库里一个向量空间的完整画像：空间定义（模型 / 派生版本串 /
// 维度 / 网格 / 模态）+ 向量条数 + 状态表里按状态拆开的记账。
//
// Ready 是状态表里的 ready，Count 是向量表里真实存在的行数。两者通常相等，但不总是：
// 删除过照片、或上一轮跑到一半崩了，都会让它们对不上。界面同时显示两者，就是为了让
// 「记账说编完了但向量没了」这种情况能被看见。
type EmbeddingVectorSpace struct {
	ModelID      string `json:"modelId"`
	ModelVersion string `json:"modelVersion"`
	Dim          int    `json:"dim"`
	Grid         int    `json:"grid,omitempty"`
	TextOnly     bool   `json:"textOnly,omitempty"`
	Count        int64  `json:"count"`
	Ready        int64  `json:"ready"`
	Skipped      int64  `json:"skipped"`
	Failed       int64  `json:"failed"`
	Pending      int64  `json:"pending"`
	Missing      int64  `json:"missing"`
}

// EmbeddingVectorScope 选择要看哪个库的哪个空间。LibraryID 留空 = 当前打开的那个库；
// ModelID / ModelVersion 留空 = 自动挑向量最多的那个空间。
type EmbeddingVectorScope struct {
	LibraryID    string `json:"libraryId,omitempty"`
	ModelID      string `json:"modelId,omitempty"`
	ModelVersion string `json:"modelVersion,omitempty"`
}

// EmbeddingVectorCell 是宫格里的一格：一张照片在这个向量空间里的状态。
//
// Status 仍是单字符（'r' ready、's' skipped、'f' failed、'p' pending、'.' 这个空间里还没
// 有它的记账），因为前端要按状态上色、也要按状态过滤。AssetID / FileName 是为了悬停能报出
// 文件名、点开能查到这张照片的全部信息——三者挤进同一个对象，下标对齐就不用靠调用方自觉了。
type EmbeddingVectorCell struct {
	AssetID  string `json:"assetId"`
	FileName string `json:"fileName"`
	Status   string `json:"status"`
}

// EmbeddingVectorOverview 是「向量详情」宫格的一次性数据源。
//
// Cells 顺序是「最近发现的在前」，最多 embeddingVectorCellLimit 格。
type EmbeddingVectorOverview struct {
	Libraries  []EmbeddingVectorLibrary `json:"libraries"`
	LibraryID  string                   `json:"libraryId"`
	Active     bool                     `json:"active"`
	Total      int64                    `json:"total"`
	Spaces     []EmbeddingVectorSpace   `json:"spaces"`
	Selected   string                   `json:"selected,omitempty"`
	Cells      []EmbeddingVectorCell    `json:"cells,omitempty"`
	CellsTotal int64                    `json:"cellsTotal"`
	CellsShown int                      `json:"cellsShown"`
	Error      string                   `json:"error,omitempty"`
}

// embeddingVectorTarget 是「要查哪个库」解析之后的结果：一条可用的连接 + 它的根目录。
// 三条入口（概览 / 单张详情 / 定位文件）都走这里，免得各写一遍「当前库还是别的库」。
type embeddingVectorTarget struct {
	libraries []EmbeddingVectorLibrary
	libraryID string
	root      string
	active    bool
	db        *sql.DB
	closeFn   func()
}

func (t *embeddingVectorTarget) close() {
	if t != nil && t.closeFn != nil {
		t.closeFn()
	}
}

// embeddingVectorTarget 解析 libraryID 指向哪个库，并把连接准备好。第二个返回值是给界面看
// 的说明文字（空 = 成功）：这类面板不该因为「盘拔了」就抛出系统级错误。
func (m *Manager) embeddingVectorTarget(libraryID string) (*embeddingVectorTarget, string) {
	target := &embeddingVectorTarget{closeFn: func() {}}
	libraries, current, err := m.embeddingVectorLibraries()
	if err != nil {
		return target, fmt.Sprintf("读取资源库列表失败：%v", err)
	}
	target.libraries = libraries

	resolved := strings.TrimSpace(libraryID)
	if resolved == "" && current != nil {
		resolved = string(current.LibraryID)
	}
	target.libraryID = resolved

	if current != nil && (resolved == "" || resolved == string(current.LibraryID)) {
		// 当前库直接用活动连接：它已经在 WAL 里，另开只读连接反而读不到未检查点的写入。
		target.libraryID = string(current.LibraryID)
		target.root = current.Root
		target.active = true
		target.db = current.db
		return target, ""
	}
	if resolved == "" {
		// 没打开的库、且调用方也没指定要看哪个：给出可执行的下一步，而不是「找不到」。
		return target, "当前没有打开的资源库，先从上面的列表里选一个"
	}
	entry, ok := findEmbeddingVectorLibrary(libraries, resolved)
	if !ok {
		return target, "找不到这个资源库，它可能已经从最近列表里移除"
	}
	handle, closeFn, openErr := openLibraryReadOnly(entry.Path)
	if openErr != nil {
		return target, openErr.Error()
	}
	target.root = entry.Path
	target.db = handle
	target.closeFn = closeFn
	return target, ""
}

// EmbeddingVectorOverview 汇总某个本地库的向量生成情况。不做任何编码，纯只读查询。
func (m *Manager) EmbeddingVectorOverview(ctx context.Context, scope EmbeddingVectorScope) (EmbeddingVectorOverview, error) {
	target, problem := m.embeddingVectorTarget(scope.LibraryID)
	defer target.close()

	overview := EmbeddingVectorOverview{
		Libraries: target.libraries,
		LibraryID: target.libraryID,
		Active:    target.active,
	}
	if problem != "" {
		overview.Error = problem
		return overview, nil
	}

	total, err := countActiveAssets(ctx, target.db)
	if err != nil {
		overview.Error = fmt.Sprintf("读取资源库失败：%v", err)
		return overview, nil
	}
	overview.Total = total

	spaces, err := readEmbeddingVectorSpaces(ctx, target.db, total)
	if err != nil {
		overview.Error = fmt.Sprintf("读取向量空间失败：%v", err)
		return overview, nil
	}
	overview.Spaces = spaces
	if len(spaces) == 0 {
		return overview, nil
	}

	selected := pickEmbeddingVectorSpace(spaces, scope.ModelID, scope.ModelVersion)
	overview.Selected = selected.ModelID + "|" + selected.ModelVersion
	cells, cellsTotal, cellsShown, err := readEmbeddingVectorCells(ctx, target.db, selected, total)
	if err != nil {
		overview.Error = fmt.Sprintf("读取向量明细失败：%v", err)
		return overview, nil
	}
	overview.Cells = cells
	overview.CellsTotal = cellsTotal
	overview.CellsShown = cellsShown
	return overview, nil
}

// EmbeddingVectorAssetDetail 是「点开一格」要看的全部内容：这张照片是谁、原件在哪、
// 在这个空间里编到什么程度。
type EmbeddingVectorAssetDetail struct {
	LibraryID    string    `json:"libraryId"`
	AssetID      string    `json:"assetId"`
	FileName     string    `json:"fileName"`
	DisplayTitle string    `json:"displayTitle,omitempty"`
	RelativePath string    `json:"relativePath"`
	AbsolutePath string    `json:"absolutePath"`
	Category     string    `json:"category,omitempty"`
	ByteSize     int64     `json:"byteSize"`
	Availability string    `json:"availability,omitempty"`
	Status       string    `json:"status"`
	Dim          int       `json:"dim,omitempty"`
	Grid         int       `json:"grid,omitempty"`
	ContentHash  string    `json:"contentHash,omitempty"`
	ErrorText    string    `json:"errorText,omitempty"`
	ModifiedAt   time.Time `json:"modifiedAt"`
	DiscoveredAt time.Time `json:"discoveredAt"`
	IndexedAt    time.Time `json:"indexedAt"`
	Error        string    `json:"error,omitempty"`
}

// EmbeddingVectorAsset 读一格照片的详情。与概览一样，出错只写进 Error，不返回 error。
func (m *Manager) EmbeddingVectorAsset(ctx context.Context, scope EmbeddingVectorScope, assetID string) EmbeddingVectorAssetDetail {
	detail := EmbeddingVectorAssetDetail{AssetID: strings.TrimSpace(assetID)}
	target, problem := m.embeddingVectorTarget(scope.LibraryID)
	defer target.close()
	detail.LibraryID = target.libraryID
	if problem != "" {
		detail.Error = problem
		return detail
	}
	if detail.AssetID == "" {
		detail.Error = "没有指定要看哪张照片"
		return detail
	}

	var modifiedNS, discoveredAt, indexedAt int64
	var extension string
	err := target.db.QueryRowContext(ctx, `
		SELECT a.file_name, a.relative_path, a.display_title, a.extension, a.byte_size,
		       a.modified_at_ns, a.discovered_at, a.availability,
		       COALESCE(s.status, ''), COALESCE(s.dim, 0), COALESCE(s.grid, 0),
		       COALESCE(s.content_hash, ''), COALESCE(s.indexed_at, 0), COALESCE(s.error_text, '')
		FROM assets a
		LEFT JOIN asset_embedding_status s
			ON s.asset_id = a.id AND s.model_id = ? AND s.model_version = ?
		WHERE a.id = ?`, scope.ModelID, scope.ModelVersion, detail.AssetID).Scan(
		&detail.FileName, &detail.RelativePath, &detail.DisplayTitle, &extension, &detail.ByteSize,
		&modifiedNS, &discoveredAt, &detail.Availability,
		&detail.Status, &detail.Dim, &detail.Grid,
		&detail.ContentHash, &indexedAt, &detail.ErrorText)
	detail.Category = CategoryOfExtension(extension)
	if errors.Is(err, sql.ErrNoRows) {
		detail.Error = "这个资源库里找不到这张照片，它可能已被删除或移入回收站"
		return detail
	}
	if err != nil {
		detail.Error = fmt.Sprintf("读取照片信息失败：%v", err)
		return detail
	}

	detail.Status = embeddingVectorCellCode(detail.Status)
	// 单位必须按列的实际口径来：modified_at_ns 是纳秒（文件系统 mtime），
	// 而 discovered_at / asset_embedding_status.indexed_at 存的是**毫秒**
	// （store_batch.go 用 time.Now().UnixMilli() 写入，全库其它读法也都是 UnixMilli）。
	// 这里以前一律按「秒」解，毫秒值 1.787e12 就被当成 56700 年，
	// time.Time 一旦超出 [0,9999] 年，json.Marshal 直接失败——而 RPC 层当时把
	// Encode 的错误丢了，于是整条响应变成 200 + 空 body，弹窗那边看到的就是「字段全空」。
	detail.ModifiedAt = time.Unix(0, modifiedNS).UTC()
	detail.DiscoveredAt = time.UnixMilli(discoveredAt).UTC()
	if indexedAt > 0 {
		detail.IndexedAt = time.UnixMilli(indexedAt).UTC()
	}
	// 路径必须重新在库根下解析一遍：库里存的相对路径不该成为跳出库根去开任意文件的口子。
	if path, resolveErr := resolveWithinRoot(target.root, detail.RelativePath); resolveErr == nil {
		detail.AbsolutePath = path
	} else {
		detail.AbsolutePath = filepath.Join(target.root, filepath.FromSlash(detail.RelativePath))
	}
	return detail
}

// embeddingVectorCellCode 把状态表里的字面量压成宫格用的单字符。
func embeddingVectorCellCode(status string) string {
	switch status {
	case "ready":
		return "r"
	case "skipped":
		return "s"
	case "failed":
		return "f"
	case "pending":
		return "p"
	default:
		return "."
	}
}

// openLibraryReadOnly 用只读连接打开另一个资源库的 library.db。
//
// 为什么不直接 Resolve/Open：打开另一个库会把当前库关掉（单库会话），而「看一眼别的库
// 编了多少向量」不该有这种代价。只读连接不迁移、不加锁写、不碰 .mo-gallery 里的其它文件。
//
// WAL 库在严格只读下需要 -shm 的写权限，若 .mo-gallery 被设成只读（备份盘常见）就会失败；
// 这时退到 immutable=1 —— 它跳过锁与 WAL 回放，直接读主文件。代价是最近未检查点的事务
// 看不到，对「已经编了多少」这种统计量可以接受（差几条，不会错到离谱）。
func openLibraryReadOnly(root string) (*sql.DB, func(), error) {
	root = strings.TrimSpace(root)
	if root == "" {
		return nil, nil, fmt.Errorf("资源库路径为空")
	}
	dbPath := internalPath(root, "library.db")
	if _, err := os.Stat(dbPath); err != nil {
		return nil, nil, fmt.Errorf("打不开这个资源库的库文件：%v", err)
	}
	attempts := []string{
		"file:" + filepath.ToSlash(dbPath) + "?mode=ro&_pragma=busy_timeout(5000)",
		"file:" + filepath.ToSlash(dbPath) + "?mode=ro&immutable=1",
	}
	var lastErr error
	for _, dsn := range attempts {
		db, err := sql.Open("sqlite", dsn)
		if err != nil {
			lastErr = err
			continue
		}
		if pingErr := db.Ping(); pingErr != nil {
			_ = db.Close()
			lastErr = pingErr
			continue
		}
		return db, func() { _ = db.Close() }, nil
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("未知错误")
	}
	return nil, nil, fmt.Errorf("打不开这个资源库的库文件：%v", lastErr)
}

func countActiveAssets(ctx context.Context, db *sql.DB) (int64, error) {
	var total int64
	err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM assets WHERE availability = 'active'`).Scan(&total)
	return total, err
}

// readEmbeddingVectorSpaces 合并两张表得到空间清单：
//   - asset_embeddings：真实存在的向量（决定 Count / Dim）
//   - asset_embedding_status：记账（决定 Ready / Skipped / Failed / Pending）
//
// 只出现在状态表里的空间也要列出来：那是「跑过但一条都没成」的空间，正是用户想看的。
func readEmbeddingVectorSpaces(ctx context.Context, db *sql.DB, total int64) ([]EmbeddingVectorSpace, error) {
	spaces := map[string]*EmbeddingVectorSpace{}
	order := []string{}
	ensure := func(modelID, modelVersion string) *EmbeddingVectorSpace {
		key := modelID + "|" + modelVersion
		if existing, ok := spaces[key]; ok {
			return existing
		}
		grid, textOnly := embeddingSearchSpaceShape(modelVersion)
		space := &EmbeddingVectorSpace{
			ModelID:      modelID,
			ModelVersion: modelVersion,
			Grid:         grid,
			TextOnly:     textOnly,
		}
		spaces[key] = space
		order = append(order, key)
		return space
	}

	rows, err := db.QueryContext(ctx, `
		SELECT model_id, model_version, MAX(dim), COUNT(*)
		FROM asset_embeddings
		GROUP BY model_id, model_version`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var modelID, modelVersion string
		var dim int
		var count int64
		if scanErr := rows.Scan(&modelID, &modelVersion, &dim, &count); scanErr != nil {
			rows.Close()
			return nil, scanErr
		}
		space := ensure(modelID, modelVersion)
		space.Dim = dim
		space.Count = count
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	statusRows, err := db.QueryContext(ctx, `
		SELECT model_id, model_version, status, COUNT(*)
		FROM asset_embedding_status
		GROUP BY model_id, model_version, status`)
	if err != nil {
		return nil, err
	}
	for statusRows.Next() {
		var modelID, modelVersion, status string
		var count int64
		if scanErr := statusRows.Scan(&modelID, &modelVersion, &status, &count); scanErr != nil {
			statusRows.Close()
			return nil, scanErr
		}
		space := ensure(modelID, modelVersion)
		switch status {
		case "ready":
			space.Ready = count
		case "skipped":
			space.Skipped = count
		case "failed":
			space.Failed = count
		case "pending":
			space.Pending = count
		}
	}
	statusRows.Close()
	if err := statusRows.Err(); err != nil {
		return nil, err
	}

	result := make([]EmbeddingVectorSpace, 0, len(order))
	for _, key := range order {
		space := spaces[key]
		accounted := space.Ready + space.Skipped + space.Failed + space.Pending
		if total > accounted {
			space.Missing = total - accounted
		}
		// 只出现在状态表里的空间读不到 dim（向量表没有行），从派生串里再取一次。
		if space.Dim <= 0 {
			space.Dim = embeddingSearchSpaceDim(space.ModelVersion)
		}
		result = append(result, *space)
	}
	// 向量多的排前面：用户最可能想看的正是编得最多的那个空间。
	sort.SliceStable(result, func(i, j int) bool {
		if result[i].Count != result[j].Count {
			return result[i].Count > result[j].Count
		}
		if result[i].ModelID != result[j].ModelID {
			return result[i].ModelID < result[j].ModelID
		}
		return result[i].ModelVersion < result[j].ModelVersion
	})
	return result, nil
}

// readEmbeddingVectorCells 逐张照片取这个空间的状态，一格一条记录。total 由调用方给出
// （已经查过一次可见资源数，不必为了同一件事再 COUNT 一遍）。
func readEmbeddingVectorCells(ctx context.Context, db *sql.DB, space EmbeddingVectorSpace, total int64) ([]EmbeddingVectorCell, int64, int, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT a.id, a.file_name, COALESCE(s.status, '')
		FROM assets a
		LEFT JOIN asset_embedding_status s
			ON s.asset_id = a.id AND s.model_id = ? AND s.model_version = ?
		WHERE a.availability = 'active'
		ORDER BY a.discovered_at DESC, a.id DESC
		LIMIT ?`, space.ModelID, space.ModelVersion, embeddingVectorCellLimit)
	if err != nil {
		return nil, total, 0, err
	}
	defer rows.Close()

	cells := make([]EmbeddingVectorCell, 0, int(min64(total, embeddingVectorCellLimit)))
	for rows.Next() {
		var cell EmbeddingVectorCell
		var status string
		if scanErr := rows.Scan(&cell.AssetID, &cell.FileName, &status); scanErr != nil {
			return nil, total, len(cells), scanErr
		}
		cell.Status = embeddingVectorCellCode(status)
		cells = append(cells, cell)
	}
	if err := rows.Err(); err != nil {
		return nil, total, len(cells), err
	}
	return cells, total, len(cells), nil
}

func pickEmbeddingVectorSpace(spaces []EmbeddingVectorSpace, modelID, modelVersion string) EmbeddingVectorSpace {
	modelID = strings.TrimSpace(modelID)
	modelVersion = strings.TrimSpace(modelVersion)
	for _, space := range spaces {
		if space.ModelID == modelID && space.ModelVersion == modelVersion {
			return space
		}
	}
	if modelID != "" && modelVersion == "" {
		for _, space := range spaces {
			if space.ModelID == modelID {
				return space
			}
		}
	}
	return spaces[0]
}

func findEmbeddingVectorLibrary(libraries []EmbeddingVectorLibrary, libraryID string) (EmbeddingVectorLibrary, bool) {
	for _, library := range libraries {
		if library.LibraryID == libraryID {
			return library, true
		}
	}
	return EmbeddingVectorLibrary{}, false
}

// embeddingVectorLibraries 把注册表里的历史库和当前打开的库并成一张列表。
// 当前库一定在里面（注册表偶尔会落后一拍：刚初始化的库还没写进 registry.json）。
func (m *Manager) embeddingVectorLibraries() ([]EmbeddingVectorLibrary, *embeddingVectorCurrent, error) {
	var list []EmbeddingVectorLibrary
	if m.registry != nil {
		recent, err := m.registry.List()
		if err != nil {
			return nil, nil, err
		}
		for _, item := range recent {
			list = append(list, EmbeddingVectorLibrary{
				LibraryID:    string(item.LibraryID),
				Name:         item.Name,
				Path:         item.Path,
				Available:    item.Available,
				Reason:       item.Reason,
				LastOpenedAt: item.LastOpenedAt,
			})
		}
	}

	var current *embeddingVectorCurrent
	if session, err := m.currentSession(); err == nil && session != nil {
		current = &embeddingVectorCurrent{
			LibraryID: session.manifest.LibraryID,
			Name:      session.manifest.Name,
			Root:      session.root,
			db:        session.store.db,
		}
		matched := false
		for index := range list {
			if list[index].LibraryID == string(current.LibraryID) {
				list[index].Current = true
				list[index].Available = true
				list[index].Reason = ""
				list[index].Path = current.Root
				if list[index].Name == "" {
					list[index].Name = current.Name
				}
				matched = true
				break
			}
		}
		if !matched {
			list = append([]EmbeddingVectorLibrary{{
				LibraryID:    string(current.LibraryID),
				Name:         current.Name,
				Path:         current.Root,
				Current:      true,
				Available:    true,
				LastOpenedAt: time.Now(),
			}}, list...)
		}
	}
	return list, current, nil
}

type embeddingVectorCurrent struct {
	LibraryID LibraryID
	Name      string
	Root      string
	db        *sql.DB
}

// embeddingSearchSpaceDim 从 model_version 派生串里取维度（形如 ...+d256+...）。
// 向量表里一行都没有的空间读不到 dim，只能靠这串字符串还原。
func embeddingSearchSpaceDim(modelVersion string) int {
	for _, part := range strings.Split(modelVersion, "+") {
		if len(part) < 2 || part[0] != 'd' {
			continue
		}
		if value, err := strconv.Atoi(part[1:]); err == nil {
			return value
		}
	}
	return 0
}

func min64(a int64, b int) int64 {
	if a < int64(b) {
		return a
	}
	return int64(b)
}
