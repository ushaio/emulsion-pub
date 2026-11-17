package local_library

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// 只读的跨资源库检索。
//
// 背景：桌面端可以同时在注册表里存着多个本地资源库（`local-libraries.json`，最多 20 条，
// 见 registry.go），但**同一时刻只有一个库是打开着的**（`Manager.current` 那一个）：
// `ListAssets` / `Snapshot` / `ListFolders` 都先 `currentSession()`，没有会话就报
// NO_ACTIVE_LIBRARY。于是「最近添加了哪些照片」这类问题在 AI 对话里只能看到用户当前打开
// 的那个库，另外几个库对模型完全不存在。
//
// 这里补的是一条**不切换当前库**的查询路径（切换会改界面状态，属于用户的操作）：对任意
// 已登记的资源库，用 `libraryAssetScope` 已经在用的那套做法拿到一个 store
// （`scopedStore` → `openStoreForUse`，只为读、拒绝迁移老库），再按该库自己的 LibraryID
// 调 `store.listAssets`。缩略图 URL 天然带 `?library=<id>`，所以跨库结果在界面上照样显示。
//
// 排序与截断分两步，顺序不能换：**每个库各自按同一排序取前 limit 条**（SQL 的
// ORDER BY 已经在库里做完，闭库也一样），再把这些已经有序的片段**全局归并**成一个
// 新→旧的序列，最后按 limit 截断。如果先截断再合并、或者合并时不排序，用户看到的
// 就是「按库分段、段内升序」——2026-10 实测里模型只能自己猜「好像是升序」。
// `Total` 是所有库命中的总数，`truncated` 由 Total 与返回条数得出，二者必须一致。
//
// 老库（`schema_version < currentSchemaVersion`）默认会被 `openStoreForUse` 拒绝迁移；
// 只读检索不该因此失败，所以这里退而用**只读句柄**打开同一份 library.db（不迁移、不写盘），
// 让「AI 只是看一眼」不必先把用户的库升级一遍。

const (
	defaultLibrarySearchLimit = 60
	maxLibrarySearchLimit     = 200
	// librarySearchTimeout 单个库的查询上限：一个库的盘掉线时不该把整轮工具调用拖住。
	librarySearchTimeout = 10 * time.Second
	// libraryScopesTimeout 每个库的计数查询上限（列表用，只要一个 COUNT）。
	libraryScopesTimeout = 5 * time.Second
)

// LibraryAssetSearchRequest 是一次跨库只读检索的入参。
type LibraryAssetSearchRequest struct {
	// Query 是逐个库下发的查询条件；Cursor 被忽略（跨库游标没有意义），Limit 会被夹到
	// default/max 之间并作为「每个库最多取多少条」。
	Query AssetQuery `json:"query"`
	// Library 限定只查一个库：库 id、库名（不区分大小写，也可用子串）或库根路径。
	// 留空表示所有已登记且可访问的资源库。
	Library string `json:"library,omitempty"`
	// Limit 是合并后返回给调用方的条数上限（默认 60，最大 200）。
	Limit int `json:"limit,omitempty"`
}

// LibrarySearchScope 描述这次检索涉及的一个资源库：它是谁、可不可读、命中多少。
type LibrarySearchScope struct {
	LibraryID    string `json:"libraryId"`
	Name         string `json:"name"`
	Root         string `json:"root"`
	Open         bool   `json:"open"`
	AssetCount   int64  `json:"assetCount"`
	MissingCount int64  `json:"missingCount,omitempty"`
	Matched      int64  `json:"matched"`
	Returned     int    `json:"returned"`
	// ScanState 只有打开着的库才有（扫描状态挂在会话上）；关闭的库留空。
	ScanState string `json:"scanState,omitempty"`
	// Error 非空表示这个库这次没查成（盘不可用、需要升级、被别的实例锁住…），
	// 其余库照常返回。
	Error string `json:"error,omitempty"`
}

