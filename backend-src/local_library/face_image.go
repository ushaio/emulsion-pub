package local_library

import (
	"context"
	"fmt"
	"image"

	xdraw "golang.org/x/image/draw"
)

// faceAnalysisMaxEdge 是交给人脸插件的像素缓冲的长边上限，必须与宿主的
// `storage_plugins.FacesMaxEdge`（传输层契约）保持一致：超限的缓冲会被插件
// 直接判 DECODE_FAILED。
//
// 1024 是精度与代价的折中：人脸检测与 SFace 对齐都在 112×112 的小图上做，
// 原图 4000px 长边缩到 1024 后，一张 600×600 的人脸仍有约 150px，边框误差
// 远小于框本身；而像素量降到 1/16，base64 后的请求从十几 MB 降到 2 MB 左右。
const faceAnalysisMaxEdge = 1024

// faceAnalysisMaxBytes 是上面那个上限对应的最大缓冲字节数（三通道）。
const faceAnalysisMaxBytes = faceAnalysisMaxEdge * faceAnalysisMaxEdge * 3

// faceAnalysisImage 是交给人脸插件的像素缓冲：RGB8，行优先，长度恰为 w*h*3。
type faceAnalysisImage struct {
	Width  int
	Height int
	RGB    []byte
}

// faceImageForAnalysis 解码一张照片，按 EXIF 方向摆正，并缩到长边不超过
// faceAnalysisMaxEdge。
//
// 解码复用本地资源库既有的解码器（JPEG/PNG/WebP/GIF/BMP/TIFF + AVIF/HEIC 的
// 纯 Go WASM + RAW 内嵌预览），因此人脸插件完全不需要图像解码依赖——这是
// 「插件只依赖 onnxruntime-node」这条约束能够成立的前提。
func faceImageForAnalysis(ctx context.Context, path string, orientation int) (faceAnalysisImage, error) {
	source, err := decodeImageContext(ctx, path)
	if err != nil {
		return faceAnalysisImage{}, fmt.Errorf("解码 %s 失败: %w", path, err)
	}
	source = orientedImage(source, orientation)
	bounds := source.Bounds()
	width, height := derivativeTargetSize(bounds.Dx(), bounds.Dy(), derivativeSizePolicy{
		variant:     derivativePreview,
		maxLongEdge: faceAnalysisMaxEdge,
	})
	scaled := scaleForDerivative(source, width, height)
	imageWidth, imageHeight, rgb, err := faceRGBBytes(scaled)
	if err != nil {
		return faceAnalysisImage{}, err
	}
	if imageWidth > faceAnalysisMaxEdge || imageHeight > faceAnalysisMaxEdge || len(rgb) > faceAnalysisMaxBytes {
		return faceAnalysisImage{}, fmt.Errorf("人脸分析缓冲 %dx%d 超出上限 %d", imageWidth, imageHeight, faceAnalysisMaxEdge)
	}
	return faceAnalysisImage{Width: imageWidth, Height: imageHeight, RGB: rgb}, nil
}

// faceRGBBytes 把任意解码结果铺成 RGB8 字节。
//
// 先经一次 NRGBA 转换再剥掉 alpha：解码器返回的类型五花八门（YCbCr、NRGBA、
// RGBA、CMYK），逐类型写快路径容易漏；一次 conversion 换来一条正确的路径。
// 没有 alpha 的源图在转换时 alpha 全为 255，照片不会因此变暗。
func faceRGBBytes(source image.Image) (int, int, []byte, error) {
	bounds := source.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	if width <= 0 || height <= 0 {
		return 0, 0, nil, fmt.Errorf("图片尺寸无效：%dx%d", width, height)
	}
	var nrgba *image.NRGBA
	if direct, ok := source.(*image.NRGBA); ok && direct.Rect == image.Rect(0, 0, width, height) {
		nrgba = direct
	} else {
		nrgba = image.NewNRGBA(image.Rect(0, 0, width, height))
		xdraw.Draw(nrgba, nrgba.Bounds(), source, bounds.Min, xdraw.Src)
	}
	rgb := make([]byte, 0, width*height*3)
	for offset := 0; offset+3 < len(nrgba.Pix); offset += 4 {
		rgb = append(rgb, nrgba.Pix[offset], nrgba.Pix[offset+1], nrgba.Pix[offset+2])
	}
	if len(rgb) != width*height*3 {
		return 0, 0, nil, fmt.Errorf("像素缓冲长度 %d 与 %dx%d 不符", len(rgb), width, height)
	}
	return width, height, rgb, nil
}
