//go:build windows

package local_library

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"testing"
)

// 2×2 图，四角颜色各不相同，用来同时验证「倒序存行」与「BGRA 通道顺序」。
func newClipboardTestImage() *image.RGBA {
	source := image.NewRGBA(image.Rect(0, 0, 2, 2))
	// 第一行（y=0）
	source.Set(0, 0, color.RGBA{R: 255, G: 0, B: 0, A: 255}) // 红
	source.Set(1, 0, color.RGBA{R: 0, G: 255, B: 0, A: 255}) // 绿
	// 第二行（y=1）
	source.Set(0, 1, color.RGBA{R: 0, G: 0, B: 255, A: 255})   // 蓝
	source.Set(1, 1, color.RGBA{R: 255, G: 255, B: 0, A: 255}) // 黄
	return source
}

func TestImageToDIBHeader(t *testing.T) {
	source := newClipboardTestImage()
	dib := imageToDIB(source)
	if len(dib) != dibHeaderSize+2*2*4 {
		t.Fatalf("DIB 长度 = %d，期望 %d", len(dib), dibHeaderSize+2*2*4)
	}

	checks := []struct {
		name  string
		got   uint32
		value uint32
	}{
		{"biSize", binary.LittleEndian.Uint32(dib[0:4]), dibHeaderSize},
		{"biWidth", binary.LittleEndian.Uint32(dib[4:8]), 2},
		// 高度必须是正数：正数才表示自底向上存行，接收方默认按这个解读。
		{"biHeight", binary.LittleEndian.Uint32(dib[8:12]), 2},
		{"biSizeImage", binary.LittleEndian.Uint32(dib[20:24]), 2 * 2 * 4},
	}
	for _, check := range checks {
		if check.got != check.value {
			t.Errorf("%s = %d，期望 %d", check.name, check.got, check.value)
		}
	}
	if planes := binary.LittleEndian.Uint16(dib[12:14]); planes != 1 {
		t.Errorf("biPlanes = %d，期望 1", planes)
	}
	if bitCount := binary.LittleEndian.Uint16(dib[14:16]); bitCount != 32 {
		t.Errorf("biBitCount = %d，期望 32", bitCount)
	}
	if compression := binary.LittleEndian.Uint32(dib[16:20]); compression != biRGB {
		t.Errorf("biCompression = %d，期望 %d", compression, biRGB)
	}
}

func TestImageToDIBPixelOrder(t *testing.T) {
	dib := imageToDIB(newClipboardTestImage())
	pixels := dib[dibHeaderSize:]

	// DIB 行序是自底向上，所以内存里第一行对应源图的最后一行（y=1）：左蓝右黄。
	expectFirstRow := [][4]byte{
		{255, 0, 0, 255},   // B,G,R,A —— 蓝
		{0, 255, 255, 255}, // B,G,R,A —— 黄
	}
	// 内存里第二行对应源图第一行（y=0）：左红右绿。
	expectSecondRow := [][4]byte{
		{0, 0, 255, 255}, // B,G,R,A —— 红
		{0, 255, 0, 255}, // B,G,R,A —— 绿
	}

	for index, want := range expectFirstRow {
		got := pixels[index*4 : index*4+4]
		if !bytes.Equal(got, want[:]) {
			t.Errorf("第一行第 %d 像素 = %v，期望 %v", index, got, want)
		}
	}
	for index, want := range expectSecondRow {
		got := pixels[8+index*4 : 8+index*4+4]
		if !bytes.Equal(got, want[:]) {
			t.Errorf("第二行第 %d 像素 = %v，期望 %v", index, got, want)
		}
	}
}

func TestImageToDIBEmptyImage(t *testing.T) {
	if dib := imageToDIB(image.NewRGBA(image.Rect(0, 0, 0, 0))); len(dib) != 0 {
		t.Fatalf("零尺寸图应返回空 DIB，实际长度 %d", len(dib))
	}
}

func TestDecodeClipboardImagePNG(t *testing.T) {
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, newClipboardTestImage()); err != nil {
		t.Fatalf("编码测试 PNG 失败: %v", err)
	}
	decoded, err := decodeClipboardImage(buffer.Bytes())
	if err != nil {
		t.Fatalf("解码 PNG 失败: %v", err)
	}
	if bounds := decoded.Bounds(); bounds.Dx() != 2 || bounds.Dy() != 2 {
		t.Fatalf("解码尺寸 = %v，期望 2x2", bounds)
	}
}

func TestDecodeClipboardImageEmpty(t *testing.T) {
	if _, err := decodeClipboardImage(nil); err == nil {
		t.Fatal("空数据应当报错")
	}
	if _, err := decodeClipboardImage([]byte("not an image")); err == nil {
		t.Fatal("非图片数据应当报错")
	}
}
