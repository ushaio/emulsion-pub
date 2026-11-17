//go:build windows && amd64

package local_library

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func nativeJPEGFixture(tb testing.TB, width, height int) string {
	tb.Helper()
	source := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			source.SetRGBA(x, y, color.RGBA{R: uint8(x * 255 / width), G: uint8(y * 255 / height), B: 60, A: 255})
		}
	}
	path := filepath.Join(tb.TempDir(), "source.jpg")
	f, err := os.Create(path)
	if err != nil {
		tb.Fatal(err)
	}
	err = jpeg.Encode(f, source, &jpeg.Options{Quality: 90})
	closeErr := f.Close()
	if err != nil {
		tb.Fatal(err)
	}
	if closeErr != nil {
		tb.Fatal(closeErr)
	}
	return path
}

func TestNativeJPEGScaledDecode(t *testing.T) {
	path := nativeJPEGFixture(t, 2400, 1600)
	decoded, err := decodeNativeJPEG(context.Background(), path, thumbnailSizePolicy())
	if err != nil {
		t.Fatal(err)
	}
	if decoded.Bounds() != image.Rect(0, 0, 528, 352) {
		t.Fatalf("bounds: %v", decoded.Bounds())
	}
	// Verify channel order and opaque alpha, not just the dimensions.
	r, g, b, a := decoded.At(510, 75).RGBA()
	if r < 45000 || g > 20000 || b < 12000 || b > 18000 || a != 65535 {
		t.Fatalf("unexpected RGBA: %d %d %d %d", r, g, b, a)
	}
}

func TestNativeJPEGDoesNotUpscale(t *testing.T) {
	path := nativeJPEGFixture(t, 30, 20)
	decoded, err := decodeNativeJPEG(context.Background(), path, thumbnailSizePolicy())
	if err != nil {
		t.Fatal(err)
	}
	if decoded.Bounds() != image.Rect(0, 0, 30, 20) {
		t.Fatal(decoded.Bounds())
	}
}

func TestNativeJPEGCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := decodeNativeJPEG(ctx, "unused.jpg", thumbnailSizePolicy()); err != context.Canceled {
		t.Fatal(err)
	}
}

func TestNativeJPEGBufferedMatchesFilename(t *testing.T) {
	path := nativeJPEGFixture(t, 2400, 1600)
	ctx := withBufferedNativeJPEGReads(context.Background(), make(chan struct{}, 2))
	for _, policy := range []derivativeSizePolicy{thumbnailSizePolicy(), previewSizePolicy()} {
		filename, err := decodeNativeJPEGFilename(context.Background(), path, policy)
		if err != nil {
			t.Fatal(err)
		}
		buffered, err := decodeNativeJPEG(ctx, path, policy)
		if err != nil {
			t.Fatal(err)
		}
		if filename.Bounds() != buffered.Bounds() || imageRMSE(filename, buffered) != 0 {
			t.Fatalf("buffered %s pixels differ from filename decode", policy.variant)
		}
	}
}

func TestNativeJPEGBufferedCancelledWhileWaiting(t *testing.T) {
	gate := make(chan struct{}, 1)
	gate <- struct{}{}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	ctx = withBufferedNativeJPEGReads(ctx, gate)
	if _, err := decodeNativeJPEG(ctx, "unused.jpg", thumbnailSizePolicy()); err != context.DeadlineExceeded {
		t.Fatalf("waiting reader cancellation: %v", err)
	}
	if len(gate) != 1 {
		t.Fatal("cancelled waiter changed the occupied read gate")
	}
}

func TestNativeJPEGBufferedOversizeFallsBack(t *testing.T) {
	path := nativeJPEGFixture(t, 1200, 800)
	if err := os.Truncate(path, nativeJPEGBufferLimit+1); err != nil {
		t.Fatal(err)
	}
	gate := make(chan struct{}, 1)
	if encoded, err := readNativeJPEGInput(context.Background(), path, gate); err != nil || encoded != nil {
		t.Fatalf("oversized input should bypass buffering: bytes=%d err=%v", len(encoded), err)
	}
	ctx := withBufferedNativeJPEGReads(context.Background(), gate)
	decoded, err := decodeNativeJPEG(ctx, path, thumbnailSizePolicy())
	if err != nil {
		t.Fatal(err)
	}
	if decoded.Bounds() != image.Rect(0, 0, 528, 352) {
		t.Fatal(decoded.Bounds())
	}
}

