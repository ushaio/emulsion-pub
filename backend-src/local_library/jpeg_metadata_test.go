package local_library

import (
	"bytes"
	"encoding/binary"
	"io"
	"testing"

	"github.com/rwcarlsen/goexif/exif"
)

type countedJPEGReader struct {
	io.Reader
	bytes int
}

func (r *countedJPEGReader) Read(p []byte) (int, error) {
	n, err := r.Reader.Read(p)
	r.bytes += n
	return n, err
}

func jpegSegment(marker byte, payload []byte) []byte {
	result := []byte{0xff, marker, 0, 0}
	binary.BigEndian.PutUint16(result[2:], uint16(len(payload)+2))
	return append(result, payload...)
}

func TestJPEGWithoutEXIFDoesNotReadPixels(t *testing.T) {
	data := append([]byte{0xff, 0xd8, 0xff, 0xda}, bytes.Repeat([]byte{42}, 8<<20)...)
	r := &countedJPEGReader{Reader: bytes.NewReader(data)}
	if _, _, _, err := extractTypedEXIF(r); err == nil {
		t.Fatal("expected missing EXIF")
	}
	if r.bytes > 32*1024 {
		t.Fatalf("read %d bytes of pixel data looking for EXIF", r.bytes)
	}
}

func TestJPEGEXIFAfterXMP(t *testing.T) {
	// Little-endian TIFF containing one SHORT orientation tag, value 6.
	tiff := []byte{'I', 'I', 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0}
	data := []byte{0xff, 0xd8}
	data = append(data, jpegSegment(0xe1, []byte("http://ns.adobe.com/xap/1.0/\x00<xmp/>"))...)
	data = append(data, jpegSegment(0xe1, append([]byte("Exif\x00\x00"), tiff...))...)
	data = append(data, 0xff, 0xda)
	_, orientation, _, err := extractTypedEXIF(bytes.NewReader(data))
	if err != nil || orientation != 6 {
		t.Fatalf("orientation=%d err=%v", orientation, err)
	}
}

func TestJPEGMetadataRejectsTruncatedSegment(t *testing.T) {
	_, err := jpegAPP1(bytes.NewReader([]byte{0xff, 0xd8, 0xff, 0xe1, 0, 10, 1}), []byte("Exif\x00\x00"))
	if err == nil {
		t.Fatal("accepted truncated APP1")
	}
}

func BenchmarkJPEGWithoutEXIF(b *testing.B) {
	data := append([]byte{0xff, 0xd8, 0xff, 0xda}, bytes.Repeat([]byte{42}, 8<<20)...)
	b.Run("previous", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			_, _ = exif.Decode(bytes.NewReader(data))
		}
	})
	b.Run("bounded", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			_, _, _, _ = extractTypedEXIF(bytes.NewReader(data))
		}
	})
}
