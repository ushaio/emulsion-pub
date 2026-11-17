package local_library

import (
	"context"
	"math"
)

// 人脸分析：一张照片 → 解码/缩放（Go）→ 检测（人脸插件）→ 几何过滤（Go）→
// 对齐 + 特征向量（人脸插件）→ L2 归一化。见 design.md §4.1/§4.2。
//
// 为什么过滤放在两次插件调用之间而不是让插件一次算完（face.analyze）：
// 被几何过滤丢掉的脸占相当比例（招牌、插画、合影背景），而 SFace 的推理是整条
// 链路里最贵的一步。先过滤再嵌入，等于把这项开销按通过率打折。

// faceAnalysisFace 是一张通过几何过滤的人脸。坐标全部归一化到 0..1（相对送进
// 人脸插件的那个缓冲），因此与原图的实际像素尺寸无关；Embedding 已 L2 归一化。
type faceAnalysisFace struct {
	BoxX       float64
	BoxY       float64
	BoxWidth   float64
	BoxHeight  float64
	Landmarks  [faceLandmarkCount][2]float64
	Confidence float64
	Quality    string
	Embedding  []float32
}

// faceAnalysisResult 是一张照片的分析结果。Width/Height 是实际分析的缓冲尺寸
// （可能已被缩到 1024），归一化坐标就是相对它算的。
type faceAnalysisResult struct {
	Width  int
	Height int
	Faces  []faceAnalysisFace
}

// analyzeFaceImage 分析单张照片。任何一步失败都按整张资产失败返回（调用方按
// asset 记账、下次重试），因为半张脸的结果比没有结果更糟。
func (m *Manager) analyzeFaceImage(ctx context.Context, path string, orientation int) (faceAnalysisResult, error) {
	client, err := m.requireFaceInference()
	if err != nil {
		return faceAnalysisResult{}, err
	}
	image, err := faceImageForAnalysis(ctx, path, orientation)
	if err != nil {
		return faceAnalysisResult{}, err
	}
	detections, err := client.detectFaces(ctx, image, faceDetectionScoreFloor)
	if err != nil {
		return faceAnalysisResult{}, err
	}
	result := faceAnalysisResult{Width: image.Width, Height: image.Height, Faces: []faceAnalysisFace{}}
	for _, wire := range detections.Faces {
		detection, ok := faceDetectionFromInference(wire)
		if !ok || !plausibleFace(detection) {
			continue
		}
		embedding, err := client.embedFace(ctx, image, wire.Landmarks)
		if err != nil {
			return faceAnalysisResult{}, err
		}
		result.Faces = append(result.Faces, faceAnalysisFace{
			BoxX:       faceRatio(wire.X, image.Width),
			BoxY:       faceRatio(wire.Y, image.Height),
			BoxWidth:   faceRatio(wire.Width, image.Width),
			BoxHeight:  faceRatio(wire.Height, image.Height),
			Landmarks:  normalizeFaceLandmarks(detection.Landmarks, image.Width, image.Height),
			Confidence: wire.Score,
			Quality:    faceDetectionQuality(detection),
			Embedding:  l2NormalizedVector(embedding.Embedding),
		})
	}
	return result, nil
}

// faceDetectionFromInference 把插件的检测结果转成内部类型。
//
// 形状不对（点数不是 5）就丢弃这一个框而不是失败整张照片：一个畸形框不值得让
// 整张照片变成「索引失败」并在下一轮重试整个文件。
func faceDetectionFromInference(wire FaceInferenceDetection) (faceDetection, bool) {
	if len(wire.Landmarks) != faceLandmarkCount {
		return faceDetection{}, false
	}
	var points faceLandmarks
	for index, pair := range wire.Landmarks {
		points[index] = faceLandmark{X: pair[0], Y: pair[1]}
	}
	return faceDetection{
		Box: faceBox{
			X:      wire.X,
			Y:      wire.Y,
			Width:  wire.Width,
			Height: wire.Height,
		},
		Landmarks: points,
		Score:     wire.Score,
	}, true
}

// faceRatio 把像素坐标（或像素宽度）换算成 0..1 的比例并夹取：检测框可以略微
// 越过画面边缘（YuNet 的框由中心 + 宽高算出），窄到画面内之后，前端拿它裁切就
// 不需要再挡一遍越界。
func faceRatio(value float64, extent int) float64 {
	if extent <= 0 {
		return 0
	}
	return math.Min(1, math.Max(0, value/float64(extent)))
}

func normalizeFaceLandmarks(points faceLandmarks, width, height int) [faceLandmarkCount][2]float64 {
	var normalized [faceLandmarkCount][2]float64
	for index, point := range points {
		normalized[index] = [2]float64{
			faceRatio(point.X, width),
			faceRatio(point.Y, height),
		}
	}
	return normalized
}

// l2NormalizedVector 归一化特征向量。零向量原样返回：插件不该给出零向量，
// 但除数不能是 0。归一化后两张脸的余弦相似度直接是点积，聚类在 128 维上做一次
// 乘法即可（design.md §4.4 的相似矩阵依赖这个前提）。
func l2NormalizedVector(vector []float32) []float32 {
	var sum float64
	for _, value := range vector {
		sum += float64(value) * float64(value)
	}
	if sum <= 0 {
		return vector
	}
	norm := math.Sqrt(sum)
	normalized := make([]float32, len(vector))
	for index, value := range vector {
		normalized[index] = float32(float64(value) / norm)
	}
	return normalized
}
