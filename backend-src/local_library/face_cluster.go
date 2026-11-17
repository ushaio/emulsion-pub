package local_library

import (
	"sort"
)

// 人脸聚类（Step6）：把同一个 (model_id, model_version) 向量空间里的脸聚成「人」。
// 设计见 .trellis/tasks/10-03-desktop-people-recognition/design.md §4.4，
// 阈值标定见 .trellis/spec/emulsion-desktop/local-ai/face-clustering-threshold.md。
//
// 规则是刻意保守的：把两个不同的人并成一组，用户只能靠人工纠正才能拆开；把同一个
// 人的照片拆成两组，用户顶多多看到一栏。所以合并除了要求「簇平均互相似度」达标，
// 还要求「最弱跨对」不低于 threshold - chain_slack。单链（A~B、B~C 强，但 A~C 弱）
// 正是被这条下限挡住的：{A,B} 和 C 合并时要同时看 A~C，那一对弱边直接否掉合并。
//
// 这个文件是纯算法：输入输出都是普通切片，不碰数据库，因此可以用构造向量把边界
// 情形穷举清楚（face_cluster_test.go）。

const (
	// faceClusterThreshold 是合并两簇所需的平均互相似度。取值理由见规格文档：
	// 不取 LFW 的等错误率点（0.2569），因为聚类里「并成一个人」是不可逆错误，
	// 而 EER 点会放过约 3% 的异人对（本机实测异人相似度上界 0.3364）。
	faceClusterThreshold = 0.45
	// faceClusterChainSlack 允许簇内最弱跨对低于阈值一点，但不能再低：
	// threshold - chain_slack = 0.35 高于实测异人上界，所以在标定数据上
	// 不可能出现假合并的边。
	faceClusterChainSlack = 0.10
	// faceClusterLowQualityMargin 要求低质量（小于 56px）的脸参与的边更相似：
	// 模糊/侧脸的向量本身不稳，用同一阈值会让它们把两个人粘起来。
	faceClusterLowQualityMargin = 0.10
	// faceClusterMaxNeighbors 是每张脸保留的最强邻居上限。相似矩阵是 O(n²)，
	// 一万张脸就是五千万对；只留最强的若干邻居把边表压到 O(n·k)。已知代价：
	// 同一个人的照片超过这个数时，最弱的那些连接会被截掉，于是一个人可能被
	// 拆成几组——按上面的取舍，拆开比并错便宜。截断同时会让「平均相似度」偏
	// 高（弱跨对被丢掉了），所以「最弱跨对下限」是必须的，不能只留平均。
	faceClusterMaxNeighbors = 32
	// faceClusterMinMembers 是成为一个人所需的最少脸数：单张脸还不值得出现在
	// 人物视图里，而它一旦成组就会挤掉真正的人。
	faceClusterMinMembers = 2
	// faceClusterBlockSize 是分块计算相似度的行数。分块只影响计算次序与局部性，
	// 不改变结果：每一对 (a<b) 恰好被算一次。
	faceClusterBlockSize = 512
)

// faceClusterParams 是聚类参数。零值字段会回落到上面的标定常量，单测只覆盖
// 需要构造边界情形的那几项（如把 max_neighbors 调到 1 看截断行为）。
type faceClusterParams struct {
	Threshold        float64
	ChainSlack       float64
	LowQualityMargin float64
	MaxNeighbors     int
	MinMembers       int
	BlockSize        int
}

func faceClusterDefaultParams() faceClusterParams {
	return faceClusterParams{
		Threshold:        faceClusterThreshold,
		ChainSlack:       faceClusterChainSlack,
		LowQualityMargin: faceClusterLowQualityMargin,
		MaxNeighbors:     faceClusterMaxNeighbors,
		MinMembers:       faceClusterMinMembers,
		BlockSize:        faceClusterBlockSize,
	}
}

