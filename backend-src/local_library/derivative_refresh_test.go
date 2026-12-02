package local_library

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDerivativeRefreshCancellation(t *testing.T) {
	for _, closeWhileRunning := range []bool{false, true} {
		t.Run(map[bool]string{false: "caller", true: "scheduler"}[closeWhileRunning], func(t *testing.T) {
			started, release := make(chan struct{}), make(chan struct{})
			requests := make(chan derivativeRequest, 2)
			scheduler := &derivativeScheduler{ctx: context.Background(), flights: make(map[string]*derivativeFlight), wake: make(chan struct{}, 1), stop: make(chan struct{})}
			scheduler.run = func(_ context.Context, request derivativeRequest) derivativeResult {
				requests <- request
				if !request.refreshColors {
					close(started)
					<-release
				}
				return derivativeResult{status: "ready"}
			}
			request := derivativeRequest{cacheKey: "same-thumbnail"}
			scheduler.submit(context.Background(), request, false)
			workerDone := make(chan struct{})
			go func() { defer close(workerDone); scheduler.worker() }()
			t.Cleanup(func() {
				select {
				case <-release:
				default:
					close(release)
				}
				scheduler.close()
				<-workerDone
			})
			<-started
			ctx, cancel := context.WithCancel(context.Background())
			cancel()
			request.refreshColors = true
			result := scheduler.submit(ctx, request, true)
			if !errors.Is(result.err, context.Canceled) {
				t.Fatalf("cancelled waiter returned %+v", result)
			}
			scheduler.mu.Lock()
			flight := scheduler.flights[request.cacheKey]
			scheduler.mu.Unlock()
			if closeWhileRunning {
				scheduler.close()
				scheduler.close()
			}
			close(release)
			select {
			case <-flight.done:
			case <-time.After(5 * time.Second):
				t.Fatal("flight did not finish after cancellation")
			}
			scheduler.close()
			select {
			case <-workerDone:
			case <-time.After(5 * time.Second):
				t.Fatal("worker did not stop")
			}
			wantRuns := 2
			if closeWhileRunning {
				wantRuns = 1
			}
			if len(requests) != wantRuns {
				t.Fatalf("runs=%d, want %d", len(requests), wantRuns)
			}
		})
	}
}

func TestClassifyScanEntriesRefreshesCachedRAWPalette(t *testing.T) {
	for _, state := range []struct {
		name, status           string
		hasColors, stale, want bool
	}{
		{"stale", "ready", true, true, true},
		{"current", "ready", true, false, false},
		{"uncached", "pending", false, false, false},
		{"unavailable", "unavailable", true, true, false},
	} {
		t.Run(state.name, func(t *testing.T) {
			entry := scanFileEntry{Relative: "a.cr3", PathKey: "a.cr3", Absolute: filepath.Join("library", "a.cr3"), Size: 10, ModNS: 1}
			row := assetIndexRow{ID: "a", Availability: "active", ByteSize: 10, ModifiedAtNS: 1, Extension: ".cr3", PreviewStatus: state.status, Width: 800, HasColors: state.hasColors, HasColorsStale: state.stale}
			result := classifyScanEntries([]scanFileEntry{entry}, map[string]assetIndexRow{"a.cr3": row})
			if got := len(result.Thumbnails) == 1 && result.Thumbnails[0].RefreshColors; got != state.want {
				t.Fatalf("RAW palette refresh=%v, want %v: %+v", got, state.want, result)
			}
		})
	}
}

