package local_library

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// faceAnalysisTestManager 造一个把 face 插件换成进程内替身的管理器，并返回替身记录
// 请求的文件路径（用 readFaceRequests 读，调用序列只能这样从外部断言）。
func faceAnalysisTestManager(t *testing.T, mode string) (*Manager, string) {
	t.Helper()
	manager := NewManager(t.TempDir(), nil)
	manager.faceInference = faceInferenceTestOptions(t, mode, nil)
	manager.faceModelsDir = t.TempDir()
	logPath := filepath.Join(t.TempDir(), "requests.ndjson")
	t.Setenv(faceInferenceFakeLog, logPath)
	t.Cleanup(manager.closeFaceInference)
	return manager, logPath
}

type recordedFaceRequest struct {
	Method string `json:"method"`
	Params struct {
		Image struct {
			Width  int    `json:"width"`
			Height int    `json:"height"`
			Data   string `json:"data"`
		} `json:"image"`
		ScoreThreshold float64      `json:"scoreThreshold"`
		Landmarks      [][2]float64 `json:"landmarks"`
	} `json:"params"`
}

// readFaceRequests 读替身进程记下的请求；文件不存在（一次都没调用）返回空切片。
func readFaceRequests(t *testing.T, path string) []recordedFaceRequest {
	t.Helper()
	payload, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var requests []recordedFaceRequest
	for _, line := range strings.Split(strings.TrimSpace(string(payload)), "\n") {
		if line == "" {
			continue
		}
		var request recordedFaceRequest
		if err := json.Unmarshal([]byte(line), &request); err != nil {
			t.Fatalf("替身进程记下的请求不是合法 JSON: %v（%s）", err, line)
		}
		requests = append(requests, request)
	}
	return requests
}

// faceDetectionsJSON 拼一份 face.detect 的应答。框的坐标是送进人脸插件的像素坐标。
func faceDetectionsJSON(width, height int, faces ...string) string {
	return `{"width":` + strconv.Itoa(width) + `,"height":` + strconv.Itoa(height) +
		`,"paddedWidth":` + strconv.Itoa(width) + `,"paddedHeight":` + strconv.Itoa(height) +
		`,"faces":[` + strings.Join(faces, ",") + `]}`
}

// plausibleFaceJSON 是一张框在 (x,y)、边长 200 的标准人脸，五点在框内的比例与
// face_filter_test.go 的 canonicalFace 一致。
func plausibleFaceJSON(x, y float64, score string) string {
	point := func(dx, dy float64) string {
		return "[" + formatJSONFloat(x+dx) + "," + formatJSONFloat(y+dy) + "]"
	}
	return `{"score":` + score +
		`,"x":` + formatJSONFloat(x) + `,"y":` + formatJSONFloat(y) +
		`,"width":200,"height":200,"landmarks":[` +
		point(60, 70) + `,` + point(140, 70) + `,` + point(100, 120) + `,` +
		point(70, 155) + `,` + point(130, 155) + `]}`
}

func formatJSONFloat(value float64) string {
	return strconv.FormatFloat(value, 'f', -1, 64)
}

