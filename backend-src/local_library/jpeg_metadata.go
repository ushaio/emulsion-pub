package local_library

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"fmt"
	"io"
)

// JPEG metadata lives before the first scan. Never search the compressed
// pixels for APP1: photos without EXIF otherwise cost a read of the whole file.
// Inspect every APP1 because XMP can precede EXIF in exported photos.
func jpegAPP1(reader io.Reader, prefix []byte) ([]byte, error) {
	r := bufio.NewReaderSize(reader, 16*1024)
	var pair [2]byte
	if _, err := io.ReadFull(r, pair[:]); err != nil {
		return nil, err
	}
	if pair != [2]byte{0xff, 0xd8} {
		return nil, fmt.Errorf("not a JPEG")
	}
	for {
		marker, err := r.ReadByte()
		if err != nil {
			return nil, err
		}
		if marker != 0xff {
			return nil, fmt.Errorf("invalid JPEG marker")
		}
		for marker == 0xff {
			marker, err = r.ReadByte()
			if err != nil {
				return nil, err
			}
		}
		if marker == 0xda || marker == 0xd9 {
			return nil, nil
		}
		if marker == 0x01 || marker >= 0xd0 && marker <= 0xd7 {
			continue
		}
		if marker == 0 || marker == 0xd8 {
			return nil, fmt.Errorf("invalid JPEG marker")
		}
		if _, err := io.ReadFull(r, pair[:]); err != nil {
			return nil, err
		}
		length := int(binary.BigEndian.Uint16(pair[:])) - 2
		if length < 0 {
			return nil, fmt.Errorf("invalid JPEG segment length")
		}
		if marker == 0xe1 {
			payload := make([]byte, length)
			if _, err := io.ReadFull(r, payload); err != nil {
				return nil, err
			}
			if bytes.HasPrefix(payload, prefix) {
				return payload, nil
			}
		} else if _, err := io.CopyN(io.Discard, r, int64(length)); err != nil {
			return nil, err
		}
	}
}

// exifPayload 返回待解析的 EXIF 字节：JPEG 只取 APP1 Exif 段（不解码像素），
// 其他格式（TIFF/CR2/DNG/NEF/ARW/RW2/3FR）本身就是 TIFF 容器，整体交给解析器。
// 返回字节而不是 io.Reader，是为了让损坏的目录链能被修复后重试。
func exifPayload(reader io.Reader) ([]byte, error) {
	r := bufio.NewReader(reader)
	header, err := r.Peek(2)
	if err != nil {
		return nil, err
	}
	if header[0] != 0xff || header[1] != 0xd8 {
		return io.ReadAll(r)
	}
	payload, err := jpegAPP1(r, []byte("Exif\x00\x00"))
	if err != nil {
		return nil, err
	}
	if len(payload) == 0 {
		return nil, fmt.Errorf("JPEG has no EXIF")
	}
	return payload, nil
}
