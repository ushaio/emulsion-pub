package local_library

import "math"

// 人脸几何过滤（design.md §4.1，移植 AfterFrame 的 plausibleFace）。
//
// 检测器给出的是「这张脸长什么样」的统计判断，它对人脸图案（招牌上的笑脸、
// 插画、雕像）同样会给出高分框。比例检查补上第二道门：真实人脸的五个关键点
// 之间有一组稳定的比例关系，把五个点按两眼连线去旋转后，这组比例与旋转、与
// 人脸在画面里的位置都无关。
//
// 常量刻意集中在这里，并且全部是可以在样本集上重新标定的：不同相机、不同
// 人脸占比的真实照片会落到不同的分布上。
const (
	// faceMinConfidence 比检测器自身的默认值（0.9）低：侧脸、小脸、戴眼镜的脸
	// 分数常落在 0.7~0.9，用 0.9 会整片漏检；0.65 以下的框则几乎都是误检。
	faceMinConfidence = 0.65
	// faceDetectionScoreFloor 是传给检测器的下限，比 faceMinConfidence 略低，
	// 免得 0.6501 这种刚好及格的框在检测器内部就被砍掉。权威门槛是
	// faceMinConfidence，检测器门槛只影响它交给我们的候选数量。
	faceDetectionScoreFloor = 0.6

	// faceMinBoxEdgePixels 是最小可辨认人脸：再小的框即使真的是脸，
	// 对齐到 112×112 也只是把马赛克放大，特征没有辨识力。
	faceMinBoxEdgePixels = 48.0
	// faceLowQualityBoxEdgePixels 以下记 low：仍然入库（用户可能就是想找
	// 合影里远处的那个人），但聚类时要求更高的相似度。
	faceLowQualityBoxEdgePixels = 56.0

	faceEyeDistanceMinPixels = 8.0
	faceEyeDistanceMinRatio  = 0.16
	faceEyeDistanceMaxRatio  = 0.82

	faceEyeToMouthMinRatio = 0.16
	faceEyeToMouthMaxRatio = 0.88

	// 鼻尖必须落在两眼连线与嘴连线的纵向区间内，允许一点上下容差（张嘴、
	// 角度造成的透视误差）；容差取下跨度的比例与框高的比例中较大者。
	faceNoseVerticalToleranceRatio    = 0.12
	faceNoseVerticalToleranceMinRatio = 0.02
	faceNoseOffsetMaxRatio            = 0.62
	faceMouthOffsetMaxRatio           = 0.72
	faceMouthWidthMinRatio            = 0.28
	faceMouthWidthMaxRatio            = 1.65

	faceQualityLow      = "low"
	faceQualityStandard = "standard"
	// faceQualitySkipped 只出现在 face_index_status 里（内容哈希没变，
	// 这一轮没有重新分析），永远不写进 asset_faces。
	faceQualitySkipped = "skipped"

	// faceLandmarkCount 是 YuNet 给出的关键点个数（右眼、左眼、鼻尖、两个嘴角）。
	faceLandmarkCount = 5
)

// faceLandmark 是一个关键点，坐标是它被检测时所在像素缓冲的像素坐标。
type faceLandmark struct {
	X float64
	Y float64
}

// faceLandmarks 是 YuNet 给出的五个点，顺序与 SFace 模板严格配对：
// 0 右眼（画面左侧）、1 左眼、2 鼻尖、3 右嘴角、4 左嘴角。绝不重排左右。
type faceLandmarks [faceLandmarkCount]faceLandmark

// faceBox 是像素坐标下的人脸框（左上角 + 宽高）。
type faceBox struct {
	X      float64
	Y      float64
	Width  float64
	Height float64
}

// faceDetection 是人脸插件的检测结果在校验之后的样子。
type faceDetection struct {
	Box       faceBox
	Landmarks faceLandmarks
	Score     float64
}

// faceDetectionMetrics 是把五个点按两眼连线去旋转之后量出来的比例。
type faceDetectionMetrics struct {
	eyeDistance float64
	eyeToMouth  float64
	noseOffset  float64
	mouthOffset float64
	mouthWidth  float64
	// noseBetweenEyesAndMouth 是「鼻尖在两眼与嘴的纵向区间内（含容差）」。
	noseBetweenEyesAndMouth bool
}