// LibrarySearchHit 是一条命中：素材本身 + 它来自哪个库。
type LibrarySearchHit struct {
	LibraryID   string   `json:"libraryId"`
	LibraryName string   `json:"libraryName"`
	LibraryOpen bool     `json:"libraryOpen"`
	Asset       AssetDTO `json:"asset"`
}

// LibraryAssetSearchResult 是跨库检索的结果。
type LibraryAssetSearchResult struct {
	Libraries []LibrarySearchScope `json:"libraries"`
	Items     []LibrarySearchHit   `json:"items"`
	// Total 是各库命中数之和（可能大于 len(Items)）。
	Total int64 `json:"total"`
	// Truncated 表示合并后按 Limit 截断了。
	Truncated bool `json:"truncated"`
}

// librarySearchTarget 是一个可以下查询的库：store 与 ctx 二选一（打开的库用会话的，
// 关闭的库用 scopedStore 换来的）。
type librarySearchTarget struct {
	scope LibrarySearchScope
	store *store
	ctx   context.Context
	scan  ScanStatus
	// readOnly 为真表示 store 是 `openStoreReadOnly` 开的临时只读句柄（老库），
	// 用完必须关，且不进 scoped 缓存。
	readOnly bool
}

// librarySearchTargets 汇总「当前打开的库 + 注册表里的历史库」，打开的库排在前面，
// 其余按注册表顺序（最近打开优先）。同一个库根只出现一次。
func (m *Manager) librarySearchTargets() ([]librarySearchTarget, error) {
	targets := make([]librarySearchTarget, 0, 4)
	seen := make(map[string]struct{}, 4)

	if session, err := m.currentSession(); err == nil && session != nil {
		session.mu.RLock()
		scan, state := session.scan, session.state
		session.mu.RUnlock()
		scanState := scan.State
		if scanState == "" {
			scanState = state
		}
		targets = append(targets, librarySearchTarget{
			scope: LibrarySearchScope{
				LibraryID: string(session.manifest.LibraryID),
				Name:      session.manifest.Name,
				Root:      session.root,
				Open:      true,
				ScanState: scanState,
			},
			store: session.store,
			ctx:   session.ctx,
			scan:  scan,
		})
		seen[rootKey(session.root)] = struct{}{}
	}

	recent, err := m.registry.List()
	if err != nil {
		return nil, err
	}
	for _, item := range recent {
		root, cleanErr := cleanRoot(item.Path)
		if cleanErr != nil {
			// 盘拔了 / 目录删了：仍然列出来，让调用方知道这个库存在但这次读不到。
			id, name := string(item.LibraryID), item.Name
			if manifest, manifestErr := readManifest(item.Path); manifestErr == nil {
				id, name = string(manifest.LibraryID), firstNonEmpty(manifest.Name, name)
			}
			targets = append(targets, librarySearchTarget{scope: LibrarySearchScope{
				LibraryID: id, Name: name, Root: item.Path, Error: errorMessage(cleanErr),
			}})
			continue
		}
		if _, ok := seen[rootKey(root)]; ok {
			continue
		}
		seen[rootKey(root)] = struct{}{}
		// 清单是权威来源：注册表偶尔会落后一拍（刚初始化的库还没写进去）。
		id, name := item.LibraryID, item.Name
		if manifest, manifestErr := readManifest(root); manifestErr == nil {
			id, name = manifest.LibraryID, firstNonEmpty(manifest.Name, name)
		}
		targets = append(targets, librarySearchTarget{scope: LibrarySearchScope{
			LibraryID: string(id), Name: name, Root: root,
		}})
	}
	return targets, nil
}

