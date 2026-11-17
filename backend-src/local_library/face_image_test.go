package local_library

import (
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"mo-gallery-desktop/storage_plugins"
)

// writeTestImage 把一张图写进临时目录，扩展名决定编码格式（解码侧按扩展名与
// 文件头分派，两者必须一致）。
func writeTestImage(t *testing.T, name string, source image.Image) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	file, err := os.Create(path)
	if err != nil {
		t.Fatalf("创建测试图片失败: %v", err)
	}
	defer file.Close()
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png":
		err = png.Encode(file, source)
	case ".jpg", ".jpeg":
		err = jpeg.Encode(file, source, &jpeg.Options{Quality: 96})
	default:
		t.Fatalf("测试图片只支持 png/jpeg，收到 %s", name)
	}
	if err != nil {
		t.Fatalf("编码测试图片失败: %v", err)
	}
	return path
}

// fillQuadrants 造一张四个象限颜色互不相同的图，用来验证方向与像素顺序。
func fillQuadrants(width, height int) *image.RGBA {
	canvas := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			var pixel color.RGBA
			switch {
			case x < width/2 && y < height/2:
				pixel = color.RGBA{R: 255, A: 255}
			case x >= width/2 && y < height/2:
				pixel = color.RGBA{G: 255, A: 255}
			case x < width/2:
				pixel = color.RGBA{B: 255, A: 255}
			default:
				pixel = color.RGBA{R: 255, G: 255, B: 255, A: 255}
			}
			canvas.Set(x, y, pixel)
		}
	}
	return canvas
}

// rgbAt 取出分析缓冲里某个像素的三通道值。
func rgbAt(t *testing.T, buffer faceAnalysisImage, x, y int) [3]byte {
	t.Helper()
	if x < 0 || y < 0 || x >= buffer.Width || y >= buffer.Height {
		t.Fatalf("像素 (%d,%d) 超出缓冲 %dx%d", x, y, buffer.Width, buffer.Height)
	}
	offset := (y*buffer.Width + x) * 3
	return [3]byte{buffer.RGB[offset], buffer.RGB[offset+1], buffer.RGB[offset+2]}
}

func TestFaceImageScalesDownToEdgeLimit(t *testing.T) {
	path := writeTestImage(t, "wide.png", fillQuadrants(2000, 1200))
	buffer, err := faceImageForAnalysis(context.Background(), path, 1)
	if err != nil {
		t.Fatalf("分析缓冲应能生成: %v", err)
	}
	// derivativeTargetSize：长边封顶 1024，短边按比例取整。
	if buffer.Width != 1024 || buffer.Height != 614 {
		t.Fatalf("期望 1024x614，得到 %dx%d", buffer.Width, buffer.Height)
	}
	if len(buffer.RGB) != buffer.Width*buffer.Height*3 {
		t.Fatalf("RGB 长度 %d 与 %dx%d 不符", len(buffer.RGB), buffer.Width, buffer.Height)
	}
	// 缩放后四个象限仍是原来的颜色（不串色、不换通道）。
	if got := rgbAt(t, buffer, buffer.Width/4, buffer.Height/4); got != [3]byte{255, 0, 0} {
		t.Fatalf("左上象限应为纯红，得到 %v", got)
	}
	if got := rgbAt(t, buffer, buffer.Width*3/4, buffer.Height/4); got != [3]byte{0, 255, 0} {
		t.Fatalf("右上象限应为纯绿，得到 %v", got)
	}
	if got := rgbAt(t, buffer, buffer.Width/4, buffer.Height*3/4); got != [3]byte{0, 0, 255} {
		t.Fatalf("左下象限应为纯蓝，得到 %v", got)
	}
	if got := rgbAt(t, buffer, buffer.Width*3/4, buffer.Height*3/4); got != [3]byte{255, 255, 255} {
		t.Fatalf("右下象限应为纯白，得到 %v", got)
	}
}

func TestFaceImageNeverUpscales(t *testing.T) {
	cases := []struct{ width, height int }{
		{512, 300},
		{faceAnalysisMaxEdge, 500},
		{faceAnalysisMaxEdge, faceAnalysisMaxEdge},
	}
	for _, testCase := range cases {
		path := writeTestImage(t, "small.png", fillQuadrants(testCase.width, testCase.height))
		buffer, err := faceImageForAnalysis(context.Background(), path, 1)
		if err != nil {
			t.Fatalf("分析缓冲应能生成: %v", err)
		}
		if buffer.Width != testCase.width || buffer.Height != testCase.height {
			t.Fatalf("%dx%d 不应被缩放，得到 %dx%d", testCase.width, testCase.height, buffer.Width, buffer.Height)
		}
	}
}

