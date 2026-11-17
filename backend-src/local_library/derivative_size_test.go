package local_library

import (
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"math"
	"os"
	"path/filepath"
	"testing"
)

// The thumbnail budget drives everything the grid shows, and getting it wrong is
// invisible in code review: a long-edge cap looks reasonable and only shows up
// as a soft image when the zoom slider is pulled to its maximum. These tests
// pin the policy to the grid's real requirement — the SHORT edge has to cover
// tile × device-pixel-ratio — and would fail under the old long-edge rule.

// TestThumbnailPolicyScalesShortEdge pins the central case. A 3:2 photo at the
// old "long edge ≤ 512" rule came out 512×341, i.e. the short edge was 341px
// while a 176px tile on a 2x display needs 352 device pixels — still 11px short,
// so the old geometry would be stretched at the maximum tile.
func TestThumbnailPolicyScalesShortEdge(t *testing.T) {
	cases := []struct {
		name                      string
		sourceWidth, sourceHeight int
		wantWidth, wantHeight     int
	}{
		// Landscape: short edge is the height. Note these are integer divisions,
		// so 3840 × 352 / 2160 truncates to 625 (625.77…).
		{name: "3:2 landscape", sourceWidth: 6000, sourceHeight: 4000, wantWidth: 528, wantHeight: 352},
		{name: "16:9 landscape", sourceWidth: 3840, sourceHeight: 2160, wantWidth: 625, wantHeight: 352},
		// Portrait: short edge is the width.
		{name: "2:3 portrait", sourceWidth: 4000, sourceHeight: 6000, wantWidth: 352, wantHeight: 528},
		// Exactly on the bound: min(w,h) == shortEdge is not "greater than", so
		// the source passes through untouched.
		{name: "exactly at the bound", sourceWidth: 528, sourceHeight: 352, wantWidth: 528, wantHeight: 352},
		// Smaller than the budget: never upscale.
		{name: "smaller than the budget", sourceWidth: 320, sourceHeight: 240, wantWidth: 320, wantHeight: 240},
		{name: "1x1", sourceWidth: 1, sourceHeight: 1, wantWidth: 1, wantHeight: 1},
	}
	policy := thumbnailSizePolicy()
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			width, height := derivativeTargetSize(testCase.sourceWidth, testCase.sourceHeight, policy)
			if width != testCase.wantWidth || height != testCase.wantHeight {
				t.Errorf("derivativeTargetSize(%d, %d) = %dx%d, want %dx%d",
					testCase.sourceWidth, testCase.sourceHeight, width, height, testCase.wantWidth, testCase.wantHeight)
			}
			// The short edge must actually reach the target unless the source was
			// already smaller — this is the property the old rule violated.
			if min(testCase.sourceWidth, testCase.sourceHeight) > policy.shortEdge &&
				min(width, height) != policy.shortEdge {
				t.Errorf("short edge = %d, want the %d target", min(width, height), policy.shortEdge)
			}
		})
	}
}

// TestThumbnailPolicyClampsPanoramas covers the cap that keeps the short-edge
// rule from exploding on extreme aspect ratios: at 20:3 (8000×1200) the short
// edge pushes the long edge to 2346, past the 2048 cap, so the long edge wins.
func TestThumbnailPolicyClampsPanoramas(t *testing.T) {
	policy := thumbnailSizePolicy()
	width, height := derivativeTargetSize(8000, 1200, policy)
	if max(width, height) != thumbnailLongEdgeCap {
		t.Errorf("long edge = %d, want the %d cap", max(width, height), thumbnailLongEdgeCap)
	}
	if width != thumbnailLongEdgeCap || height != 307 {
		t.Errorf("derivativeTargetSize(8000, 1200) = %dx%d, want 2048x307", width, height)
	}
	// Both bounds hold, so the file could be adopted rather than re-rendered.
	if !derivativeSizeWithinBudget(width, height, policy) {
		t.Error("a clamped panorama is rejected by the budget check")
	}
}

