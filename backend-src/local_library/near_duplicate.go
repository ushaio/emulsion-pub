package local_library

import (
	"image"
	"math"
	"math/bits"
	"sort"
	"strconv"
	"strings"
)

// Perceptual hash (pHash) parameters: a 32x32 grayscale sample, 2D DCT, keep the
// 8x8 lowest-frequency coefficients as 64 bits. Re-crops, re-compression and
// mild resizes keep matching photos within a handful of bits, which is exactly
// the "near duplicate" signal that embedding search is too heavy to give per
// scan.
const (
	phashSize      = 32
	phashLowFreq   = 8
	phashCosTableN = phashSize * phashLowFreq
)

// phashCos precomputes cos((2x+1)*u*pi/(2N)) once so the DCT loop only reads the
// table instead of calling math.Cos 130k times per thumbnail.
var phashCos = func() [phashCosTableN]float64 {
	var table [phashCosTableN]float64
	for x := 0; x < phashSize; x++ {
		for u := 0; u < phashLowFreq; u++ {
			table[x*phashLowFreq+u] = math.Cos(float64(2*x+1) * float64(u) * math.Pi / (2 * phashSize))
		}
	}
	return table
}()

// perceptualHashString returns the 64-bit DCT perceptual hash of img as 16 hex
// characters, or "" when the image cannot be sampled.
func perceptualHashString(img image.Image) string {
	if img == nil {
		return ""
	}
	bounds := img.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	if width <= 0 || height <= 0 {
		return ""
	}
	gray := make([]float64, phashSize*phashSize)
	for y := 0; y < phashSize; y++ {
		y0 := bounds.Min.Y + y*height/phashSize
		y1 := bounds.Min.Y + (y+1)*height/phashSize
		if y1 <= y0 {
			y1 = y0 + 1
		}
		if y1 > bounds.Max.Y {
			y1 = bounds.Max.Y
		}
		for x := 0; x < phashSize; x++ {
			x0 := bounds.Min.X + x*width/phashSize
			x1 := bounds.Min.X + (x+1)*width/phashSize
			if x1 <= x0 {
				x1 = x0 + 1
			}
			if x1 > bounds.Max.X {
				x1 = bounds.Max.X
			}
			var sum float64
			var count int
			for sy := y0; sy < y1; sy++ {
				for sx := x0; sx < x1; sx++ {
					r, g, b, _ := img.At(sx, sy).RGBA()
					sum += 0.299*float64(r>>8) + 0.587*float64(g>>8) + 0.114*float64(b>>8)
					count++
				}
			}
			if count == 0 {
				count = 1
			}
			gray[y*phashSize+x] = sum / float64(count)
		}
	}
	var coeffs [phashLowFreq * phashLowFreq]float64
	for v := 0; v < phashLowFreq; v++ {
		for u := 0; u < phashLowFreq; u++ {
			var sum float64
			for y := 0; y < phashSize; y++ {
				rowFactor := phashCos[y*phashLowFreq+u]
				for x := 0; x < phashSize; x++ {
					sum += gray[y*phashSize+x] * phashCos[x*phashLowFreq+v] * rowFactor
				}
			}
			coeffs[v*phashLowFreq+u] = sum
		}
	}
	// The median of the 63 AC coefficients (index 0 is the DC term) is the bit
	// threshold; using the median instead of the mean keeps the hash stable
	// against overall brightness changes.
	values := make([]float64, 0, len(coeffs)-1)
	for i := 1; i < len(coeffs); i++ {
		values = append(values, coeffs[i])
	}
	sort.Float64s(values)
	median := values[len(values)/2]
	var hash uint64
	for i := 0; i < len(coeffs); i++ {
		if coeffs[i] > median {
			hash |= uint64(1) << uint(i)
		}
	}
	return strconv.FormatUint(hash, 16)
}

func hammingDistance64(a, b uint64) int { return bits.OnesCount64(a ^ b) }

func parsePHash(value string) (uint64, bool) {
	if value == "" {
		return 0, false
	}
	parsed, err := strconv.ParseUint(value, 16, 64)
	if err != nil {
		return 0, false
	}
	return parsed, true
}