func TestNativeJPEGBufferedRejectsOtherContainer(t *testing.T) {
	path := filepath.Join(t.TempDir(), "renamed.jpg")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	err = png.Encode(f, noiseImage(32))
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		t.Fatalf("create fixture: %v %v", err, closeErr)
	}
	ctx := withBufferedNativeJPEGReads(context.Background(), make(chan struct{}, 2))
	if _, err := decodeNativeJPEG(ctx, path, thumbnailSizePolicy()); err == nil {
		t.Fatal("buffered path accepted non-JPEG")
	}
}

func TestNativeJPEGConcurrent(t *testing.T) {
	path := nativeJPEGFixture(t, 1200, 800)
	for _, buffered := range []bool{false, true} {
		t.Run(map[bool]string{false: "filename", true: "buffered"}[buffered], func(t *testing.T) {
			ctx := context.Background()
			if buffered {
				ctx = withBufferedNativeJPEGReads(ctx, make(chan struct{}, 2))
			}
			stopGC := make(chan struct{})
			gcDone := make(chan struct{})
			go func() {
				defer close(gcDone)
				for {
					select {
					case <-stopGC:
						return
					default:
						runtime.GC()
					}
				}
			}()
			defer func() { close(stopGC); <-gcDone }()
			var workers sync.WaitGroup
			for range 8 {
				workers.Add(1)
				go func() {
					defer workers.Done()
					for range 3 {
						decoded, err := decodeNativeJPEG(ctx, path, thumbnailSizePolicy())
						if err != nil {
							t.Error(err)
							return
						}
						if decoded.Bounds() != image.Rect(0, 0, 528, 352) {
							t.Error(decoded.Bounds())
						}
					}
				}()
			}
			workers.Wait()
		})
	}
}

func TestNativeJPEGPreservesDetailWithoutAliasing(t *testing.T) {
	path := filepath.Join(t.TempDir(), "noise.jpg")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	err = jpeg.Encode(f, noiseImage(2048), &jpeg.Options{Quality: 95})
	closeErr := f.Close()
	if err != nil {
		t.Fatal(err)
	}
	if closeErr != nil {
		t.Fatal(closeErr)
	}
	full, err := decodeImageContext(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	native, err := decodeNativeJPEG(context.Background(), path, thumbnailSizePolicy())
	if err != nil {
		t.Fatal(err)
	}
	reference := scaleForDerivative(full, 352, 352)
	if rmse := imageRMSE(reference, native); rmse > 8 {
		t.Fatalf("native/reference RMSE=%f", rmse)
	}
	if imageStdDev(native) > imageStdDev(reference)*1.3 {
		t.Fatal("native downscale aliases fine detail")
	}
}

func TestNativeJPEGRejectsOtherContainerAndRendererFallsBack(t *testing.T) {
	path := filepath.Join(t.TempDir(), "renamed.jpg")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	err = png.Encode(f, noiseImage(32))
	closeErr := f.Close()
	if err != nil {
		t.Fatal(err)
	}
	if closeErr != nil {
		t.Fatal(closeErr)
	}
	if _, err := decodeNativeJPEG(context.Background(), path, thumbnailSizePolicy()); err == nil {
		t.Fatal("accepted non-JPEG")
	}
	if _, err := renderJPEGDerivative(context.Background(), path, filepath.Join(t.TempDir(), "thumb.jpg"), thumbnailSizePolicy(), 1); err != nil {
		t.Fatal(err)
	}
}

func TestNativeJPEGDerivativeOrientation(t *testing.T) {
	path := nativeJPEGFixture(t, 1200, 800)
	full, err := decodeImageContext(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	for orientation := 1; orientation <= 8; orientation++ {
		destination := filepath.Join(t.TempDir(), "thumb.jpg")
		_, err := renderJPEGDerivative(context.Background(), path, destination, thumbnailSizePolicy(), orientation)
		if err != nil {
			t.Fatal(err)
		}
		actual, err := decodeImageContext(context.Background(), destination)
		if err != nil {
			t.Fatal(err)
		}
		reference := orientedImage(scaleForDerivative(full, 528, 352), orientation)
		if rmse := imageRMSE(actual, reference); rmse > 4 {
			t.Fatalf("orientation %d RMSE=%f", orientation, rmse)
		}
	}
}

func BenchmarkJPEGThumbnailDecode(b *testing.B) {
	path := os.Getenv("EMULSION_BENCH_JPEG")
	if path == "" {
		path = nativeJPEGFixture(b, 6000, 4000)
	}
	config, _, err := decodeMediaConfig(path, "jpeg")
	if err != nil {
		b.Fatal(err)
	}
	width, height := derivativeTargetSize(config.Width, config.Height, thumbnailSizePolicy())
	b.Run("go", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			source, err := decodeImageContext(context.Background(), path)
			if err != nil {
				b.Fatal(err)
			}
			_ = scaleForDerivative(source, width, height)
		}
	})
	b.Run("wic", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			if _, err := decodeNativeJPEG(context.Background(), path, thumbnailSizePolicy()); err != nil {
				b.Fatal(err)
			}
		}
	})
}