func TestAnalyzeFaceImageFiltersBeforeEmbedding(t *testing.T) {
	manager, logPath := faceAnalysisTestManager(t, "faces")
	// 第一张脸的分数 0.31 过不了置信度门槛：它绝不该被送去算特征向量。
	t.Setenv(faceInferenceFakeDetected, faceDetectionsJSON(400, 300,
		plausibleFaceJSON(20, 20, "0.31"),
		plausibleFaceJSON(100, 80, "0.9"),
	))
	path := writeTestImage(t, "portrait.png", fillQuadrants(400, 300))

	result, err := manager.analyzeFaceImage(context.Background(), path, 1)
	if err != nil {
		t.Fatalf("分析应成功: %v", err)
	}
	if result.Width != 400 || result.Height != 300 {
		t.Fatalf("分析缓冲应为 400x300，得到 %dx%d", result.Width, result.Height)
	}
	if len(result.Faces) != 1 {
		t.Fatalf("只有一张脸该通过过滤，得到 %d 张", len(result.Faces))
	}
	face := result.Faces[0]
	if math.Abs(face.Confidence-0.9) > 1e-9 {
		t.Fatalf("置信度应为 0.9，得到 %v", face.Confidence)
	}
	if face.Quality != faceQualityStandard {
		t.Fatalf("200px 的框应为 standard，得到 %s", face.Quality)
	}
	for _, coordinate := range []struct {
		name  string
		value float64
		want  float64
	}{
		{"BoxX", face.BoxX, 0.25},
		{"BoxY", face.BoxY, 80.0 / 300.0},
		{"BoxWidth", face.BoxWidth, 0.5},
		{"BoxHeight", face.BoxHeight, 200.0 / 300.0},
		{"Landmarks[0].X", face.Landmarks[0][0], 0.4},
		{"Landmarks[0].Y", face.Landmarks[0][1], 0.5},
		{"Landmarks[3].X", face.Landmarks[3][0], 170.0 / 400.0},
		{"Landmarks[3].Y", face.Landmarks[3][1], 235.0 / 300.0},
	} {
		if math.Abs(coordinate.value-coordinate.want) > 1e-9 {
			t.Fatalf("%s 归一化后应为 %v，得到 %v", coordinate.name, coordinate.want, coordinate.value)
		}
	}
	// 替身回的是 [3,4]：L2 归一化后必须是 [0.6,0.8]（库里的向量一律单位长度）。
	want := []float32{0.6, 0.8}
	if len(face.Embedding) != len(want) {
		t.Fatalf("特征向量长度应为 %d，得到 %d", len(want), len(face.Embedding))
	}
	for index, value := range want {
		if math.Abs(float64(face.Embedding[index]-value)) > 1e-6 {
			t.Fatalf("特征向量第 %d 维应为 %v，得到 %v", index, value, face.Embedding[index])
		}
	}

	// 调用序列：一次 detect、一次 embed。被过滤掉的那张脸不能出现在 embed 里。
	requests := readFaceRequests(t, logPath)
	if len(requests) != 2 {
		t.Fatalf("期望 detect+embed 两次调用，得到 %d 次: %+v", len(requests), requests)
	}
	if requests[0].Method != "face.detect" || requests[1].Method != "face.embed" {
		t.Fatalf("调用顺序应为 detect → embed，得到 %s → %s", requests[0].Method, requests[1].Method)
	}
	if math.Abs(requests[0].Params.ScoreThreshold-faceDetectionScoreFloor) > 1e-9 {
		t.Fatalf("检测的分数下限应为 %v，得到 %v", faceDetectionScoreFloor, requests[0].Params.ScoreThreshold)
	}
	if requests[0].Params.Image.Width != 400 || requests[0].Params.Image.Height != 300 {
		t.Fatalf("送检缓冲尺寸应为 400x300，得到 %dx%d", requests[0].Params.Image.Width, requests[0].Params.Image.Height)
	}
	raw, err := base64.StdEncoding.DecodeString(requests[0].Params.Image.Data)
	if err != nil {
		t.Fatalf("送检缓冲不是合法 base64: %v", err)
	}
	if len(raw) != 400*300*3 {
		t.Fatalf("送检缓冲应为 %d 字节，得到 %d", 400*300*3, len(raw))
	}
	// embed 里的关键点必须是像素坐标（不是已经归一化的值）：插件只认缓冲区
	// 坐标，错位的后果是裁出一张错脸。
	if len(requests[1].Params.Landmarks) != faceLandmarkCount {
		t.Fatalf("embed 应带 %d 个关键点，得到 %d", faceLandmarkCount, len(requests[1].Params.Landmarks))
	}
	if requests[1].Params.Landmarks[0] != [2]float64{160, 150} {
		t.Fatalf("embed 的第一个关键点应为像素坐标 (160,150)，得到 %v", requests[1].Params.Landmarks[0])
	}
}