// attachStore 给一个还没拿到句柄的库配一个 store。正常路径是 `scopedStore`
// （`openStoreForUse`：只读语义、但会拒绝迁移老库）。老库被拒绝时退到只读句柄：
// 不迁移、不写盘、也不进 scoped 缓存（缓存里的句柄是给资产服务用的，那边需要读写），
// 用完由调用方 close。
func (m *Manager) attachStore(target *librarySearchTarget) error {
	if target.store != nil {
		return nil
	}
	if target.scope.Root == "" {
		return newError(ErrInvalidPath, "资源库路径为空", nil)
	}
	database, err := m.scopedStore(target.scope.Root)
	if err == nil {
		target.store = database
		target.ctx = context.Background()
		return nil
	}
	if !isLibraryUpgradeRequired(err) {
		return err
	}
	readOnly, readErr := openStoreReadOnly(target.scope.Root)
	if readErr != nil {
		// 只读也开不起来说明不是版本问题：把真实原因带回去。
		return newError(ErrLibraryUpgradeRequired, "本地资源库需要升级数据库后才能使用", map[string]any{
			"path": target.scope.Root, "cause": errorMessage(readErr),
		})
	}
	target.store = readOnly
	target.ctx = context.Background()
	target.readOnly = true
	return nil
}

func isLibraryUpgradeRequired(err error) bool {
	var appErr *AppError
	return errors.As(err, &appErr) && appErr.Code == ErrLibraryUpgradeRequired
}

// openStoreReadOnly 用只读句柄打开一个库的 library.db：不迁移、不建 derivative store、
// 不写盘。返回的 store 只够 `listAssets` / `counts` 这类读查询用（`readOnly` 会跳过
// FTS 落盘），资产服务仍走 `scopedStore` 的可写句柄。
func openStoreReadOnly(root string) (*store, error) {
	dbPath := internalPath(root, "library.db")
	if _, err := os.Stat(dbPath); err != nil {
		return nil, newError(ErrLibraryUpgradeRequired, "资源库数据库文件不存在", map[string]any{
			"path": dbPath, "cause": err.Error(),
		})
	}
	dsn := "file:" + filepath.ToSlash(dbPath) + "?mode=ro&_pragma=busy_timeout(10000)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	return &store{db: db, readOnly: true}, nil
}

// closeReadOnly 只关只读句柄：它不在 scoped 缓存里，漏关会一直占着文件。
func (target *librarySearchTarget) closeReadOnly() {
	if target.readOnly && target.store != nil {
		_ = target.store.db.Close()
		target.store = nil
	}
}

// SearchAssetsAcrossLibraries 在多个资源库上跑同一条只读查询，并归并排序。
func (m *Manager) SearchAssetsAcrossLibraries(request LibraryAssetSearchRequest) (LibraryAssetSearchResult, error) {
	targets, err := m.librarySearchTargets()
	if err != nil {
		return LibraryAssetSearchResult{}, err
	}
	targets, err = filterLibraryTargets(targets, request.Library)
	if err != nil {
		return LibraryAssetSearchResult{}, err
	}

	result := LibraryAssetSearchResult{Libraries: make([]LibrarySearchScope, 0, len(targets)), Items: []LibrarySearchHit{}}
	if len(targets) == 0 {
		return result, nil
	}
	limit := normalizeLibrarySearchLimit(request.Limit, defaultLibrarySearchLimit, maxLibrarySearchLimit)
	query := request.Query
	query.Cursor = ""
	query.Limit = limit
	// 只读句柄不留在 scoped 缓存里，函数返回时统一关掉（否则库文件一直被占着）。
	defer func() {
		for index := range targets {
			targets[index].closeReadOnly()
		}
	}()

	for index := range targets {
		target := &targets[index]
		scope := target.scope
		if scope.Error != "" {
			result.Libraries = append(result.Libraries, scope)
			continue
		}
		if err := m.attachStore(target); err != nil {
			scope.Error = errorMessage(err)
			result.Libraries = append(result.Libraries, scope)
			continue
		}
		ctx, cancel := context.WithTimeout(target.ctx, librarySearchTimeout)
		page, listErr := target.store.listAssets(ctx, query, LibraryID(scope.LibraryID), target.scan)
		cancel()
		if listErr != nil {
			scope.Error = errorMessage(listErr)
			result.Libraries = append(result.Libraries, scope)
			continue
		}
		scope.Matched = page.Total
		scope.Returned = len(page.Items)
		result.Total += page.Total
		for _, asset := range page.Items {
			result.Items = append(result.Items, LibrarySearchHit{
				LibraryID: scope.LibraryID, LibraryName: scope.Name, LibraryOpen: scope.Open, Asset: asset,
			})
		}
		result.Libraries = append(result.Libraries, scope)
	}

	sortLibrarySearchHits(result.Items, query.Sort, query.SortDirection)
	if len(result.Items) > limit {
		result.Items = result.Items[:limit]
	}
	// truncated 只由「命中总数 vs 实际返回」决定：直接拿 limit 判会漏掉「正好取满但还有更多」
	// 的情况（2026-10 实测：matched 389、returned 50，却报 truncated: false）。
	result.Truncated = result.Total > int64(len(result.Items))
	return result, nil
}

