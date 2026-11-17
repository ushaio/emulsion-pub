package media

import (
	"testing"

	image "mo-gallery-desktop/image"
)

// TestThumbnailOrientation 守住「上传缩略图只施加一次 EXIF 方向」这条不变量。
//
// 压缩（image.CompressToJPEG）与隐私清理（image.StripMetadata）都已把方向烘进
// 像素，此时再按 exifData 转一次，竖拍照片的缩略图就会变成横构图（用户可见的
// 「缩略图方向不对、原图却是对的」）。
func TestThumbnailOrientation(t *testing.T) {
	const source = `E:\图片\P1108103.JPG`
	const compressed = `C:\Temp\upload\P1108103-compressed.jpg`
	exif := func(orientation int) *image.ExifData {
		return &image.ExifData{Orientation: orientation}
	}

	cases := []struct {
		name       string
		sourcePath string
		uploadPath string
		data       *image.ExifData
		want       int
	}{
		{"原图直传仍要按 EXIF 施转", source, source, exif(8), 8},
		{"压缩产物方向已烘进像素，不能再转", source, compressed, exif(8), 1},
		{"隐私清理产物方向已烘进像素，不能再转", source, compressed, exif(6), 1},
		{"原图直传但无 EXIF 方向", source, source, nil, 1},
		{"原图直传且方向为 0", source, source, exif(0), 1},
		{"非旋转方向原图直传", source, source, exif(1), 1},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got := thumbnailOrientation(testCase.sourcePath, testCase.uploadPath, testCase.data)
			if got != testCase.want {
				t.Fatalf("thumbnailOrientation(%q, %q, orientation=%v) = %d, want %d",
					testCase.sourcePath, testCase.uploadPath, testCase.data, got, testCase.want)
			}
		})
	}
}
