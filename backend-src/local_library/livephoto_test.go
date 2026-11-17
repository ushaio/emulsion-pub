package local_library

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func motionPhotoFixture(t *testing.T, data []byte) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "motion.JPG")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func motionPhotoFTYP() []byte {
	return []byte{0, 0, 0, 24, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm', 0, 0, 0, 0, 'i', 's', 'o', 'm', 'm', 'p', '4', '2'}
}

func TestLivePhotoProbeCompletion(t *testing.T) {
	data := []byte{0xff, 0xd8, 0xff, 0xd9}
	path := motionPhotoFixture(t, data)
	quick, found := detectLivePhotoQuick(path, "jpeg", ".JPG", int64(len(data)))
	if found || quick.Probed {
		t.Fatalf("metadata-only negative must remain unprobed: %+v, found=%v", quick, found)
	}
	complete, found := detectLivePhotoContext(context.Background(), path, "jpeg", ".JPG", int64(len(data)))
	if found || !complete.Probed {
		t.Fatalf("completed negative: %+v, found=%v", complete, found)
	}
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	for name, probe := range map[string]func() (livePhotoDescriptor, bool){
		"cancelled": func() (livePhotoDescriptor, bool) {
			return detectLivePhotoContext(cancelled, path, "jpeg", ".jpg", int64(len(data)))
		},
		"missing": func() (livePhotoDescriptor, bool) {
			return detectLivePhoto(path+".missing", "jpeg", ".jpg", int64(len(data)))
		},
		"changed size": func() (livePhotoDescriptor, bool) {
			return detectLivePhoto(path, "jpeg", ".jpg", int64(len(data)+1))
		},
	} {
		t.Run(name, func(t *testing.T) {
			desc, found := probe()
			if desc.Probed || found {
				t.Fatalf("incomplete probe cached a result: %+v, found=%v", desc, found)
			}
		})
	}
}

func TestLivePhotoDetectsAppendedVideoWithoutXMP(t *testing.T) {
	data := append([]byte{0xff, 0xd8, 0xff, 0xd9}, motionPhotoFTYP()...)
	path := motionPhotoFixture(t, data)
	desc, found := detectLivePhoto(path, "jpeg", ".jpg", int64(len(data)))
	if !found || !desc.Probed || desc.VideoOffset != 4 || desc.Source != "ftyp-scan" {
		t.Fatalf("appended video not detected: %+v, found=%v", desc, found)
	}
}

func TestLivePhotoXMPCompletesWithoutSignatureScan(t *testing.T) {
	xmp := []byte("http://ns.adobe.com/xap/1.0/\x00" + `<Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="24"/>`)
	data := []byte{0xff, 0xd8, 0xff, 0xe1}
	data = binary.BigEndian.AppendUint16(data, uint16(len(xmp)+2))
	data = append(data, xmp...)
	data = append(data, 0xff, 0xd9)
	videoOffset := len(data)
	data = append(data, motionPhotoFTYP()...)
	desc, found := detectLivePhotoQuick(motionPhotoFixture(t, data), "jpeg", ".jpg", int64(len(data)))
	if !found || !desc.Probed || desc.VideoOffset != int64(videoOffset) || desc.Source != "xmp" {
		t.Fatalf("XMP result: %+v, found=%v", desc, found)
	}
}

func TestLivePhotoSignatureChunkBoundaries(t *testing.T) {
	const chunk = 256 * 1024
	for delta := -7; delta <= 7; delta++ {
		t.Run(fmt.Sprint(delta), func(t *testing.T) {
			offset := chunk + delta
			data := append(make([]byte, offset), motionPhotoFTYP()...)
			desc, found := detectEmbeddedMP4BySignatureContext(context.Background(), bytes.NewReader(data), int64(len(data)))
			if !found || !desc.Probed || desc.VideoOffset != int64(offset) {
				t.Fatalf("boundary probe: %+v, found=%v, offset=%d", desc, found, offset)
			}
		})
	}
}

type livePhotoReadObserver struct {
	reader io.ReaderAt
	maxEnd int64
	err    error
	cancel context.CancelFunc
}

func (r *livePhotoReadObserver) ReadAt(p []byte, off int64) (int, error) {
	r.maxEnd = max(r.maxEnd, off+int64(len(p)))
	if r.cancel != nil {
		r.cancel()
	}
	if r.err != nil {
		return 0, r.err
	}
	return r.reader.ReadAt(p, off)
}

func TestLivePhotoSignatureBudgetAndIncompleteReads(t *testing.T) {
	const limit = 8 * 1024 * 1024
	data := make([]byte, limit+1024)
	reader := &livePhotoReadObserver{reader: bytes.NewReader(data)}
	desc, found := detectEmbeddedMP4BySignatureContext(context.Background(), reader, int64(len(data)))
	if found || !desc.Probed || reader.maxEnd > limit+8 {
		t.Fatalf("budgeted result: %+v, found=%v, read end=%d", desc, found, reader.maxEnd)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	for name, reader := range map[string]io.ReaderAt{
		"error":                 &livePhotoReadObserver{err: errors.New("read failed")},
		"short":                 bytes.NewReader(data[:16]),
		"cancelled during read": &livePhotoReadObserver{reader: bytes.NewReader(data), cancel: cancel},
	} {
		t.Run(name, func(t *testing.T) {
			probeCtx := context.Background()
			if name == "cancelled during read" {
				probeCtx = ctx
			}
			desc, found := detectEmbeddedMP4BySignatureContext(probeCtx, reader, int64(len(data)))
			if found || desc.Probed {
				t.Fatalf("incomplete read became definitive: %+v, found=%v", desc, found)
			}
		})
	}
}

func TestLivePhotoSignatureIncludesLegacyLimitOffset(t *testing.T) {
	const limit = 8 * 1024 * 1024
	for _, delta := range []int{-1, 0, 1} {
		t.Run(fmt.Sprint(delta), func(t *testing.T) {
			offset := limit + delta
			data := append(make([]byte, offset), motionPhotoFTYP()...)
			desc, found := detectEmbeddedMP4BySignatureContext(context.Background(), bytes.NewReader(data), int64(len(data)))
			wantFound := delta <= 0
			if !desc.Probed || found != wantFound || found && desc.VideoOffset != int64(offset) {
				t.Fatalf("legacy limit offset=%d: %+v, found=%v, want found=%v", offset, desc, found, wantFound)
			}
		})
	}
}

func livePhotoIndexedFixture(desc livePhotoDescriptor) indexedFile {
	return indexedFile{
		RelativePath: "photo.jpg", PathKey: "photo.jpg", FileName: "photo.jpg", Extension: ".jpg",
		Format: "jpeg", MimeType: "image/jpeg", ByteSize: 100, ModifiedAtNS: 10,
		Width: 1, Height: 1, Orientation: 1, FrameCount: 1, PreviewStatus: "pending", MetadataStatus: "ready",
		LivePhoto: desc,
	}
}

func TestLivePhotoReindexReplacesPreviousProbe(t *testing.T) {
	for name, nextDesc := range map[string]livePhotoDescriptor{
		"complete negative": {Probed: true},
		"incomplete":        {},
	} {
		t.Run(name, func(t *testing.T) {
			store := openTestStore(t)
			ctx := context.Background()
			file := livePhotoIndexedFixture(livePhotoDescriptor{VideoOffset: 50, VideoLength: 50, VideoMIME: "video/mp4", Probed: true})
			if _, _, err := store.upsertAsset(ctx, file, "before"); err != nil {
				t.Fatal(err)
			}
			file.LivePhoto, file.ModifiedAtNS = nextDesc, 20
			if _, err := store.writeIndexedFiles(ctx, []indexedFile{file}, map[string]*string{"": nil}, "after"); err != nil {
				t.Fatal(err)
			}
			snapshot, err := store.indexSnapshot(ctx)
			if err != nil {
				t.Fatal(err)
			}
			row := snapshot[file.PathKey]
			if row.LivePhotoProbed != nextDesc.Probed {
				t.Fatalf("stale probe retained: %+v", row)
			}
			var live int
			if err := store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM asset_live_photos WHERE is_live_photo=1`).Scan(&live); err != nil || live != 0 {
				t.Fatalf("old live descriptor survived: rows=%d, err=%v", live, err)
			}
		})
	}
}

func TestLivePhotoBackfillRespectsCompletionVersionAndKind(t *testing.T) {
	for _, name := range []string{"complete negative", "incomplete", "changed source", "existing live descriptor"} {
		t.Run(name, func(t *testing.T) {
			store := openTestStore(t)
			ctx := context.Background()
			file := livePhotoIndexedFixture(livePhotoDescriptor{})
			if name == "existing live descriptor" {
				file.LivePhoto = livePhotoDescriptor{VideoOffset: 50, VideoLength: 50, VideoMIME: "video/mp4", Probed: true}
			}
			id, _, err := store.upsertAsset(ctx, file, "before")
			if err != nil {
				t.Fatal(err)
			}
			write := livePhotoWrite{ID: id, Desc: livePhotoDescriptor{Probed: true}, ByteSize: file.ByteSize, ModifiedAtNS: file.ModifiedAtNS}
			if name == "incomplete" {
				write.Desc.Probed = false
			}
			if name == "changed source" {
				write.ModifiedAtNS--
			}
			if err := store.updateLivePhotos(ctx, []livePhotoWrite{write}); err != nil {
				t.Fatal(err)
			}
			snapshot, err := store.indexSnapshot(ctx)
			if err != nil {
				t.Fatal(err)
			}
			row := snapshot[file.PathKey]
			wantProbed := name == "complete negative" || name == "existing live descriptor"
			if row.LivePhotoProbed != wantProbed || row.Extension != file.Extension {
				t.Fatalf("backfill changed protected metadata: %+v", row)
			}
		})
	}
}

func BenchmarkLivePhotoSignatureNegative(b *testing.B) {
	data := make([]byte, 8*1024*1024)
	reader := bytes.NewReader(data)
	b.SetBytes(int64(len(data)))
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		desc, found := detectEmbeddedMP4BySignatureContext(context.Background(), reader, int64(len(data)))
		if found || !desc.Probed {
			b.Fatal("negative probe did not complete")
		}
	}
}