// FindAssetsByIDs 按素材 id 在所有已登记的库里找（不要求库是打开着的）。
// 照片事实工具（photos_context）用它兜底：用户从对话里拿到的 id 可能属于另一个没打开的库，
// 或者此刻根本没有库是打开着的。
func (m *Manager) FindAssetsByIDs(ids []string) (LibraryAssetSearchResult, error) {
	cleaned := make([]string, 0, len(ids))
	seen := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		cleaned = append(cleaned, id)
	}
	if len(cleaned) == 0 {
		return LibraryAssetSearchResult{Libraries: []LibrarySearchScope{}, Items: []LibrarySearchHit{}}, nil
	}
	return m.SearchAssetsAcrossLibraries(LibraryAssetSearchRequest{
		Query: AssetQuery{IDs: cleaned, Sort: "discovered", SortDirection: "desc"},
		Limit: len(cleaned),
	})
}

// LibraryScopes 返回每个已登记资源库的概况（名称 / 根路径 / 素材数 / 是否当前打开），
// 供「先看看用户有哪几个库」这类问题使用。不切换当前库。
func (m *Manager) LibraryScopes() ([]LibrarySearchScope, error) {
	targets, err := m.librarySearchTargets()
	if err != nil {
		return nil, err
	}
	// 同 SearchAssetsAcrossLibraries：只读句柄在这里统一关。
	defer func() {
		for index := range targets {
			targets[index].closeReadOnly()
		}
	}()
	scopes := make([]LibrarySearchScope, 0, len(targets))
	for index := range targets {
		target := &targets[index]
		scope := target.scope
		if scope.Error == "" {
			if attachErr := m.attachStore(target); attachErr != nil {
				scope.Error = errorMessage(attachErr)
			} else {
				ctx, cancel := context.WithTimeout(target.ctx, libraryScopesTimeout)
				active, missing, _, countErr := target.store.counts(ctx)
				cancel()
				if countErr != nil {
					scope.Error = errorMessage(countErr)
				} else {
					scope.AssetCount, scope.MissingCount = active, missing
				}
			}
		}
		scopes = append(scopes, scope)
	}
	return scopes, nil
}

// filterLibraryTargets 按 id / 名称 / 根路径挑出一个库。先精确匹配，都没有再退到
// 「名称或 id 包含这个词」，这样模型写「照片库」也能命中「我的照片库」。
func filterLibraryTargets(targets []librarySearchTarget, wanted string) ([]librarySearchTarget, error) {
	wanted = strings.TrimSpace(wanted)
	if wanted == "" {
		return targets, nil
	}
	exact := make([]librarySearchTarget, 0, 1)
	for _, target := range targets {
		if libraryMatchesExactly(target.scope, wanted) {
			exact = append(exact, target)
		}
	}
	if len(exact) > 0 {
		return exact, nil
	}
	lowered := strings.ToLower(wanted)
	loose := make([]librarySearchTarget, 0, len(targets))
	for _, target := range targets {
		if strings.Contains(strings.ToLower(target.scope.Name), lowered) ||
			strings.Contains(strings.ToLower(target.scope.LibraryID), lowered) ||
			strings.Contains(strings.ToLower(target.scope.Root), lowered) {
			loose = append(loose, target)
		}
	}
	if len(loose) > 0 {
		return loose, nil
	}
	names := make([]string, 0, len(targets))
	for _, target := range targets {
		names = append(names, firstNonEmpty(target.scope.Name, target.scope.LibraryID))
	}
	return nil, newError(ErrLibraryNotFound, "没有找到这个资源库", map[string]any{
		"library":   wanted,
		"available": strings.Join(names, ", "),
	})
}