func (p faceClusterParams) withDefaults() faceClusterParams {
	defaults := faceClusterDefaultParams()
	if p.Threshold <= 0 {
		p.Threshold = defaults.Threshold
	}
	if p.ChainSlack <= 0 {
		p.ChainSlack = defaults.ChainSlack
	}
	if p.LowQualityMargin < 0 {
		p.LowQualityMargin = 0
	}
	if p.MaxNeighbors <= 0 {
		p.MaxNeighbors = defaults.MaxNeighbors
	}
	if p.MinMembers <= 0 {
		p.MinMembers = defaults.MinMembers
	}
	if p.BlockSize <= 0 {
		p.BlockSize = defaults.BlockSize
	}
	return p
}

// faceClusterInput 是参与聚类的一张脸。Vector 会被 L2 归一化（拷贝一份，
// 不改调用方的数据）。
type faceClusterInput struct {
	FaceID  string
	AssetID AssetID
	Quality string
	Vector  []float32
}

// faceClusterGroup 是一个聚类结果。FaceIDs 按 face_id 升序；上层的 person_id
// 由成员集合推导，所以同样的输入必然得到同样的分组。
type faceClusterGroup struct {
	FaceIDs     []string
	CoverFaceID string
}

// faceClusterNeighbor 是边表里的一条单向引用。
type faceClusterNeighbor struct {
	index      int
	similarity float64
}

// faceClusterEdge 是去重后的无向边，lowQuality 表示两端至少有一端是低质量脸。
type faceClusterEdge struct {
	a          int
	b          int
	similarity float64
	lowQuality bool
}

// faceClusterPairStats 是两簇之间全部跨簇边的汇总。minimum 是其中最小的那条，
// 它才是「链接不能一边倒」这条规则的依据：平均相似度高但存在一条弱边时，合并
// 必须被否掉（单链用例）。
type faceClusterPairStats struct {
	sum           float64
	minimum       float64
	count         int
	lowQualityLow bool
}

// faceClusterFaces 是聚类主函数。返回的每个分组至少 MinMembers 张脸，
// 按成员 face_id 排序；少于两张脸的分组（含单张脸）不返回。
func faceClusterFaces(faces []faceClusterInput, params faceClusterParams) []faceClusterGroup {
	params = params.withDefaults()
	if len(faces) < params.MinMembers {
		return nil
	}
	vectors := make([][]float32, len(faces))
	lowQuality := make([]bool, len(faces))
	for index, face := range faces {
		vectors[index] = l2NormalizedVector(face.Vector)
		lowQuality[index] = face.Quality == faceQualityLow
	}
	edges := buildFaceClusterEdges(vectors, lowQuality, params)
	return clusterFaceGroups(faces, vectors, lowQuality, edges, params)
}

// buildFaceClusterEdges 分块算余弦，每张脸只留最强的 MaxNeighbors 个邻居，
// 再把两个方向合起来去重成边表。邻居与边都按「相似度降序、下标升序」排列，
// 这样后面的贪心合并次序是确定的。
func buildFaceClusterEdges(vectors [][]float32, lowQuality []bool, params faceClusterParams) []faceClusterEdge {
	neighbors := make([][]faceClusterNeighbor, len(vectors))
	for blockA := 0; blockA < len(vectors); blockA += params.BlockSize {
		endA := min(blockA+params.BlockSize, len(vectors))
		for blockB := blockA; blockB < len(vectors); blockB += params.BlockSize {
			endB := min(blockB+params.BlockSize, len(vectors))
			for a := blockA; a < endA; a++ {
				start := blockB
				if blockA == blockB {
					start = a + 1
				}
				for b := start; b < endB; b++ {
					similarity := faceVectorDot(vectors[a], vectors[b])
					neighbors[a] = retainFaceClusterNeighbor(neighbors[a], b, similarity, params.MaxNeighbors)
					neighbors[b] = retainFaceClusterNeighbor(neighbors[b], a, similarity, params.MaxNeighbors)
				}
			}
		}
	}
	edges := make([]faceClusterEdge, 0, len(vectors)*2)
	seen := make(map[int64]struct{}, len(vectors)*2)
	for a := range neighbors {
		for _, neighbor := range neighbors[a] {
			low, high := a, neighbor.index
			if low > high {
				low, high = high, low
			}
			key := int64(low)<<32 | int64(high)
			if _, duplicate := seen[key]; duplicate {
				continue
			}
			seen[key] = struct{}{}
			edges = append(edges, faceClusterEdge{
				a:          low,
				b:          high,
				similarity: neighbor.similarity,
				lowQuality: lowQuality[low] || lowQuality[high],
			})
		}
	}
	sort.Slice(edges, func(i, j int) bool {
		if edges[i].similarity != edges[j].similarity {
			return edges[i].similarity > edges[j].similarity
		}
		if edges[i].a != edges[j].a {
			return edges[i].a < edges[j].a
		}
		return edges[i].b < edges[j].b
	})
	return edges
}