// nearDuplicateGroups clusters hashes whose pairwise Hamming distance is within
// threshold, using union-find over candidate pairs. Candidates come from the
// pigeonhole banding trick: a 64-bit hash is split into threshold+1 bands, and
// two hashes within threshold bits must agree exactly on at least one band, so
// only same-band pairs need a real distance check. That keeps a full-library
// scan near-linear instead of O(n^2).
func nearDuplicateGroups(entries []phashEntry, threshold int) [][]phashEntry {
	if len(entries) < 2 {
		return nil
	}
	hashes := make([]uint64, len(entries))
	valid := make([]bool, len(entries))
	for i, entry := range entries {
		hashes[i], valid[i] = parsePHash(entry.PHash)
	}
	bands := threshold + 1
	if bands < 1 {
		bands = 1
	}
	if bands > 32 {
		bands = 32
	}
	bandBits := (64 + bands - 1) / bands
	type bandKey struct {
		band  int
		value uint64
	}
	buckets := make(map[bandKey][]int, len(entries)*bands)
	for i := range entries {
		if !valid[i] {
			continue
		}
		for band := 0; band < bands; band++ {
			shift := band * bandBits
			if shift >= 64 {
				break
			}
			width := bandBits
			if shift+width > 64 {
				width = 64 - shift
			}
			mask := uint64(1)<<uint(width) - 1
			key := bandKey{band: band, value: (hashes[i] >> uint(shift)) & mask}
			buckets[key] = append(buckets[key], i)
		}
	}
	parent := make([]int, len(entries))
	for i := range parent {
		parent[i] = i
	}
	var find func(int) int
	find = func(x int) int {
		for parent[x] != x {
			parent[x] = parent[parent[x]]
			x = parent[x]
		}
		return x
	}
	union := func(a, b int) {
		ra, rb := find(a), find(b)
		if ra != rb {
			parent[rb] = ra
		}
	}
	for _, bucket := range buckets {
		for i := 0; i < len(bucket); i++ {
			for j := i + 1; j < len(bucket); j++ {
				if find(bucket[i]) == find(bucket[j]) {
					continue
				}
				if hammingDistance64(hashes[bucket[i]], hashes[bucket[j]]) <= threshold {
					union(bucket[i], bucket[j])
				}
			}
		}
	}
	clusters := make(map[int][]int, len(entries))
	for i := range entries {
		if !valid[i] {
			continue
		}
		root := find(i)
		clusters[root] = append(clusters[root], i)
	}
	groups := make([][]phashEntry, 0, len(clusters))
	for _, members := range clusters {
		if len(members) < 2 {
			continue
		}
		group := make([]phashEntry, 0, len(members))
		for _, index := range members {
			group = append(group, entries[index])
		}
		sort.Slice(group, func(a, b int) bool { return group[a].AssetID < group[b].AssetID })
		groups = append(groups, group)
	}
	sort.SliceStable(groups, func(a, b int) bool {
		if len(groups[a]) != len(groups[b]) {
			return len(groups[a]) > len(groups[b])
		}
		return groups[a][0].AssetID < groups[b][0].AssetID
	})
	return groups
}

// NearDuplicateGroup is one cluster of visually near-identical assets, biggest
// first within the report. MaxDistance is the largest Hamming distance between
// any two hashes in the cluster (0 means pixel-identical pHashes).
type NearDuplicateGroup struct {
	Assets      []AssetDTO `json:"assets"`
	MaxDistance int        `json:"maxDistance"`
}

// NearDuplicateReport is the result of one perceptual-hash duplicate scan.
type NearDuplicateReport struct {
	Groups    []NearDuplicateGroup `json:"groups"`
	Scanned   int                  `json:"scanned"`
	Threshold int                  `json:"threshold"`
	// Pending counts ready thumbnails still waiting for a hash backfill; a
	// non-zero value means running the scan again will cover more assets.
	Pending int `json:"pending"`
}