func libraryMatchesExactly(scope LibrarySearchScope, wanted string) bool {
	if strings.EqualFold(strings.TrimSpace(scope.LibraryID), wanted) {
		return true
	}
	if strings.EqualFold(strings.TrimSpace(scope.Name), wanted) {
		return true
	}
	if scope.Root == "" {
		return false
	}
	return sameLibraryRoot(wanted, scope.Root) || strings.EqualFold(filepath.Clean(wanted), filepath.Clean(scope.Root))
}

// sortLibrarySearchHits 用与 store.listAssets 同一套排序语义合并多个库的结果：
// captured 缺拍摄时间时用文件修改时间补位（store.go 的 sortExpr 就是这么写的），
// 这样跨库合并不会出现「一个库按拍摄时间、另一个按修改时间」的错位。
func sortLibrarySearchHits(hits []LibrarySearchHit, sortKey, direction string) {
	ascending := strings.EqualFold(direction, "asc")
	key := strings.ToLower(strings.TrimSpace(sortKey))
	if key == "" {
		key = "captured"
	}
	less := func(left, right LibrarySearchHit) int {
		switch key {
		case "name":
			return strings.Compare(strings.ToLower(left.Asset.FileName), strings.ToLower(right.Asset.FileName))
		case "size":
			return compareInt64(left.Asset.ByteSize, right.Asset.ByteSize)
		case "rating":
			return compareInt64(int64(left.Asset.Rating), int64(right.Asset.Rating))
		case "modified":
			return compareInt64(left.Asset.ModifiedAtNS, right.Asset.ModifiedAtNS)
		case "discovered":
			return compareInt64(left.Asset.DiscoveredAt.UnixMilli(), right.Asset.DiscoveredAt.UnixMilli())
		default:
			return compareInt64(capturedSortMillis(left.Asset), capturedSortMillis(right.Asset))
		}
	}
	sort.SliceStable(hits, func(i, j int) bool {
		// sort.Slice 的 less 问的是「i 是否排在 j 前面」：升序就是 cmp<0，倒序就是 cmp>0。
		switch less(hits[i], hits[j]) {
		case -1:
			return ascending
		case 1:
			return !ascending
		}
		// 同值时按 id 定序，保证跨库合并顺序稳定（否则卡片分组会跳）。
		if ascending {
			return hits[i].Asset.ID < hits[j].Asset.ID
		}
		return hits[i].Asset.ID > hits[j].Asset.ID
	})
}

func capturedSortMillis(asset AssetDTO) int64 {
	if asset.CapturedAt != nil {
		return asset.CapturedAt.UnixMilli()
	}
	// modified_at_ns 是纳秒，captured_at 是毫秒：统一到毫秒再比。
	return asset.ModifiedAtNS / int64(time.Millisecond)
}

func compareInt64(left, right int64) int {
	switch {
	case left < right:
		return -1
	case left > right:
		return 1
	default:
		return 0
	}
}

func normalizeLibrarySearchLimit(value, fallback, maximum int) int {
	if value <= 0 {
		return fallback
	}
	if value > maximum {
		return maximum
	}
	return value
}

// rootKey 是「同一个库根」的比较键：Windows 上大小写不敏感。
func rootKey(root string) string {
	cleaned := filepath.Clean(root)
	return strings.ToLower(cleaned)
}

// errorMessage 取 AppError 里给用户看的那句话；其它错误原样返回。
func errorMessage(err error) string {
	if err == nil {
		return ""
	}
	if appErr, ok := err.(*AppError); ok && strings.TrimSpace(appErr.Message) != "" {
		return appErr.Message
	}
	return err.Error()
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}