// TestThumbnailBudgetRejectsOverBudgetFiles pins what the adopt check can and
// cannot do.
//
// It only rejects files that exceed a bound. It deliberately cannot reject a
// *lower*-resolution file: 512×341 (the old long-edge geometry) and a half-scale
// 264×176 are both inside the new bounds, and so is a genuinely small source
// rendered at its native size — geometry alone cannot tell those apart.
//
// Adoption is therefore safe because of the file *name*, not the geometry: the
// name embeds the cache key, which embeds the content version, so a file written
// under the old policy is never at the path a new request looks up. That path is
// `adoptDerivativeFile`'s only caller-supplied input, and it is why bumping
// thumbnailContentVersion is what actually retires the old thumbnails.
//
// The bounds still earn their place: they catch an over-budget file (panorama
// clamp never applied, or a writer using a stale hook) that would otherwise be
// adopted and served soft forever while the index reports "ready".
func TestThumbnailBudgetRejectsOverBudgetFiles(t *testing.T) {
	policy := thumbnailSizePolicy()
	cases := []struct {
		name          string
		width, height int
		wantAdoptable bool
	}{
		// Long edge past the cap: the panorama clamp was never applied. The short
		// edge stays within its bound so this isolates the long-edge check.
		{name: "over the panorama cap", width: 4096, height: 350, wantAdoptable: false},
		// The short-edge bound fires strictly above the target, so a renderer
		// that ignored the short-edge rule entirely is still caught.
		{name: "short edge above target", width: 1200, height: 900, wantAdoptable: false},
		// Degenerate input.
		{name: "zero width", width: 0, height: 100, wantAdoptable: false},
		{name: "zero height", width: 100, height: 0, wantAdoptable: false},
		// The geometry the current policy actually produces.
		{name: "3:2 at target", width: 528, height: 352, wantAdoptable: true},
		{name: "portrait at target", width: 352, height: 528, wantAdoptable: true},
		// A source smaller than the budget passes through untouched and stays
		// adoptable, so an interrupted warm-up resumes without re-decoding.
		{name: "small source", width: 320, height: 240, wantAdoptable: true},
		// Exactly on the bounds is inclusive: min == shortEdge is not "above".
		{name: "exactly at both bounds", width: 2048, height: 352, wantAdoptable: true},
		// The old long-edge geometry is NOT rejectable — see the comment above.
		// Pinned so nobody "fixes" the bounds expecting it to be.
		{name: "old long-edge geometry passes", width: 512, height: 341, wantAdoptable: true},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got := derivativeSizeWithinBudget(testCase.width, testCase.height, policy)
			if got != testCase.wantAdoptable {
				t.Errorf("derivativeSizeWithinBudget(%d, %d) = %v, want %v",
					testCase.width, testCase.height, got, testCase.wantAdoptable)
			}
		})
	}
}

// TestThumbnailContentVersionRetiresTheOldPolicy is the real migration guard.
// The old thumbnails live at a different cache key, so a stale file can never be
// matched to a new request; those files are collected by the orphan sweep.
func TestThumbnailContentVersionRetiresTheOldPolicy(t *testing.T) {
	const (
		modifiedAtNS = 1717171717000000000
		byteSize     = 4096
	)
	newKey := derivativeCacheKey("asset-1", modifiedAtNS, byteSize, derivativeThumbnail)
	oldKey := shortDigest(derivativeCacheKeyPayload("asset-1", modifiedAtNS, byteSize, derivativeThumbnail, "1"))
	if newKey == oldKey {
		t.Error("the thumbnail cache key did not change; existing thumbnails would never be regenerated under the new policy")
	}
	if len(newKey) != derivativeCacheKeyLength {
		t.Errorf("cache key length = %d, want %d", len(newKey), derivativeCacheKeyLength)
	}
	// The preview keeps its version, so the multi-gigabyte preview cache is not
	// thrown away just because the thumbnail policy changed.
	previewKey := derivativeCacheKey("asset-1", modifiedAtNS, byteSize, derivativePreview)
	if previewKey != shortDigest(derivativeCacheKeyPayload("asset-1", modifiedAtNS, byteSize, derivativePreview, "1")) {
		t.Error("the preview cache key changed; bumping the thumbnail policy must not invalidate previews")
	}
	if newKey == previewKey {
		t.Error("thumbnail and preview share a cache key; they must not, or one invalidates the other")
	}
}