// plausibleFace 判断一个检测框是不是一张可信的真脸。
func plausibleFace(detection faceDetection) bool {
	if math.IsNaN(detection.Score) || detection.Score < faceMinConfidence {
		return false
	}
	box := detection.Box
	if box.Width <= 0 || box.Height <= 0 || math.IsNaN(box.Width) || math.IsNaN(box.Height) {
		return false
	}
	if math.Min(box.Width, box.Height) < faceMinBoxEdgePixels {
		return false
	}
	metrics, ok := faceDetectionMetricsFor(detection.Landmarks, box)
	if !ok {
		return false
	}
	// 眼距：既要有足够的像素（否则五个点是噪点），也不能大过整张框。
	if metrics.eyeDistance < math.Max(faceEyeDistanceMinPixels, faceEyeDistanceMinRatio*box.Width) {
		return false
	}
	if metrics.eyeDistance > faceEyeDistanceMaxRatio*box.Width {
		return false
	}
	// 眼到嘴的纵向距离相对框高：太低说明点挤在一起，太高说明框住的是别的东西。
	if metrics.eyeToMouth < faceEyeToMouthMinRatio*box.Height ||
		metrics.eyeToMouth > faceEyeToMouthMaxRatio*box.Height {
		return false
	}
	if !metrics.noseBetweenEyesAndMouth {
		return false
	}
	// 鼻尖与嘴中点的横向偏移，都以眼距为单位。
	if metrics.noseOffset > faceNoseOffsetMaxRatio*metrics.eyeDistance {
		return false
	}
	if metrics.mouthOffset > faceMouthOffsetMaxRatio*metrics.eyeDistance {
		return false
	}
	// 嘴宽。
	if metrics.mouthWidth < faceMouthWidthMinRatio*metrics.eyeDistance ||
		metrics.mouthWidth > faceMouthWidthMaxRatio*metrics.eyeDistance {
		return false
	}
	return true
}

// faceDetectionQuality 给通过几何过滤的脸打质量分。
func faceDetectionQuality(detection faceDetection) string {
	if math.Min(detection.Box.Width, detection.Box.Height) < faceLowQualityBoxEdgePixels {
		return faceQualityLow
	}
	return faceQualityStandard
}

// faceDetectionMetricsFor 先把五个点按两眼连线去旋转，再量比例。
//
// 不旋转的话，一张歪头照片的「鼻尖横向偏移」会被旋转本身放大，正脸也会被拒；
// 旋转之后所有横向比较都在「两眼水平」这个坐标系里做。
func faceDetectionMetricsFor(points faceLandmarks, box faceBox) (faceDetectionMetrics, bool) {
	rightEye, leftEye := points[0], points[1]
	nose, rightMouth, leftMouth := points[2], points[3], points[4]
	for _, point := range points {
		if math.IsNaN(point.X) || math.IsNaN(point.Y) || math.IsInf(point.X, 0) || math.IsInf(point.Y, 0) {
			return faceDetectionMetrics{}, false
		}
	}

	angle := math.Atan2(leftEye.Y-rightEye.Y, leftEye.X-rightEye.X)
	sin, cos := math.Sincos(-angle)
	rotate := func(point faceLandmark) faceLandmark {
		dx, dy := point.X-rightEye.X, point.Y-rightEye.Y
		return faceLandmark{
			X: rightEye.X + dx*cos - dy*sin,
			Y: rightEye.Y + dx*sin + dy*cos,
		}
	}
	leftEye = rotate(leftEye)
	nose = rotate(nose)
	rightMouth = rotate(rightMouth)
	leftMouth = rotate(leftMouth)

	eyeMidX := (rightEye.X + leftEye.X) / 2
	eyeMidY := (rightEye.Y + leftEye.Y) / 2
	mouthMidX := (rightMouth.X + leftMouth.X) / 2
	mouthMidY := (rightMouth.Y + leftMouth.Y) / 2

	metrics := faceDetectionMetrics{
		eyeDistance: math.Hypot(leftEye.X-rightEye.X, leftEye.Y-rightEye.Y),
		eyeToMouth:  math.Hypot(mouthMidX-eyeMidX, mouthMidY-eyeMidY),
		noseOffset:  math.Abs(nose.X - eyeMidX),
		mouthOffset: math.Abs(mouthMidX - eyeMidX),
		mouthWidth:  math.Abs(leftMouth.X - rightMouth.X),
	}

	lower, upper := eyeMidY, mouthMidY
	if lower > upper {
		lower, upper = upper, lower
	}
	tolerance := math.Max(faceNoseVerticalToleranceRatio*(upper-lower), faceNoseVerticalToleranceMinRatio*box.Height)
	metrics.noseBetweenEyesAndMouth = nose.Y >= lower-tolerance && nose.Y <= upper+tolerance
	return metrics, true
}