func TestFaceImageAppliesOrientation(t *testing.T) {
	// 原图 200x100、四象限不同色；EXIF 方向 6 = 顺时针 90°，输出变成 100x200，
	// 原来的左上角（红）应落到右上角。
	path := writeTestImage(t, "rotated.png", fillQuadrants(200, 100))
	buffer, err := faceImageForAnalysis(context.Background(), path, 6)
	if err != nil {
		t.Fatalf("分析缓冲应能生成: %v", err)
	}
	if buffer.Width != 100 || buffer.Height != 200 {
		t.Fatalf("方向 6 应交换宽高，得到 %dx%d", buffer.Width, buffer.Height)
	}
	corners := []struct {
		name string
		x, y int
		want [3]byte
	}{
		{"左上（原左下，蓝）", 25, 50, [3]byte{0, 0, 255}},
		{"右上（原左上，红）", 75, 50, [3]byte{255, 0, 0}},
		{"左下（原右下，白）", 25, 150, [3]byte{255, 255, 255}},
		{"右下（原右上，绿）", 75, 150, [3]byte{0, 255, 0}},
	}
	for _, corner := range corners {
		if got := rgbAt(t, buffer, corner.x, corner.y); got != corner.want {
			t.Fatalf("%s 应为 %v，得到 %v", corner.name, corner.want, got)
		}
	}
}

func TestFaceImageKeepsOneRowMajorRGBBytePerChannel(t *testing.T) {
	// 2x2：左上红、右上绿、左下蓝、右下白。行优先，每像素三个字节。
	source := image.NewRGBA(image.Rect(0, 0, 2, 2))
	source.Set(0, 0, color.RGBA{R: 255, A: 255})
	source.Set(1, 0, color.RGBA{G: 255, A: 255})
	source.Set(0, 1, color.RGBA{B: 255, A: 255})
	source.Set(1, 1, color.RGBA{R: 255, G: 255, B: 255, A: 255})
	buffer, err := faceImageForAnalysis(context.Background(), writeTestImage(t, "tiny.png", source), 1)
	if err != nil {
		t.Fatalf("分析缓冲应能生成: %v", err)
	}
	want := []byte{255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255}
	if len(buffer.RGB) != len(want) {
		t.Fatalf("期望 %d 字节，得到 %d", len(want), len(buffer.RGB))
	}
	for index, value := range want {
		if buffer.RGB[index] != value {
			t.Fatalf("第 %d 个字节应为 %d，得到 %d（缓冲 %v）", index, value, buffer.RGB[index], buffer.RGB)
		}
	}
}

func TestFaceImageHandlesSingleChannelSources(t *testing.T) {
	// 灰度图没有 RGB 通道，转换后三通道必须相等（不能只填一个通道）。
	source := image.NewGray(image.Rect(0, 0, 2, 1))
	source.SetGray(0, 0, color.Gray{Y: 40})
	source.SetGray(1, 0, color.Gray{Y: 200})
	buffer, err := faceImageForAnalysis(context.Background(), writeTestImage(t, "gray.png", source), 1)
	if err != nil {
		t.Fatalf("分析缓冲应能生成: %v", err)
	}
	if got := rgbAt(t, buffer, 0, 0); got != [3]byte{40, 40, 40} {
		t.Fatalf("灰度 40 应铺成 (40,40,40)，得到 %v", got)
	}
	if got := rgbAt(t, buffer, 1, 0); got != [3]byte{200, 200, 200} {
		t.Fatalf("灰度 200 应铺成 (200,200,200)，得到 %v", got)
	}
}

func TestFaceImageRejectsUndecodableFile(t *testing.T) {
	directory := t.TempDir()
	path := filepath.Join(directory, "broken.jpg")
	if err := os.WriteFile(path, []byte("这不是一张图片"), 0o644); err != nil {
		t.Fatalf("写入坏文件失败: %v", err)
	}
	if _, err := faceImageForAnalysis(context.Background(), path, 1); err == nil {
		t.Fatal("解码失败必须报错，否则会把垃圾像素送进人脸插件")
	}
	if _, err := faceImageForAnalysis(context.Background(), filepath.Join(directory, "missing.png"), 1); err == nil {
		t.Fatal("文件不存在必须报错")
	}
}

// 长边上限是宿主与人脸插件之间的契约：宿主缩到「插件愿意接收」的尺度，插件则不必
// 再为超限缓冲准备一条失败路径。原先这条约束钉在旧 sidecar 的源码里，算法搬进插件后
// 权威变成了宿主自己的 `storage_plugins.FacesMaxEdge`（传输层就是它），于是钉在这里。
func TestFaceAnalysisEdgeLimitMatchesHostContract(t *testing.T) {
	if faceAnalysisMaxEdge != storage_plugins.FacesMaxEdge {
		t.Fatalf("faceAnalysisMaxEdge = %d, 应为 storage_plugins.FacesMaxEdge = %d", faceAnalysisMaxEdge, storage_plugins.FacesMaxEdge)
	}
	if want := storage_plugins.FacesMaxEdge * storage_plugins.FacesMaxEdge * 3; faceAnalysisMaxBytes != want {
		t.Fatalf("faceAnalysisMaxBytes = %d, 应为 %d（三通道）", faceAnalysisMaxBytes, want)
	}
}