// TestPreviewPolicyKeepsLongEdgeCap documents that the preview variant is
// deliberately unchanged: the viewer fits the whole image on screen, so its long
// edge is the constrained dimension and the old rule was already correct there.
func TestPreviewPolicyKeepsLongEdgeCap(t *testing.T) {
	policy := previewSizePolicy()
	width, height := derivativeTargetSize(6000, 4000, policy)
	if width != previewMaxDimension || height != 1365 {
		t.Errorf("derivativeTargetSize(6000, 4000) = %dx%d, want 2048x1365", width, height)
	}
	if policy.shortEdge != 0 {
		t.Errorf("preview shortEdge = %d, want 0 (unconstrained)", policy.shortEdge)
	}
}

// TestThumbnailDerivativeMeetsShortEdge runs the real renderer over a synthetic
// source larger than the budget, which is the end-to-end form of the same claim
// and also covers the resize/scaler wiring.
func TestThumbnailDerivativeMeetsShortEdge(t *testing.T) {
	const sourceWidth, sourceHeight = 1500, 1000
	path := filepath.Join(t.TempDir(), "source.jpg")
	writeJPEGFixture(t, path, sourceWidth, sourceHeight)

	destination := filepath.Join(t.TempDir(), "thumb.jpg")
	rendered, err := renderJPEGDerivative(context.Background(), path, destination, thumbnailSizePolicy(), 1)
	if err != nil {
		t.Fatalf("renderJPEGDerivative: %v", err)
	}
	if rendered.Height != thumbnailShortEdge {
		t.Errorf("short edge = %d, want %d", rendered.Height, thumbnailShortEdge)
	}
	if rendered.Width != 528 {
		t.Errorf("width = %d, want 528 (shortEdge × 3/2)", rendered.Width)
	}
	// The file on disk has to agree with the reported geometry, since the row
	// is what a later adoptDerivativeFile call validates against.
	file, err := os.Open(destination)
	if err != nil {
		t.Fatalf("open thumbnail: %v", err)
	}
	defer file.Close()
	config, err := jpeg.DecodeConfig(file)
	if err != nil {
		t.Fatalf("decode thumbnail header: %v", err)
	}
	if config.Width != rendered.Width || config.Height != rendered.Height {
		t.Errorf("file is %dx%d but the render reported %dx%d", config.Width, config.Height, rendered.Width, rendered.Height)
	}
	if len(rendered.Colors) == 0 {
		t.Error("rendered thumbnail palette is empty: reconcile would requeue this asset forever")
	}
}