// retainFaceClusterNeighbor 把一条候选邻居插进已按相似度降序（同分按下标升序）
// 排好的小切片，超出上限就从尾部丢掉最弱的那条。
func retainFaceClusterNeighbor(neighbors []faceClusterNeighbor, index int, similarity float64, limit int) []faceClusterNeighbor {
	if limit <= 0 {
		return neighbors
	}
	if len(neighbors) >= limit {
		if last := neighbors[len(neighbors)-1]; similarity < last.similarity ||
			(similarity == last.similarity && index > last.index) {
			return neighbors
		}
	}
	neighbors = append(neighbors, faceClusterNeighbor{index: index, similarity: similarity})
	position := len(neighbors) - 1
	for position > 0 {
		previous := neighbors[position-1]
		if previous.similarity > similarity ||
			(previous.similarity == similarity && previous.index < index) {
			break
		}
		neighbors[position] = previous
		position--
	}
	neighbors[position] = faceClusterNeighbor{index: index, similarity: similarity}
	if len(neighbors) > limit {
		neighbors = neighbors[:limit]
	}
	return neighbors
}

// clusterFaceGroups 按「相似度降序扫边 + 并查集」做贪心合并（design §4.4：
// 边按相似度降序、下标 tie-break，所以合并次序对同一份输入是确定的）。
//
// 每次合并前都现场重算两簇之间全部跨簇边的统计，而不是用某一轮开始的快照：
// 快照会在别的合并发生后过期，从而漏看刚被并进来的那条弱边——单链 A~B~C 里
// 先把 B 和 C 并起来，再拿「A 与 B 的旧统计」去并 A，就会漏掉 A~C 这条弱边，
// 把三个人并成一组。合并条件（design §4.4）：
//  1. 平均互相似度 >= threshold；
//  2. 最弱跨对 >= threshold - chain_slack；
//  3. 低质量脸参与的每一对都要 >= threshold + low_quality_margin；
//  4. 两簇的 asset 集合不相交（同一张照片里的两张脸不是同一个人）。
func clusterFaceGroups(faces []faceClusterInput, vectors [][]float32, lowQuality []bool, edges []faceClusterEdge, params faceClusterParams) []faceClusterGroup {
	parent := make([]int, len(faces))
	members := make([][]int, len(faces))
	assets := make([]map[AssetID]struct{}, len(faces))
	for index := range faces {
		parent[index] = index
		members[index] = []int{index}
		assets[index] = map[AssetID]struct{}{faces[index].AssetID: {}}
	}
	// find 带路径压缩，根固定取簇内最小下标：同一份输入的合并次序与结果都确定。
	var find func(int) int
	find = func(index int) int {
		for parent[index] != index {
			parent[index] = parent[parent[index]]
			index = parent[index]
		}
		return index
	}
	merge := func(a, b int) {
		root, absorbed := a, b
		if root > absorbed {
			root, absorbed = absorbed, root
		}
		parent[absorbed] = root
		for asset := range assets[absorbed] {
			assets[root][asset] = struct{}{}
		}
		assets[absorbed] = nil
		members[root] = append(members[root], members[absorbed]...)
		members[absorbed] = nil
	}

	// incident 把边表按端点索引重排，crossStats 才能只沿着一簇的成员找跨边。
	incident := make([][]faceClusterEdge, len(faces))
	for _, edge := range edges {
		incident[edge.a] = append(incident[edge.a], edge)
		incident[edge.b] = append(incident[edge.b], edge)
	}
	// crossStats 现场重算两簇之间全部跨簇边。迭代成员较少的一簇，代价与该簇
	// 大小成正比，而不是与整张边表成正比。
	crossStats := func(rootA, rootB int) faceClusterPairStats {
		stat := faceClusterPairStats{}
		scan, other := rootA, rootB
		if len(members[rootB]) < len(members[rootA]) {
			scan, other = rootB, rootA
		}
		for _, member := range members[scan] {
			for _, edge := range incident[member] {
				partner := edge.a
				if partner == member {
					partner = edge.b
				}
				if find(partner) != other {
					continue
				}
				stat.sum += edge.similarity
				stat.count++
				if stat.count == 1 || edge.similarity < stat.minimum {
					stat.minimum = edge.similarity
				}
				if edge.lowQuality && edge.similarity < params.Threshold+params.LowQualityMargin {
					stat.lowQualityLow = true
				}
			}
		}
		return stat
	}

	for _, edge := range edges {
		rootA, rootB := find(edge.a), find(edge.b)
		if rootA == rootB {
			continue
		}
		stat := crossStats(rootA, rootB)
		if stat.count == 0 || stat.lowQualityLow {
			continue
		}
		if stat.sum/float64(stat.count) < params.Threshold {
			continue
		}
		if stat.minimum < params.Threshold-params.ChainSlack {
			continue
		}
		if faceAssetSetsOverlap(assets[rootA], assets[rootB]) {
			continue
		}
		merge(rootA, rootB)
	}

	groups := make([]faceClusterGroup, 0, len(faces))
	for _, indexes := range members {
		if len(indexes) < params.MinMembers {
			continue
		}
		// 成员按下标升序参与封面打分：求和的次序与合并历史无关，同一份输入
		// 必然得到同一个封面。
		sorted := append([]int(nil), indexes...)
		sort.Ints(sorted)
		groups = append(groups, faceClusterGroup{
			FaceIDs:     faceClusterFaceIDs(faces, sorted),
			CoverFaceID: faceClusterCover(faces, vectors, lowQuality, sorted),
		})
	}
	sort.Slice(groups, func(i, j int) bool {
		return faceIDsLess(groups[i].FaceIDs, groups[j].FaceIDs)
	})
	return groups
}