func TestAnalyzeFaceImageReturnsNoFacesWithoutEmbedding(t *testing.T) {
	manager, logPath := faceAnalysisTestManager(t, "faces")
	t.Setenv(faceInferenceFakeDetected, faceDetectionsJSON(400, 300))
	path := writeTestImage(t, "landscape.png", fillQuadrants(400, 300))

	result, err := manager.analyzeFaceImage(context.Background(), path, 1)
	if err != nil {
		t.Fatalf("没有脸不是错误: %v", err)
	}
	if result.Faces == nil {
		t.Fatal("没有脸时应返回空切片而不是 nil（调用方按 0 张脸记账）")
	}
	if len(result.Faces) != 0 {
		t.Fatalf("风景照不该有脸，得到 %d 张", len(result.Faces))
	}
	requests := readFaceRequests(t, logPath)
	if len(requests) != 1 || requests[0].Method != "face.detect" {
		t.Fatalf("没有脸时只该调用一次 detect，得到 %+v", requests)
	}
}

func TestAnalyzeFaceImageDropsMalformedDetections(t *testing.T) {
	manager, logPath := faceAnalysisTestManager(t, "faces")
	malformed := `{"score":0.9,"x":100,"y":80,"width":200,"height":200,"landmarks":[[160,150],[240,150],[200,200],[170,235]]}`
	t.Setenv(faceInferenceFakeDetected, faceDetectionsJSON(400, 300, malformed, plausibleFaceJSON(100, 80, "0.9")))
	path := writeTestImage(t, "mixed.png", fillQuadrants(400, 300))

	result, err := manager.analyzeFaceImage(context.Background(), path, 1)
	if err != nil {
		t.Fatalf("一个畸形框不该让整张照片失败: %v", err)
	}
	if len(result.Faces) != 1 {
		t.Fatalf("关键点数量不对的框应被丢弃，得到 %d 张脸", len(result.Faces))
	}
	requests := readFaceRequests(t, logPath)
	if len(requests) != 2 {
		t.Fatalf("畸形框不该触发 embed，期望 2 次调用，得到 %d 次", len(requests))
	}
}

func TestAnalyzeFaceImagePropagatesPluginErrors(t *testing.T) {
	manager, _ := faceAnalysisTestManager(t, "error")
	path := writeTestImage(t, "portrait.png", fillQuadrants(400, 300))
	if _, err := manager.analyzeFaceImage(context.Background(), path, 1); FaceInferenceErrorCode(err) != FaceInferenceCodeModelMissing {
		t.Fatalf("模型缺失应原样透传 MODEL_MISSING，得到 %v", err)
	}
}

func TestAnalyzeFaceImageRequiresRuntime(t *testing.T) {
	manager := NewManager(t.TempDir(), nil)
	path := writeTestImage(t, "portrait.png", fillQuadrants(400, 300))
	if _, err := manager.analyzeFaceImage(context.Background(), path, 1); FaceInferenceErrorCode(err) != FaceInferenceCodeUnavailable {
		t.Fatalf("未配置人脸插件时应报 INFERENCE_UNAVAILABLE，得到 %v", err)
	}
}

func TestAnalyzeFaceImageFailsBeforeCallingPluginOnBadImage(t *testing.T) {
	manager, logPath := faceAnalysisTestManager(t, "faces")
	path := filepath.Join(t.TempDir(), "broken.jpg")
	if err := os.WriteFile(path, []byte("不是图片"), 0o644); err != nil {
		t.Fatalf("写入坏文件失败: %v", err)
	}
	if _, err := manager.analyzeFaceImage(context.Background(), path, 1); err == nil {
		t.Fatal("解码失败必须报错")
	}
	if requests := readFaceRequests(t, logPath); len(requests) != 0 {
		t.Fatalf("解码都失败了就不该打扰插件，得到 %+v", requests)
	}
}