// TestScaleForDerivativeDoesNotAlias is the regression guard for the second
// source of thumbnail blur, and it is built around ground truth rather than a
// plausible-looking pattern.
//
// A single scaling pass reads only a small neighbourhood per output pixel, so a
// large reduction does not average over the source footprint: it samples it, and
// everything above the output Nyquist frequency folds back as moiré. The
// measurable consequence is that the output keeps far more of the source's
// variation than a true average can.
//
// High-frequency noise is the right probe, because the arithmetic is predictable:
// averaging N independent samples divides the standard deviation by sqrt(N). A
// period-2 checkerboard is NOT a valid probe — ApproxBiLinear's 2x2 sample grid
// cancels that pattern exactly, so even an aliasing implementation returns flat
// grey and the test would pass for the wrong reason (this was verified, not
// assumed).
//
// Measured on a 512x512 noise field reduced 8x:
//
//	box-average ground truth   std  9.2   (matches 74.0 / sqrt(64))
//	mipmap chain               std  9.4   RMSE 0.7 vs ground truth
//	single ApproxBiLinear pass std 37.3   RMSE 36.3 vs ground truth
//
// so the assertions below fail loudly against the old single-pass implementation.
func TestScaleForDerivativeDoesNotAlias(t *testing.T) {
	const sourceSize = 512
	const factor = 8
	source := noiseImage(sourceSize)
	target := sourceSize / factor

	truth := boxAverage(source, factor)
	scaled := scaleForDerivative(source, target, target)
	if bounds := scaled.Bounds(); bounds.Dx() != target || bounds.Dy() != target {
		t.Fatalf("scaled to %dx%d, want %dx%d", bounds.Dx(), bounds.Dy(), target, target)
	}

	truthStd := imageStdDev(truth)
	sourceStd := imageStdDev(source)
	scaledStd := imageStdDev(scaled)
	if scaledStd > truthStd*1.5 {
		t.Errorf("output std = %.1f, want close to the %.1f an %dx%d average produces (source std %.1f); "+
			"the scaler is sampling the source instead of averaging it, which aliases",
			scaledStd, truthStd, factor, factor, sourceStd)
	}
	if rmse := imageRMSE(scaled, truth); rmse > 3 {
		t.Errorf("rmse against the box-average reference = %.1f, want under 3; "+
			"the reduced image does not match what a true average produces", rmse)
	}
}

// TestScaleForDerivativeLeavesSmallSourcesUntouched pins the no-upscale rule at
// the scaler level. Returning the decoded image also avoids a same-size resample,
// which would soften an image that was already the right size.
func TestScaleForDerivativeLeavesSmallSourcesUntouched(t *testing.T) {
	source := image.NewRGBA(image.Rect(0, 0, 100, 60))
	source.Set(10, 10, color.RGBA{R: 255, A: 0xff})
	if got := scaleForDerivative(source, 200, 120); got != image.Image(source) {
		t.Error("a source smaller than the target was resampled instead of returned unchanged")
	}
	// Exactly the target size is also a pass-through.
	if got := scaleForDerivative(source, 100, 60); got != image.Image(source) {
		t.Error("a source already at the target size was resampled")
	}
	// A genuine reduction returns a new image of the requested size.
	scaled := scaleForDerivative(source, 50, 30)
	if scaled == image.Image(source) {
		t.Error("a real reduction returned the source unchanged")
	}
	if bounds := scaled.Bounds(); bounds.Dx() != 50 || bounds.Dy() != 30 {
		t.Errorf("scaled to %dx%d, want 50x30", bounds.Dx(), bounds.Dy())
	}
}

// TestScaleForDerivativeHandlesExactHalving covers the path where the mipmap
// chain lands exactly on the target and the finishing CatmullRom pass is skipped.
func TestScaleForDerivativeHandlesExactHalving(t *testing.T) {
	const sourceSize = 256
	source := noiseImage(sourceSize)
	scaled := scaleForDerivative(source, 64, 64)
	if bounds := scaled.Bounds(); bounds.Dx() != 64 || bounds.Dy() != 64 {
		t.Errorf("scaled to %dx%d, want 64x64", bounds.Dx(), bounds.Dy())
	}
	// Non-square targets must be honoured too: the halving loop is driven by both
	// axes, so a target that one axis reaches earlier must not undershoot the
	// other. 32x128 from a square source exercises the asymmetric path.
	wide := scaleForDerivative(source, 32, 128)
	if bounds := wide.Bounds(); bounds.Dx() != 32 || bounds.Dy() != 128 {
		t.Errorf("scaled to %dx%d, want 32x128", bounds.Dx(), bounds.Dy())
	}
}

