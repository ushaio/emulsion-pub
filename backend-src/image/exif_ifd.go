package image

import (
	"bytes"
	"encoding/binary"

	"github.com/rwcarlsen/goexif/exif"
)

// maxExifDirectories caps the repair walk. Real files carry IFD0 plus an
// optional thumbnail IFD; a longer chain is a loop or garbage.
const maxExifDirectories = 16

// DecodeExif 解析 EXIF，必要时修复一次损坏的 IFD 目录链后重试。
//
// goexif 会沿 next-IFD 指针一路遍历，只要有一个指针落在 TIFF 数据之外就
// 放弃整份文件（tiff: seek offset after EOF）。手机厂商和二次导出工具确实
// 会写出这种指针（通常是指向缩略图的残留目录），代价却很大：一张 ExifIFD
// 完好的照片会被判成「没有 EXIF」，连曝光参数一起丢掉。
//
// 坏掉的指针只是通往我们并不需要的目录的链接，因此在最后一个完整落在数据
// 内的目录处截断链条再解析一次即可。
func DecodeExif(data []byte) (*exif.Exif, error) {
	x, err := exif.Decode(bytes.NewReader(data))
	if err == nil {
		return x, nil
	}
	repaired, ok := truncateBrokenIFDChain(data)
	if !ok {
		return nil, err
	}
	fixed, retryErr := exif.Decode(bytes.NewReader(repaired))
	if retryErr != nil {
		// 仍返回首次的错误：它描述的是文件本身，而不是修复动作。
		return nil, err
	}
	return fixed, nil
}

// truncateBrokenIFDChain 返回一份把越界 next-IFD 指针清零的副本。
// 只处理目录之间的链接；单条目录内部越界的字段值偏移不在修复范围内。
func truncateBrokenIFDChain(data []byte) ([]byte, bool) {
	start, length, ok := exifTIFFRange(data)
	if !ok || length < 8 {
		return nil, false
	}
	var order binary.ByteOrder
	switch string(data[start : start+2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return nil, false
	}
	if order.Uint16(data[start+2:start+4]) != 0x002A {
		return nil, false
	}
	repaired := bytes.Clone(data)
	tiff := repaired[start : start+length]
	seen := make(map[int]struct{}, maxExifDirectories)
	offset := int(order.Uint32(tiff[4:8]))
	for len(seen) < maxExifDirectories {
		if _, duplicate := seen[offset]; duplicate {
			return nil, false
		}
		if offset < 8 || offset+2 > length {
			// IFD0 自己就越界，没有可截断的链条。
			return nil, false
		}
		seen[offset] = struct{}{}
		count := int(order.Uint16(tiff[offset:]))
		nextField := offset + 2 + count*12
		if nextField+4 > length {
			// 目录本身被截断，连 next 指针都读不到。
			return nil, false
		}
		next := int(order.Uint32(tiff[nextField:]))
		if next == 0 {
			return nil, false
		}
		if _, duplicate := seen[next]; duplicate {
			order.PutUint32(tiff[nextField:], 0)
			return repaired, true
		}
		if !ifdFits(tiff, order, next) {
			order.PutUint32(tiff[nextField:], 0)
			return repaired, true
		}
		offset = next
	}
	return nil, false
}

// ifdFits 判断 offset 处是否有一条完整可读的目录（含 next 指针）。
func ifdFits(tiff []byte, order binary.ByteOrder, offset int) bool {
	if offset < 8 || offset+2 > len(tiff) {
		return false
	}
	count := int(order.Uint16(tiff[offset:]))
	return offset+2+count*12+4 <= len(tiff)
}

// exifTIFFRange 定位 data 中 TIFF 结构的起点与长度：JPEG 的 APP1 Exif 段、
// 以 "Exif\0\0" 开头的裸 EXIF，或本身就是 TIFF 的数据（含 CR2/DNG 等）。
func exifTIFFRange(data []byte) (start, length int, ok bool) {
	switch {
	case len(data) >= 6 && string(data[:6]) == "Exif\x00\x00":
		return 6, len(data) - 6, true
	case len(data) >= 4 && (string(data[:4]) == "II*\x00" || string(data[:4]) == "MM\x00*"):
		return 0, len(data), true
	case len(data) >= 2 && data[0] == 0xFF && data[1] == 0xD8:
		return jpegExifPayload(data)
	}
	return 0, 0, false
}

// jpegExifPayload 沿 JPEG 段链找到第一个 APP1 Exif 段，返回其 TIFF 载荷
// 的起点与长度。只扫描第一个 SOS 之前，与 jpegAPP1 的边界一致。
func jpegExifPayload(data []byte) (start, length int, ok bool) {
	for i := 2; i+2 <= len(data); {
		if data[i] != 0xFF {
			return 0, 0, false
		}
		marker := data[i+1]
		if marker == 0xFF {
			i++
			continue
		}
		if marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7) {
			i += 2
			continue
		}
		if marker == 0xDA || marker == 0xD9 {
			// 压缩数据之后不会再有 APP1。
			return 0, 0, false
		}
		if i+4 > len(data) {
			return 0, 0, false
		}
		segmentLength := int(binary.BigEndian.Uint16(data[i+2 : i+4]))
		if segmentLength < 2 || i+2+segmentLength > len(data) {
			return 0, 0, false
		}
		if marker == 0xE1 && segmentLength >= 8 && string(data[i+4:i+10]) == "Exif\x00\x00" {
			return i + 10, segmentLength - 8, true
		}
		i += 2 + segmentLength
	}
	return 0, 0, false
}