// faceClusterCover 取 medoid 作封面：先在 standard 质量的脸里选（低质量脸的
// 向量不可靠，不该当门面），再选到簇内其它脸余弦之和最大的那张，同分取
// face_id 最小的。簇里全是低质量脸时才退而用全部成员。
func faceClusterCover(faces []faceClusterInput, vectors [][]float32, lowQuality []bool, members []int) string {
	candidates := members
	standard := make([]int, 0, len(members))
	for _, index := range members {
		if !lowQuality[index] {
			standard = append(standard, index)
		}
	}
	if len(standard) > 0 {
		candidates = standard
	}
	best := -1
	bestScore := 0.0
	for _, index := range candidates {
		score := 0.0
		for _, other := range members {
			if other == index {
				continue
			}
			score += faceVectorDot(vectors[index], vectors[other])
		}
		if best < 0 || score > bestScore || (score == bestScore && faces[index].FaceID < faces[best].FaceID) {
			best, bestScore = index, score
		}
	}
	return faces[best].FaceID
}

func faceClusterFaceIDs(faces []faceClusterInput, members []int) []string {
	ids := make([]string, 0, len(members))
	for _, index := range members {
		ids = append(ids, faces[index].FaceID)
	}
	sort.Strings(ids)
	return ids
}

func faceIDsLess(a, b []string) bool {
	for index := 0; index < len(a) && index < len(b); index++ {
		if a[index] != b[index] {
			return a[index] < b[index]
		}
	}
	return len(a) < len(b)
}

func faceAssetSetsOverlap(a, b map[AssetID]struct{}) bool {
	small, large := a, b
	if len(small) > len(large) {
		small, large = large, small
	}
	for asset := range small {
		if _, exists := large[asset]; exists {
			return true
		}
	}
	return false
}

// faceVectorDot 是归一化向量的余弦相似度。长度不一致按 0 处理（坏行不该
// 让整个任务崩掉，也不该伪装成相似）。
func faceVectorDot(a, b []float32) float64 {
	if len(a) != len(b) || len(a) == 0 {
		return 0
	}
	var sum float64
	for index := range a {
		sum += float64(a[index]) * float64(b[index])
	}
	return sum
}
