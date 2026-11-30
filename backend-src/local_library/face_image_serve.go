package local_library

import (
	"context"
	"fmt"
	"image"
	"image/draw"
	"image/jpeg"
	"math"
	"os"
	"path/filepath"

	xdraw "golang.org/x/image/draw"
)

// 人脸裁剪缩略图（Step8）：人物网格与图片详情都要显示小头像。
//
// 为什么不放进 derivative.go 的派生图管线：那套模型是「一个资产 → 一个变体」，
// 缓存文件名与数据库行都按 (asset, variant) 记账，而一张合影上有多张脸，彼此
// 会覆盖。这里用一个独立的轻量缓存：文件名带 face_id，缓存键仍然建立在资产的
// 内容版本上（照片被编辑过，裁剪立刻失效），并把 face_id 与流水线版本折进变体
// 串——重新分析后框变了，键也跟着变。
const (
	faceCropSize    = 160
	faceCropQuality = 88
	// faceCropMargin 在框外各边再留 25%，免得头顶和下巴被切掉。
	faceCropMargin = 0.25

	faceCropDirectory = "faces"
)

// faceCropVariant 把流水线版本与 face_id 折成一个变体名。它只参与缓存键，
// 不会走 derivativePath 的目录映射（那个 switch 只认已知变体）。
func faceCropVariant(faceID string) derivativeVariant {
	return derivativeVariant("face:" + faceIndexPipelineVersion + ":" + faceID)
}

func faceCropCacheKey(assetID AssetID, modifiedAtNS, byteSize int64, faceID string) string {
	return derivativeCacheKey(assetID, modifiedAtNS, byteSize, faceCropVariant(faceID))
}

// faceCropURL 是前端直接贴进 <img src> 的地址。v 是内容版本键：过期或伪造的
// 键会被路由按「过期」拒掉，而不是拿旧像素。
func faceCropURL(libraryID LibraryID, faceID string, assetID AssetID, modifiedAtNS, byteSize int64) string {
	return "/__local-library/face/" + faceID + "?library=" + string(libraryID) +
		"&v=" + faceCropCacheKey(assetID, modifiedAtNS, byteSize, faceID)
}

func faceCropPath(root, faceID, cacheKey string) string {
	return internalPath(root, faceCropDirectory, faceID+"-"+cacheKey+".jpg")
}

// serveFaceCrop 返回裁剪图文件路径与 MIME。缓存命中时不解码任何东西；未命中则取
// 该资产的缩略图（必要时先生成），按归一化框裁剪、缩放后落盘。
func (m *Manager) serveFaceCrop(ctx context.Context, session *librarySession, faceID string, requestedCacheKey string) (string, string, error) {
	source, found, err := session.store.faceCropSourceFor(ctx, faceID)
	if err != nil {
		return "", "", err
	}
	if !found {
		return "", "", newError(ErrFaceNotFound, "人脸不存在", map[string]any{"faceId": faceID})
	}
	expected := faceCropCacheKey(source.AssetID, source.ModifiedAtNS, source.ByteSize, source.FaceID)
	if requestedCacheKey == "" || requestedCacheKey != expected {
		return "", "", newError(ErrFaceNotFound, "人脸缩略图缓存键过期", map[string]any{"faceId": faceID})
	}
	destination := faceCropPath(session.root, source.FaceID, expected)
	if info, statErr := os.Stat(destination); statErr == nil && info.Mode().IsRegular() && info.Size() > 0 {
		return destination, "image/jpeg", nil
	}
	thumbnail, err := m.requestDerivative(ctx, session, source.AssetID, derivativeThumbnail, derivativePrioritySelected, true, false)
	if err != nil {
		return "", "", err
	}
	if thumbnail.status != "ready" || thumbnail.path == "" {
		return "", "", newError(ErrFaceNotFound, "人脸所在照片的缩略图不可用", map[string]any{"assetId": source.AssetID})
	}
	file, err := os.Open(thumbnail.path)
	if err != nil {
		return "", "", err
	}
	defer file.Close()
	decoded, _, err := image.Decode(file)
	if err != nil {
		return "", "", fmt.Errorf("decode face source: %w", err)
	}
	if err := writeFaceCrop(destination, cropFaceThumbnail(decoded, source)); err != nil {
		return "", "", err
	}
	return destination, "image/jpeg", nil
}

// cropFaceThumbnail 把归一化框映射回像素，向外留一圈边距后裁成正方形。
//
// 用长边定正方形边长：短边不足时补背景，脸不会被压扁。框可能贴着画面边缘，
// 所以裁切矩形要夹进图像范围再取子图。
func cropFaceThumbnail(source image.Image, face faceCropSource) image.Image {
	bounds := source.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	if width <= 0 || height <= 0 {
		return source
	}
	boxWidth := face.BBoxW * float64(width)
	boxHeight := face.BBoxH * float64(height)
	centerX := (face.BBoxX + face.BBoxW/2) * float64(width)
	centerY := (face.BBoxY + face.BBoxH/2) * float64(height)
	side := int(math.Round(math.Max(boxWidth, boxHeight) * (1 + 2*faceCropMargin)))
	if side < 1 {
		side = 1
	}
	left := int(math.Round(centerX - float64(side)/2))
	top := int(math.Round(centerY - float64(side)/2))
	region := image.Rect(left, top, left+side, top+side).Intersect(bounds)
	if region.Empty() {
		return scaleFaceCrop(source, faceCropSize)
	}
	// 先放进 side×side 的画布再缩放：贴着边缘的框被夹过之后可能不再是正方形，
	// 而人脸网格要的是一律 160×160 的方块，不能被原图比例带偏（缺的一角补背景）。
	square := image.NewRGBA(image.Rect(0, 0, side, side))
	offset := image.Pt(region.Min.X-left, region.Min.Y-top)
	draw.Draw(square, image.Rectangle{Min: offset, Max: offset.Add(region.Size())}, source, region.Min, draw.Src)
	return scaleFaceCrop(square, faceCropSize)
}

// scaleFaceCrop 无条件重采样到 size×size。不能用 scaleForDerivative：那个函数
// 对「已经比目标小」的图直接原样返回，是小脸裁剪永远凑不满 160 的原因。
func scaleFaceCrop(source image.Image, size int) image.Image {
	target := image.NewRGBA(image.Rect(0, 0, size, size))
	xdraw.CatmullRom.Scale(target, target.Bounds(), source, source.Bounds(), xdraw.Over, nil)
	return target
}

// writeFaceCrop 与派生图一样先写临时文件再原子改名：并发请求同一张脸时，
// 谁先到谁写，晚到的读到的要么是完整文件、要么什么都没有（再生成一次）。
func writeFaceCrop(destination string, source image.Image) error {
	if err := os.MkdirAll(filepath.Dir(destination), 0o700); err != nil {
		return err
	}
	temp := destination + ".tmp-" + newID()
	file, err := os.Create(temp)
	if err != nil {
		return err
	}
	encodeErr := jpeg.Encode(file, source, &jpeg.Options{Quality: faceCropQuality})
	closeErr := file.Close()
	if encodeErr != nil {
		_ = os.Remove(temp)
		return encodeErr
	}
	if closeErr != nil {
		_ = os.Remove(temp)
		return closeErr
	}
	if err := os.Rename(temp, destination); err != nil {
		_ = os.Remove(temp)
		return err
	}
	return nil
}