// noiseImage builds a deterministic high-frequency field: an LCG keeps it
// reproducible, which matters because the aliasing assertions depend on the
// statistics of the source.
func noiseImage(size int) image.Image {
	source := image.NewRGBA(image.Rect(0, 0, size, size))
	state := uint32(12345)
	for y := range size {
		for x := range size {
			state = state*1664525 + 1013904223
			shade := uint8(state >> 24)
			source.Set(x, y, color.RGBA{R: shade, G: shade, B: shade, A: 0xff})
		}
	}
	return source
}

// boxAverage is the ground truth for an integer reduction: each output pixel is
// the plain mean of the source block it covers.
func boxAverage(source image.Image, factor int) image.Image {
	bounds := source.Bounds()
	target := image.NewRGBA(image.Rect(0, 0, bounds.Dx()/factor, bounds.Dy()/factor))
	for blockY := range target.Bounds().Dy() {
		for blockX := range target.Bounds().Dx() {
			sum, count := 0, 0
			for y := range factor {
				for x := range factor {
					r, _, _, _ := source.At(blockX*factor+x, blockY*factor+y).RGBA()
					sum += int(r >> 8)
					count++
				}
			}
			shade := uint8(sum / count)
			target.Set(blockX, blockY, color.RGBA{R: shade, G: shade, B: shade, A: 0xff})
		}
	}
	return target
}

func imageStdDev(source image.Image) float64 {
	bounds := source.Bounds()
	var sum, sumSquares, count float64
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			r, _, _, _ := source.At(x, y).RGBA()
			value := float64(r >> 8)
			sum += value
			sumSquares += value * value
			count++
		}
	}
	mean := sum / count
	return math.Sqrt(sumSquares/count - mean*mean)
}

func imageRMSE(left, right image.Image) float64 {
	bounds := left.Bounds()
	if bounds != right.Bounds() {
		return math.Inf(1)
	}
	var sum, count float64
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			r0, _, _, _ := left.At(x, y).RGBA()
			r1, _, _, _ := right.At(x, y).RGBA()
			delta := float64(r0>>8) - float64(r1>>8)
			sum += delta * delta
			count++
		}
	}
	return math.Sqrt(sum / count)
}

// TestThumbnailDerivativeDoesNotUpscaleSmallSources guards the "never enlarge"
// rule end to end, which a naive scale-to-target implementation would break.
func TestThumbnailDerivativeDoesNotUpscaleSmallSources(t *testing.T) {
	const sourceWidth, sourceHeight = 300, 200
	path := filepath.Join(t.TempDir(), "small.jpg")
	writeJPEGFixture(t, path, sourceWidth, sourceHeight)

	destination := filepath.Join(t.TempDir(), "thumb.jpg")
	rendered, err := renderJPEGDerivative(context.Background(), path, destination, thumbnailSizePolicy(), 1)
	if err != nil {
		t.Fatalf("renderJPEGDerivative: %v", err)
	}
	if rendered.Width != sourceWidth || rendered.Height != sourceHeight {
		t.Errorf("rendered %dx%d, want the untouched %dx%d source", rendered.Width, rendered.Height, sourceWidth, sourceHeight)
	}
}

func writeJPEGFixture(t *testing.T, path string, width, height int) {
	t.Helper()
	source := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			source.Set(x, y, color.RGBA{
				R: uint8((x * 7) % 256),
				G: uint8((y * 5) % 256),
				B: uint8((x + y) % 256),
				A: 0xff,
			})
		}
	}
	file, err := os.Create(path)
	if err != nil {
		t.Fatalf("create %s: %v", path, err)
	}
	if err := jpeg.Encode(file, source, &jpeg.Options{Quality: 92}); err != nil {
		_ = file.Close()
		t.Fatalf("encode %s: %v", path, err)
	}
	if err := file.Close(); err != nil {
		t.Fatalf("close %s: %v", path, err)
	}
}
