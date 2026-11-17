package local_library

import (
	"reflect"
	"testing"
)

// 人脸聚类的单测：全部用构造向量，不依赖照片或人脸插件。向量的余弦就是
// 相似度，所以每个用例都能把「谁该和谁一组」算清楚再断言。

func faceClusterTestFace(id, asset, quality string, vector ...float32) faceClusterInput {
	return faceClusterInput{FaceID: id, AssetID: AssetID(asset), Quality: quality, Vector: vector}
}

// faceClusterChainFaces 构造单链：A~B=0.85、B~C≈0.75、A~C=0.30。三个都是
// 单位向量（A=(1,0,0)、B=(0.85,0.5268,0)、C=(0.30,0.9394,0.166)）。
// A~B 明显强于 B~C，所以「先并哪一端」没有歧义：一定是先并 A~B，C 再试图
// 并入时被 A~C 这条弱边挡住。
func faceClusterChainFaces() []faceClusterInput {
	return []faceClusterInput{
		faceClusterTestFace("face-a", "asset-1", faceQualityStandard, 1, 0, 0),
		faceClusterTestFace("face-b", "asset-2", faceQualityStandard, 0.85, 0.5268, 0),
		faceClusterTestFace("face-c", "asset-3", faceQualityStandard, 0.30, 0.9394, 0.166),
	}
}

func faceClusterGroupSummary(groups []faceClusterGroup) string {
	summary := ""
	for _, group := range groups {
		summary += "["
		for index, id := range group.FaceIDs {
			if index > 0 {
				summary += " "
			}
			summary += id
		}
		summary += "→" + group.CoverFaceID + "]"
	}
	return summary
}

// 单链里 A~B 与 B~C 都很像，但 A~C 只有 0.30（低于 threshold - chain_slack
// = 0.35）：{A,B} 可以成组，把 C 也并进来就会被 A~C 这条弱边否掉。
func TestFaceClusterChainDoesNotMergeWeakEnds(t *testing.T) {
	groups := faceClusterFaces(faceClusterChainFaces(), faceClusterDefaultParams())
	if len(groups) != 1 {
		t.Fatalf("单链应只并出 A~B 一组，实际 %d 组：%s", len(groups), faceClusterGroupSummary(groups))
	}
	if got := groups[0].FaceIDs; !reflect.DeepEqual(got, []string{"face-a", "face-b"}) {
		t.Fatalf("单链成组的应是 A~B，实际 %v", got)
	}
}

// 把 A~C 抬到 0.40（仍在 chain_slack 之内）就该能并成一簇：下限不是禁止
// 链式相近，只是不允许「一边倒」的链。C=(0.40,0.7783,0.484) 时
// A~C=0.40、B~C≈0.75。
func TestFaceClusterChainMergesWithinSlack(t *testing.T) {
	faces := []faceClusterInput{
		faceClusterTestFace("face-a", "asset-1", faceQualityStandard, 1, 0, 0),
		faceClusterTestFace("face-b", "asset-2", faceQualityStandard, 0.85, 0.5268, 0),
		faceClusterTestFace("face-c", "asset-3", faceQualityStandard, 0.40, 0.7783, 0.484),
	}
	groups := faceClusterFaces(faces, faceClusterDefaultParams())
	if len(groups) != 1 || len(groups[0].FaceIDs) != 3 {
		t.Fatalf("chain_slack 之内的链应并成一簇，实际：%s", faceClusterGroupSummary(groups))
	}
}

// 同一张照片里的两张脸不可能是同一个人（cannot-link）。这里 a、b 同图且
// 相似度 0.9，更巧的是 a 还和 c、d（不同图、同向）成簇——b 依然不能因为
// 「和簇里每个人都很像」而被吸进去。
func TestFaceClusterCannotLinkFacesOfTheSameAsset(t *testing.T) {
	faces := []faceClusterInput{
		faceClusterTestFace("face-a", "asset-one", faceQualityStandard, 1, 0, 0),
		faceClusterTestFace("face-b", "asset-one", faceQualityStandard, 0.9, 0.4359, 0),
		faceClusterTestFace("face-c", "asset-two", faceQualityStandard, 1, 0, 0),
		faceClusterTestFace("face-d", "asset-three", faceQualityStandard, 1, 0, 0),
	}
	groups := faceClusterFaces(faces, faceClusterDefaultParams())
	if len(groups) != 1 {
		t.Fatalf("应恰好并出一组，实际 %d 组：%s", len(groups), faceClusterGroupSummary(groups))
	}
	if got := groups[0].FaceIDs; !reflect.DeepEqual(got, []string{"face-a", "face-c", "face-d"}) {
		t.Fatalf("同图的两张脸不能同组，期望 A+C+D，实际 %v", got)
	}
}

