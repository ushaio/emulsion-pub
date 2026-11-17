package local_library

import (
	"math"
	"testing"
)

// canonicalFace 造一张「标准人脸」：五点在框内的比例取 design.md §4.1 的中位
// 附近，每条比例单独改一个，就能测出它在哪道门上被拦下。
//
// 基准（size=200，框左上角在 100,100）：眼距 80、眼到嘴 85、嘴宽 60、鼻与嘴
// 都正对眼中点。
func canonicalFace(x, y, size, score float64) faceDetection {
	scale := size / 200
	return faceDetection{
		Box: faceBox{X: x, Y: y, Width: size, Height: size},
		Landmarks: faceLandmarks{
			{X: x + 60*scale, Y: y + 70*scale},
			{X: x + 140*scale, Y: y + 70*scale},
			{X: x + 100*scale, Y: y + 120*scale},
			{X: x + 70*scale, Y: y + 155*scale},
			{X: x + 130*scale, Y: y + 155*scale},
		},
		Score: score,
	}
}

// rotateLandmarks 把五点在框中心附近整体旋转，用来证明比例检查与歪头无关。
func rotateLandmarks(detection faceDetection, degrees float64) faceDetection {
	angle := degrees * math.Pi / 180
	sin, cos := math.Sincos(angle)
	centerX := detection.Box.X + detection.Box.Width/2
	centerY := detection.Box.Y + detection.Box.Height/2
	rotate := func(point faceLandmark) faceLandmark {
		dx, dy := point.X-centerX, point.Y-centerY
		return faceLandmark{X: centerX + dx*cos - dy*sin, Y: centerY + dx*sin + dy*cos}
	}
	for index, point := range detection.Landmarks {
		detection.Landmarks[index] = rotate(point)
	}
	return detection
}

func TestPlausibleFaceAcceptsCanonicalFaces(t *testing.T) {
	for _, size := range []float64{48, 60, 200, 600} {
		detection := canonicalFace(20, 30, size, 0.9)
		if !plausibleFace(detection) {
			t.Fatalf("标准人脸（边长 %.0f）应通过几何过滤", size)
		}
	}
}

func TestPlausibleFaceAcceptsTiltedFace(t *testing.T) {
	// 歪头必须由「先去旋转再量比例」吸收掉：不做去旋转的话，60° 的歪头会把
	// 鼻尖与嘴中点的横向偏移放大到远超阈值。
	for _, degrees := range []float64{-60, -25, 25, 60} {
		detection := rotateLandmarks(canonicalFace(100, 100, 200, 0.9), degrees)
		if !plausibleFace(detection) {
			t.Fatalf("歪头 %.0f° 的人脸应通过几何过滤", degrees)
		}
	}
}