var jpegInputBatchGetProcessIOCounters = windows.NewLazySystemDLL("kernel32.dll").NewProc("GetProcessIoCounters")

// These are process-wide logical I/O counters, not physical disk traffic.
// Cached reads can be counted; mapped-file page faults need not be included.
type jpegInputBatchIOCounters struct {
	readOperations  uint64
	writeOperations uint64
	otherOperations uint64
	readBytes       uint64
	writeBytes      uint64
	otherBytes      uint64
}

func readJPEGInputBatchIOCounters(b *testing.B) jpegInputBatchIOCounters {
	b.Helper()
	var counters jpegInputBatchIOCounters
	ok, _, err := jpegInputBatchGetProcessIOCounters.Call(uintptr(windows.CurrentProcess()), uintptr(unsafe.Pointer(&counters)))
	runtime.KeepAlive(&counters)
	if ok == 0 {
		b.Fatalf("cannot obtain process I/O counters: %v", err)
	}
	return counters
}

// BenchmarkNativeJPEGInputBatch opts into real files only when
// EMULSION_BENCH_FILES names a JSON file containing an array of image paths
// (an inline JSON array is also accepted). It never logs input paths or pixels.
//
// Run with -run '^$' -bench '^BenchmarkNativeJPEGInputBatch$' -benchtime=1x.
// Select a single sub-benchmark, e.g. BenchmarkNativeJPEGInputBatch/buffered1$,
// and disjoint matched lists to compare first accesses. Repeated runs and the
// default benchmark calibration use the OS cache; they are not cold-disk tests.
func BenchmarkNativeJPEGInputBatch(b *testing.B) {
	input := strings.TrimSpace(os.Getenv("EMULSION_BENCH_FILES"))
	if input == "" {
		b.Skip("EMULSION_BENCH_FILES is unset")
	}
	data := []byte(input)
	if !strings.HasPrefix(input, "[") {
		var err error
		data, err = os.ReadFile(input)
		if err != nil {
			b.Fatal("cannot read input list")
		}
	}
	data = bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf})
	var paths []string
	if err := json.Unmarshal(data, &paths); err != nil || len(paths) == 0 {
		b.Fatal("input list must be a nonempty JSON string array")
	}
	var inputBytes int64
	for _, path := range paths {
		info, err := os.Stat(path)
		if err != nil || !info.Mode().IsRegular() {
			b.Fatal("input list contains an unavailable or nonregular file")
		}
		inputBytes += info.Size()
	}
	for _, mode := range []struct {
		name    string
		readers int
	}{{"filename", 0}, {"buffered1", 1}, {"buffered2", 2}} {
		b.Run(mode.name, func(b *testing.B) {
			ctx := context.Background()
			decode := decodeNativeJPEGFilename
			if mode.readers > 0 {
				ctx = withBufferedNativeJPEGReads(ctx, make(chan struct{}, mode.readers))
				decode = decodeNativeJPEG
			}
			b.StopTimer()
			beforeIO := readJPEGInputBatchIOCounters(b)
			var failures atomic.Int64
			b.ResetTimer()
			b.StartTimer()
			started := time.Now()
			for range b.N {
				var group sync.WaitGroup
				var next atomic.Int64
				for range 8 {
					group.Add(1)
					go func() {
						defer group.Done()
						for {
							index := int(next.Add(1) - 1)
							if index >= len(paths) {
								return
							}
							decoded, err := decode(ctx, paths[index], thumbnailSizePolicy())
							if err != nil || decoded == nil || decoded.Bounds().Empty() {
								failures.Add(1)
							}
							runtime.KeepAlive(decoded)
						}
					}()
				}
				group.Wait()
			}
			elapsed := time.Since(started)
			b.StopTimer()
			afterIO := readJPEGInputBatchIOCounters(b)
			if count := failures.Load(); count > 0 {
				b.Fatalf("native JPEG decode failed for %d inputs", count)
			}
			pictures := float64(b.N) * float64(len(paths))
			b.ReportMetric(pictures/elapsed.Seconds(), "pics/s")
			b.ReportMetric(float64(afterIO.readOperations-beforeIO.readOperations)/pictures, "read-ops/pic")
			b.ReportMetric(float64(afterIO.readBytes-beforeIO.readBytes)/pictures, "read-B/pic")
			b.ReportMetric(float64(inputBytes), "input-B/batch")
		})
	}
}