// 余弦 0.50 对两张 standard 脸足够成组，对「standard + low」不够：
// low 质量参与的对要求 threshold + low_quality_margin = 0.55。
func TestFaceClusterLowQualityNeedsHigherSimilarity(t *testing.T) {
	standard := faceClusterTestFace("face-standard", "asset-1", faceQualityStandard, 1, 0, 0)
	standardPeer := faceClusterTestFace("face-peer", "asset-2", faceQualityStandard, 0.5, 0.8660, 0)
	lowPeer := faceClusterTestFace("face-low", "asset-2", faceQualityLow, 0.5, 0.8660, 0)

	if groups := faceClusterFaces([]faceClusterInput{standard, lowPeer}, faceClusterDefaultParams()); len(groups) != 0 {
		t.Fatalf("低质量脸需要更高阈值，0.50 不该成组，实际：%s", faceClusterGroupSummary(groups))
	}
	if groups := faceClusterFaces([]faceClusterInput{standard, standardPeer}, faceClusterDefaultParams()); len(groups) != 1 {
		t.Fatalf("两张 standard 脸 0.50 应成组，实际：%s", faceClusterGroupSummary(groups))
	}
}

// 封面取 medoid，而且优先 standard 质量：这里低质量脸正好在两张 standard 脸的
// 正中间（中心性 1.8 高于两张 standard 的 1.52），是唯一的几何中心，但它是 low，
// 封面必须落到 standard 的两张里——那两张互为镜像、中心性完全相同，于是按
// face_id 取较小的 face-b。
func TestFaceClusterCoverIsAMedoidAndPrefersStandardQuality(t *testing.T) {
	faces := []faceClusterInput{
		faceClusterTestFace("face-low", "asset-1", faceQualityLow, 1, 0, 0),
		faceClusterTestFace("face-b", "asset-2", faceQualityStandard, 0.9, 0.43589, 0),
		faceClusterTestFace("face-c", "asset-3", faceQualityStandard, 0.9, -0.43589, 0),
	}
	groups := faceClusterFaces(faces, faceClusterDefaultParams())
	if len(groups) != 1 || len(groups[0].FaceIDs) != 3 {
		t.Fatalf("三张脸两两余弦都 >= 0.62，应并成一簇，实际：%s", faceClusterGroupSummary(groups))
	}
	if cover := groups[0].CoverFaceID; cover != "face-b" {
		t.Fatalf("封面应是 standard 里 face_id 较小的 medoid face-b，实际 %q", cover)
	}
}

// 同一份输入跑两次结果必须一致；输入顺序打乱也不能改变「谁和谁一组」。
func TestFaceClusterIsDeterministic(t *testing.T) {
	faces := []faceClusterInput{
		faceClusterTestFace("face-a", "asset-1", faceQualityStandard, 1, 0, 0),
		faceClusterTestFace("face-b", "asset-2", faceQualityStandard, 1, 0, 0),
		faceClusterTestFace("face-c", "asset-3", faceQualityStandard, 0, 1, 0),
		faceClusterTestFace("face-d", "asset-4", faceQualityStandard, 0, 1, 0),
	}
	first := faceClusterFaces(faces, faceClusterDefaultParams())
	second := faceClusterFaces(faces, faceClusterDefaultParams())
	if !reflect.DeepEqual(first, second) {
		t.Fatalf("同一输入两次运行结果不一致：%s / %s", faceClusterGroupSummary(first), faceClusterGroupSummary(second))
	}
	shuffled := []faceClusterInput{faces[3], faces[1], faces[2], faces[0]}
	if got := faceClusterFaces(shuffled, faceClusterDefaultParams()); !reflect.DeepEqual(got, first) {
		t.Fatalf("打乱输入顺序改变了分组：%s / %s", faceClusterGroupSummary(first), faceClusterGroupSummary(got))
	}
}

// max_neighbors 截断的已知代价：只留 1 个邻居时，单链里那条 0.30 的弱边直接
// 不进边表，于是 A~B 与 B~C 会把三张脸并成一簇。这个用例固定住「截断会漏弱边」
// 这件事，提醒后来者不要为了省时间把 max_neighbors 调得过小。
func TestFaceClusterNeighborBudgetCanHideWeakEdges(t *testing.T) {
	params := faceClusterDefaultParams()
	params.MaxNeighbors = 1
	groups := faceClusterFaces(faceClusterChainFaces(), params)
	if len(groups) != 1 || len(groups[0].FaceIDs) != 3 {
		t.Fatalf("max_neighbors=1 时弱边被截掉，期望三张脸并成一簇，实际：%s", faceClusterGroupSummary(groups))
	}
}

// 标定常量是照着本机数据定的（见 .trellis/spec/emulsion-desktop/local-ai/
// face-clustering-threshold.md）：改它们必须同时改规格文档，这个用例就是那道门。
func TestFaceClusterDefaultsMatchCalibration(t *testing.T) {
	params := faceClusterDefaultParams()
	expected := faceClusterParams{
		Threshold:        0.45,
		ChainSlack:       0.10,
		LowQualityMargin: 0.10,
		MaxNeighbors:     32,
		MinMembers:       2,
		BlockSize:        512,
	}
	if !reflect.DeepEqual(params, expected) {
		t.Fatalf("聚类默认参数与标定值不一致：%+v", params)
	}
}