func TestPlausibleFaceRejectsDetections(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*faceDetection)
	}{
		{"分数低于门槛", func(d *faceDetection) { d.Score = 0.649 }},
		{"分数为 NaN", func(d *faceDetection) { d.Score = math.NaN() }},
		{"框宽为零", func(d *faceDetection) { d.Box.Width = 0 }},
		{"框高为负", func(d *faceDetection) { d.Box.Height = -10 }},
		{"框宽为 NaN", func(d *faceDetection) { d.Box.Width = math.NaN() }},
		{"框太小（招牌上的远脸）", func(d *faceDetection) { *d = canonicalFace(100, 100, 40, 0.9) }},
		{"眼距小于像素下限", func(d *faceDetection) {
			// 框 48 时比例下限是 0.16×48 = 7.68px，而像素下限是 8px：
			// 7.9px 正好夹在两者之间，只有像素下限能拦下它。
			d.Box = faceBox{X: 0, Y: 0, Width: 48, Height: 48}
			d.Landmarks[0] = faceLandmark{X: 18, Y: 16}
			d.Landmarks[1] = faceLandmark{X: 25.9, Y: 16}
			d.Landmarks[2] = faceLandmark{X: 22, Y: 24}
			d.Landmarks[3] = faceLandmark{X: 16, Y: 34}
			d.Landmarks[4] = faceLandmark{X: 28, Y: 34}
		}},
		{"眼距小过框宽的 16%", func(d *faceDetection) { d.Landmarks[0].X += 30; d.Landmarks[1].X -= 30 }},
		{"眼距大过框宽的 82%", func(d *faceDetection) { d.Landmarks[0].X -= 100; d.Landmarks[1].X += 100 }},
		{"眼到嘴太近（比例失真）", func(d *faceDetection) {
			d.Landmarks[3].Y = 180
			d.Landmarks[4].Y = 180
			d.Landmarks[2].Y = 175
		}},
		{"眼到嘴太远（框住的不是脸）", func(d *faceDetection) {
			d.Landmarks[3].Y = 350
			d.Landmarks[4].Y = 350
		}},
		{"鼻尖落在嘴下面", func(d *faceDetection) { d.Landmarks[2].Y = 300 }},
		{"鼻尖横向偏移过大", func(d *faceDetection) { d.Landmarks[2].X = 260 }},
		{"嘴中点横向偏移过大", func(d *faceDetection) {
			d.Landmarks[3].X += 70
			d.Landmarks[4].X += 70
		}},
		{"嘴宽小过眼距的 28%", func(d *faceDetection) {
			d.Landmarks[3].X = 195
			d.Landmarks[4].X = 205
		}},
		{"嘴宽大过眼距的 165%", func(d *faceDetection) {
			d.Landmarks[3].X = 120
			d.Landmarks[4].X = 280
		}},
		{"关键点全重合（点阵/纹理）", func(d *faceDetection) {
			for index := range d.Landmarks {
				d.Landmarks[index] = faceLandmark{X: 200, Y: 170}
			}
		}},
		{"关键点连成一条横线", func(d *faceDetection) {
			for index := range d.Landmarks {
				d.Landmarks[index].Y = 170
			}
		}},
		{"关键点含 NaN", func(d *faceDetection) { d.Landmarks[2].X = math.NaN() }},
		{"关键点含无穷", func(d *faceDetection) { d.Landmarks[4].Y = math.Inf(1) }},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			detection := canonicalFace(100, 100, 200, 0.9)
			testCase.mutate(&detection)
			if plausibleFace(detection) {
				t.Fatalf("这个检测不该被判定为可信人脸：%+v", detection)
			}
		})
	}
}

func TestPlausibleFaceKeepsBoundaryScores(t *testing.T) {
	detection := canonicalFace(100, 100, 200, faceMinConfidence)
	if !plausibleFace(detection) {
		t.Fatal("正好等于门槛的分数应通过（门槛是闭区间下界）")
	}
	// 48px 是硬门槛：47.9 的框即使比例完美也要被丢。
	detection = canonicalFace(100, 100, 48, 0.9)
	if !plausibleFace(detection) {
		t.Fatal("48px 的框是下限本身，应通过")
	}
	detection = canonicalFace(100, 100, 47.9, 0.9)
	if plausibleFace(detection) {
		t.Fatal("47.9px 的框低于硬门槛，应被丢弃")
	}
}

func TestFaceDetectionQualityThresholds(t *testing.T) {
	cases := []struct {
		size float64
		want string
		why  string
	}{
		{size: 48, want: faceQualityLow, why: "刚好过几何门槛，但对齐到 112 仍偏糊"},
		{size: 55.9, want: faceQualityLow, why: "低质量门槛是开区间上界"},
		{size: 56, want: faceQualityStandard, why: "达到 56px 即为 standard"},
		{size: 400, want: faceQualityStandard, why: "大脸无需降权"},
	}
	for _, testCase := range cases {
		detection := canonicalFace(0, 0, testCase.size, 0.9)
		if !plausibleFace(detection) {
			t.Fatalf("用例本身的前提错了：边长 %.1f 的框没通过几何过滤", testCase.size)
		}
		if got := faceDetectionQuality(detection); got != testCase.want {
			t.Fatalf("边长 %.1f 的质量应为 %s（%s），得到 %s", testCase.size, testCase.want, testCase.why, got)
		}
	}
}

func TestFaceDetectionMetricsRequireFinitePoints(t *testing.T) {
	detection := canonicalFace(100, 100, 200, 0.9)
	detection.Landmarks[3].X = math.NaN()
	if _, ok := faceDetectionMetricsFor(detection.Landmarks, detection.Box); ok {
		t.Fatal("含 NaN 的关键点应在量比例之前被拒")
	}
}