func TestDerivativeSchedulerRetainsPaletteRefresh(t *testing.T) {
	for _, timing := range []string{"queued", "running", "pending-write", "background"} {
		t.Run(timing, func(t *testing.T) {
			manager, original := newIndexedTestLibrary(t, nil)
			id, _ := seedLibraryImage(t, original, "photo.cr3", 500, 352)
			if _, err := original.store.db.Exec(`UPDATE assets SET extension='.cr3', format='cr3', mime_type='image/x-canon-cr3' WHERE id=?`, id); err != nil {
				t.Fatal(err)
			}
			source, err := original.store.derivativeSource(context.Background(), id)
			if err != nil {
				t.Fatal(err)
			}
			request := derivativeRequest{assetID: id, source: source, variant: derivativeThumbnail, priority: derivativePrioritySelected,
				cacheKey: derivativeCacheKey(id, source.ModifiedAtNS, source.ByteSize, derivativeThumbnail)}
			destination := derivativePath(original.root, id, derivativeThumbnail, request.cacheKey)
			if err := os.MkdirAll(filepath.Dir(destination), 0700); err != nil {
				t.Fatal(err)
			}
			writeJPEGFixture(t, destination, 500, 352)
			before, err := os.ReadFile(destination)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := original.store.db.Exec(`UPDATE assets SET dominant_colors='["#000000"]', dominant_colors_version=? WHERE id=?`, dominantColorVersion-1, id); err != nil {
				t.Fatal(err)
			}
			write := derivativeWrite{AssetID: id, Variant: derivativeThumbnail, CacheKey: request.cacheKey, Width: 500, Height: 352, ByteSize: int64(len(before)), Status: "ready"}
			writer := newDerivativeWriter(original.store, nil)
			if timing == "pending-write" {
				writer.record(context.Background(), write, nil, false)
			} else if err := original.store.derivatives.setResults(context.Background(), []derivativeWrite{write}); err != nil {
				t.Fatal(err)
			}
			session := &librarySession{ctx: context.Background(), root: original.root, store: original.store}
			session.bulkThumbnails.Store(true)
			started, release := make(chan struct{}), make(chan struct{})
			requests := make(chan derivativeRequest, 4)
			scheduler := &derivativeScheduler{ctx: context.Background(), writer: writer, flights: make(map[string]*derivativeFlight), wake: make(chan struct{}, 1), stop: make(chan struct{})}
			session.derivatives = scheduler
			scheduler.run = func(ctx context.Context, req derivativeRequest) derivativeResult {
				result := manager.generateDerivative(ctx, session, req)
				requests <- req
				if !req.refreshColors && timing == "running" {
					close(started)
					<-release
				}
				return result
			}
			workerDone := make(chan struct{})
			startWorker := func() { go func() { defer close(workerDone); scheduler.worker() }() }
			t.Cleanup(func() { scheduler.close(); <-workerDone })
			if timing != "pending-write" {
				scheduler.submit(context.Background(), request, false)
			}
			if timing == "running" {
				startWorker()
				select {
				case <-started:
				case <-time.After(5 * time.Second):
					t.Fatal("ordinary thumbnail did not run")
				}
			}
			request.refreshColors = true
			request.priority = derivativePriorityBackground
			if timing == "background" {
				manager.queueThumbnailCandidate(session, thumbnailCandidate{ID: id, Format: "cr3", Extension: ".cr3", RefreshColors: true})
			} else {
				scheduler.submit(context.Background(), request, false)
			}
			scheduler.mu.Lock()
			flight := scheduler.flights[request.cacheKey]
			scheduler.mu.Unlock()
			if timing == "running" {
				close(release)
			} else {
				startWorker()
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			select {
			case <-flight.done:
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			if flight.result.err != nil {
				t.Fatal(flight.result.err)
			}
			scheduler.flushWrites(ctx)
			var version int
			if err := original.store.db.QueryRow(`SELECT dominant_colors_version FROM assets WHERE id=?`, id).Scan(&version); err != nil {
				t.Fatal(err)
			}
			if version != dominantColorVersion {
				t.Fatalf("palette version=%d, want %d", version, dominantColorVersion)
			}
			after, err := os.ReadFile(destination)
			if err != nil || string(before) != string(after) {
				t.Fatal("palette refresh changed thumbnail bytes or cache key")
			}
			refreshCount := 0
			for len(requests) > 0 {
				if (<-requests).refreshColors {
					refreshCount++
				}
			}
			if refreshCount != 1 {
				t.Fatalf("refresh runs=%d, want 1", refreshCount)
			}
		})
	}
}