const (
	// 8 bits (~12% of the hash) tolerates re-crops and re-compression while
	// still rejecting different photos. 16 is the ceiling that keeps the
	// banding candidate set small.
	nearDuplicateDefaultThreshold = 8
	nearDuplicateMaxThreshold     = 16
	// Cap the lazy backfill per call so the first scan of a large library stays
	// responsive; Pending reports the remainder for the next run.
	nearDuplicateBackfillLimit = 4000
)

// FindNearDuplicates reports groups of assets whose thumbnails have near-identical
// perceptual hashes. It is a lightweight, deterministic complement to the
// embedding-based similarity search: no model, no index build, and it works on
// the thumbnails already on disk.
func (m *Manager) FindNearDuplicates(threshold int) (NearDuplicateReport, error) {
	session, err := m.currentSession()
	if err != nil {
		return NearDuplicateReport{}, err
	}
	if threshold <= 0 {
		threshold = nearDuplicateDefaultThreshold
	}
	if threshold > nearDuplicateMaxThreshold {
		threshold = nearDuplicateMaxThreshold
	}
	pending := m.backfillNearDuplicateHashes(session)
	entries, err := session.store.derivatives.phashEntries(session.ctx)
	if err != nil {
		return NearDuplicateReport{}, err
	}
	clusters := nearDuplicateGroups(entries, threshold)
	ids := make([]string, 0)
	for _, cluster := range clusters {
		for _, entry := range cluster {
			ids = append(ids, string(entry.AssetID))
		}
	}
	assetsByID := make(map[AssetID]AssetDTO, len(ids))
	if len(ids) > 0 {
		session.mu.RLock()
		scan := session.scan
		session.mu.RUnlock()
		page, listErr := session.store.listAssets(session.ctx, AssetQuery{IDs: ids, Limit: len(ids), Sort: "discovered", SortDirection: "desc"}, session.manifest.LibraryID, scan)
		if listErr != nil {
			return NearDuplicateReport{}, listErr
		}
		for _, asset := range page.Items {
			assetsByID[asset.ID] = asset
		}
	}
	report := NearDuplicateReport{Groups: make([]NearDuplicateGroup, 0, len(clusters)), Scanned: len(entries), Threshold: threshold, Pending: pending}
	for _, cluster := range clusters {
		assets := make([]AssetDTO, 0, len(cluster))
		for _, entry := range cluster {
			if asset, ok := assetsByID[entry.AssetID]; ok {
				assets = append(assets, asset)
			}
		}
		if len(assets) < 2 {
			continue
		}
		report.Groups = append(report.Groups, NearDuplicateGroup{Assets: assets, MaxDistance: clusterMaxDistance(cluster)})
	}
	return report, nil
}

func clusterMaxDistance(cluster []phashEntry) int {
	maxDistance := 0
	for i := 0; i < len(cluster); i++ {
		a, ok := parsePHash(cluster[i].PHash)
		if !ok {
			continue
		}
		for j := i + 1; j < len(cluster); j++ {
			b, ok := parsePHash(cluster[j].PHash)
			if !ok {
				continue
			}
			if distance := hammingDistance64(a, b); distance > maxDistance {
				maxDistance = distance
			}
		}
	}
	return maxDistance
}

// backfillNearDuplicateHashes computes and stores hashes for ready thumbnails
// that predate the pHash column, bounded per call so a large library does not
// block the UI on its first scan. Returns the number still pending.
func (m *Manager) backfillNearDuplicateHashes(session *librarySession) int {
	records, err := session.store.derivatives.thumbnailRecordsMissingPHash(session.ctx)
	if err != nil || len(records) == 0 {
		return 0
	}
	limit := nearDuplicateBackfillLimit
	if limit > len(records) {
		limit = len(records)
	}
	writes := make([]derivativeWrite, 0, limit)
	for _, record := range records[:limit] {
		if session.ctx.Err() != nil {
			break
		}
		path := derivativePath(session.root, record.AssetID, derivativeThumbnail, record.CacheKey)
		img, decodeErr := decodeImage(path)
		if decodeErr != nil {
			continue
		}
		hash := perceptualHashString(img)
		if hash == "" {
			continue
		}
		writes = append(writes, derivativeWrite{AssetID: record.AssetID, Variant: derivativeThumbnail, PHash: hash})
	}
	if len(writes) > 0 {
		if err := session.store.derivatives.setPhashes(session.ctx, writes); err != nil {
			return len(records) - limit
		}
	}
	return len(records) - limit
}

