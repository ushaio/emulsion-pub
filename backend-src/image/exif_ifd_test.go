package image

import (
	"bytes"
	"encoding/binary"
	"testing"

	"github.com/rwcarlsen/goexif/exif"
)

// brokenChainTIFF 是一份 IFD0/ExifIFD 完好、但 next-IFD 指针指向数据之外
// 的 TIFF —— 手机厂商重写缩略图目录后留下的形态。goexif 会因此放弃整份文件。
func brokenChainTIFF() []byte {
	tiff := make([]byte, 76)
	copy(tiff, "II")
	binary.LittleEndian.PutUint16(tiff[2:], 42)
	binary.LittleEndian.PutUint32(tiff[4:], 8)
	// IFD0：Orientation=6、ExifIFDPointer=38、next=1366（越界）。
	binary.LittleEndian.PutUint16(tiff[8:], 2)
	binary.LittleEndian.PutUint16(tiff[10:], 0x0112)
	binary.LittleEndian.PutUint16(tiff[12:], 3)
	binary.LittleEndian.PutUint32(tiff[14:], 1)
	binary.LittleEndian.PutUint16(tiff[18:], 6)
	binary.LittleEndian.PutUint16(tiff[22:], 0x8769)
	binary.LittleEndian.PutUint16(tiff[24:], 4)
	binary.LittleEndian.PutUint32(tiff[26:], 1)
	binary.LittleEndian.PutUint32(tiff[30:], 38)
	binary.LittleEndian.PutUint32(tiff[34:], 1366)
	// ExifIFD：ISO=80、FNumber=1800/1000（数据放在 68）。
	binary.LittleEndian.PutUint16(tiff[38:], 2)
	binary.LittleEndian.PutUint16(tiff[40:], 0x8827)
	binary.LittleEndian.PutUint16(tiff[42:], 3)
	binary.LittleEndian.PutUint32(tiff[44:], 1)
	binary.LittleEndian.PutUint16(tiff[48:], 80)
	binary.LittleEndian.PutUint16(tiff[52:], 0x829d)
	binary.LittleEndian.PutUint16(tiff[54:], 5)
	binary.LittleEndian.PutUint32(tiff[56:], 1)
	binary.LittleEndian.PutUint32(tiff[60:], 68)
	binary.LittleEndian.PutUint32(tiff[64:], 0)
	binary.LittleEndian.PutUint32(tiff[68:], 1800)
	binary.LittleEndian.PutUint32(tiff[72:], 1000)
	return tiff
}

func jpegWithExifSegment(tiff []byte) []byte {
	payload := append([]byte("Exif\x00\x00"), tiff...)
	segment := []byte{0xff, 0xe1, 0, 0}
	binary.BigEndian.PutUint16(segment[2:], uint16(len(payload)+2))
	data := append([]byte{0xff, 0xd8}, segment...)
	data = append(data, payload...)
	return append(data, 0xff, 0xda)
}

func TestDecodeExifTruncatesBrokenIFDChain(t *testing.T) {
	tiff := brokenChainTIFF()
	if _, err := exif.Decode(bytes.NewReader(tiff)); err == nil {
		t.Fatal("fixture should defeat goexif's IFD walk")
	}
	for name, data := range map[string][]byte{
		"tiff":        tiff,
		"exif-payload": append([]byte("Exif\x00\x00"), tiff...),
		"jpeg":        jpegWithExifSegment(tiff),
	} {
		x, err := DecodeExif(data)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if iso, err := x.Get(exif.ISOSpeedRatings); err != nil {
			t.Fatalf("%s: ISO missing after repair: %v", name, err)
		} else if value, err := iso.Int(0); err != nil || value != 80 {
			t.Fatalf("%s: ISO=%d err=%v", name, value, err)
		}
		if orientation, err := x.Get(exif.Orientation); err != nil {
			t.Fatalf("%s: orientation missing after repair: %v", name, err)
		} else if value, err := orientation.Int(0); err != nil || value != 6 {
			t.Fatalf("%s: orientation=%d err=%v", name, value, err)
		}
	}
}

// 目录链本身正常时不应改动数据：修复只发生在首次解析失败之后。
func TestDecodeExifKeepsIntactChain(t *testing.T) {
	tiff := brokenChainTIFF()
	binary.LittleEndian.PutUint32(tiff[34:], 0)
	x, err := DecodeExif(tiff)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := x.Get(exif.ISOSpeedRatings); err != nil {
		t.Fatalf("ISO missing: %v", err)
	}
	if _, repaired := truncateBrokenIFDChain(tiff); repaired {
		t.Fatal("intact chain reported as broken")
	}
}