// shouldSearchByPHash 决定这次查询走不走「按感知哈希找相似」这条路径。判据只有一条：
// 调用方给了 PHashSimilar 且查询图 id 非空。它和语义检索是两条互斥的通道，谁给条件走谁。
func shouldSearchByPHash(query AssetQuery) bool {
	return query.PHashSimilar != nil && strings.TrimSpace(query.PHashSimilar.AssetID) != ""
}

// listAssetsPHashSimilar 是「感知哈希以图搜图」的主干：确定查询图指纹 → 取既有筛选的候选集
// → 在候选集内按汉明距离升序重排 → 用列表页取行逻辑回填 DTO。语义检索（searchAssetsSemantic）
// 的对称版本：同样先落地文件夹 / 评分 / 标签 / availability 这些筛选，pHash 只在候选集内排序，
// 不绕过它们；查询图自己不出现在结果里。分页游标沿用「分数降序、并列按 id 升序」的形状，
// 分数取「-汉明距离」，所以距离越小分数越高、排得越前。
func (m *Manager) listAssetsPHashSimilar(session *librarySession, query AssetQuery, scan ScanStatus) (AssetPage, error) {
	store := session.store
	threshold := query.PHashSimilar.Threshold
	if threshold <= 0 {
		threshold = nearDuplicateDefaultThreshold
	}
	if threshold > nearDuplicateMaxThreshold {
		threshold = nearDuplicateMaxThreshold
	}
	// 旧库可能还没有指纹：先把 ready 缩略图的指纹补一批（每次有上限），再读全量指纹表。
	m.backfillNearDuplicateHashes(session)
	entries, err := store.derivatives.phashEntries(session.ctx)
	if err != nil {
		return AssetPage{}, err
	}
	hashes := make(map[AssetID]uint64, len(entries))
	for _, entry := range entries {
		if hash, ok := parsePHash(entry.PHash); ok {
			hashes[entry.AssetID] = hash
		}
	}
	targetID := AssetID(strings.TrimSpace(query.PHashSimilar.AssetID))
	target, ok := hashes[targetID]
	if !ok {
		return AssetPage{}, newError(ErrAssetNotFound, "这张照片还没有可用于比对的指纹（可能缺少缩略图，或刚导入还没生成）", map[string]any{"assetId": string(targetID)})
	}
	// 除 pHash 以外的一切筛选先在 SQL 里落地：pHash 只在候选集内重排。
	filterQuery := query
	filterQuery.PHashSimilar = nil
	filterQuery.Semantic = nil
	filterQuery.Search = ""
	filterQuery.Cursor = ""
	filterQuery.Limit = 0
	candidates, _, err := store.assetIDsForQuery(session.ctx, filterQuery)
	if err != nil {
		return AssetPage{}, err
	}
	type rankedAsset struct {
		id       AssetID
		distance int
	}
	ranked := make([]rankedAsset, 0, len(candidates))
	for _, id := range candidates {
		if id == targetID {
			continue
		}
		hash, ok := hashes[id]
		if !ok {
			continue
		}
		distance := hammingDistance64(target, hash)
		if distance <= threshold {
			ranked = append(ranked, rankedAsset{id: id, distance: distance})
		}
	}
	sort.Slice(ranked, func(i, j int) bool {
		if ranked[i].distance != ranked[j].distance {
			return ranked[i].distance < ranked[j].distance
		}
		return ranked[i].id < ranked[j].id
	})
	order := make([]AssetID, len(ranked))
	scores := make(map[AssetID]float64, len(ranked))
	for i, item := range ranked {
		order[i] = item.id
		scores[item.id] = -float64(item.distance)
	}
	return store.embeddingSearchPage(session.ctx, query, session.manifest.LibraryID, scan, order, scores)
}
