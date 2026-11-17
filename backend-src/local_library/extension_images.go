package local_library

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"io"
	"math"
	"net/url"
	"os"
	"path/filepath"
)

type extensionImageSource struct {
	ID, RelativePath, FileName string
	ByteSize, ModifiedAtNS     int64
	Width, Height              int
	ThumbnailKey               string
}

func (s extensionImageSource) version() string {
	return fmt.Sprintf("gray-area32-v1:%d:%d:%s", s.ModifiedAtNS, s.ByteSize, s.ThumbnailKey)
}
func (s extensionImageSource) dto(library LibraryID) LibraryExtensionAsset {
	return LibraryExtensionAsset{ID: s.ID, FileName: s.FileName, RelativePath: s.RelativePath, ByteSize: s.ByteSize, Width: s.Width, Height: s.Height, ThumbnailURL: "/__local-library/thumbnail/" + url.PathEscape(s.ID) + "?library=" + url.QueryEscape(string(library)) + "&v=" + url.QueryEscape(s.ThumbnailKey)}
}
func (s *store) extensionImages(ctx context.Context) ([]extensionImageSource, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id,relative_path,file_name,byte_size,modified_at_ns,width,height FROM assets WHERE `+imageExtensionPredicate("extension")+` AND availability='active' ORDER BY id LIMIT ?`, maxExtensionImages+1)
	if err != nil {
		return nil, err
	}
	items := []extensionImageSource{}
	for rows.Next() {
		var item extensionImageSource
		if err = rows.Scan(&item.ID, &item.RelativePath, &item.FileName, &item.ByteSize, &item.ModifiedAtNS, &item.Width, &item.Height); err != nil {
			rows.Close()
			return nil, err
		}
		items = append(items, item)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	if len(items) > maxExtensionImages {
		return nil, fmt.Errorf("library extension image budget exceeded (%d); no partial results produced", maxExtensionImages)
	}
	for i := range items {
		record, e := s.derivativeRecord(ctx, AssetID(items[i].ID), derivativeThumbnail)
		if e != nil || record.Status != "ready" || record.CacheKey != derivativeCacheKey(AssetID(items[i].ID), items[i].ModifiedAtNS, items[i].ByteSize, derivativeThumbnail) {
			continue // Kept in the input count and visibly skipped by the worker.
		}
		items[i].ThumbnailKey = record.CacheKey
	}
	return items, nil
}
func extensionPixels(session *librarySession, source extensionImageSource) ([]byte, error) {
	if source.ThumbnailKey == "" {
		return nil, errors.New("current thumbnail not ready")
	}
	if active, err := extensionSourceCurrent(session, source); err != nil || !active {
		return nil, errors.New("image source changed or unavailable")
	}
	// Only a host-produced, bounded thumbnail is decoded; original paths never cross RPC.
	path := derivativePath(session.root, AssetID(source.ID), derivativeThumbnail, source.ThumbnailKey)
	file, err := openVerifiedWithinInternalDirectory(internalPath(session.root, derivativeDirectory(derivativeThumbnail)), path)
	if err != nil {
		return nil, errors.New("thumbnail unavailable")
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > 8*1024*1024 {
		return nil, errors.New("thumbnail size exceeded")
	}
	config, _, err := image.DecodeConfig(file)
	if err != nil || config.Width < 1 || config.Height < 1 || config.Width > 2048 || config.Height > 2048 {
		return nil, errors.New("thumbnail dimensions invalid")
	}
	if _, err = file.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	decoded, _, err := image.Decode(file)
	if err != nil {
		return nil, errors.New("thumbnail decode failed")
	}
	return normalizedGrayPixels(decoded), nil
}

// Inactive results are filtered; modified active inputs invalidate the task.
func extensionSourceCurrent(session *librarySession, source extensionImageSource) (bool, error) {
	var size, modified int64
	var relative string
	err := session.store.db.QueryRowContext(session.ctx, `SELECT byte_size,modified_at_ns,relative_path FROM assets WHERE id=? AND `+imageExtensionPredicate("extension")+` AND availability='active'`, source.ID).Scan(&size, &modified, &relative)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if size != source.ByteSize || modified != source.ModifiedAtNS || relative != source.RelativePath {
		return false, errors.New("results are stale; refresh this extension task")
	}
	path, err := resolveWithinRoot(session.root, relative)
	if err != nil {
		return false, err
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() != size || info.ModTime().UnixNano() != modified {
		return false, errors.New("results are stale; source file changed or unavailable")
	}
	return true, nil
}

// Area integration is a low-pass resize, not nearest-neighbour sampling. Generic
// image preprocessing only: all feature extraction and grouping lives in plugins.
func normalizedGrayPixels(source image.Image) []byte {
	bounds := source.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	result := make([]byte, 32*32)
	if w == 0 || h == 0 {
		return result
	}
	for y := 0; y < 32; y++ {
		for x := 0; x < 32; x++ {
			x0, x1 := float64(x*w)/32, float64((x+1)*w)/32
			y0, y1 := float64(y*h)/32, float64((y+1)*h)/32
			sum, area := 0.0, 0.0
			for sy := int(math.Floor(y0)); sy < int(math.Ceil(y1)); sy++ {
				for sx := int(math.Floor(x0)); sx < int(math.Ceil(x1)); sx++ {
					weight := (math.Min(x1, float64(sx+1)) - math.Max(x0, float64(sx))) * (math.Min(y1, float64(sy+1)) - math.Max(y0, float64(sy)))
					r, g, b, a := source.At(bounds.Min.X+sx, bounds.Min.Y+sy).RGBA()
					// Composite premultiplied color over white for consistent transparency.
					gray := (0.299*float64(r) + 0.587*float64(g) + 0.114*float64(b) + float64(65535-a)) / 257
					sum += gray * weight
					area += weight
				}
			}
			result[y*32+x] = byte(math.Round(sum / area))
		}
	}
	return result
}

type extensionCacheEntry struct {
	SourceVersion string          `json:"sourceVersion"`
	Value         json.RawMessage `json:"value"`
}

func extensionCachePath(session *librarySession, id, version string) string {
	digest := sha256.Sum256([]byte(id + "\x00" + version + "\x00" + string(session.manifest.LibraryID)))
	return internalPath(session.root, "extension-cache", hex.EncodeToString(digest[:])+".json")
}
func loadExtensionCache(session *librarySession, id, version string) map[string]extensionCacheEntry {
	result := map[string]extensionCacheEntry{}
	file, err := os.Open(extensionCachePath(session, id, version))
	if err != nil {
		return result
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, 8*1024*1024+1))
	if err != nil || len(data) > 8*1024*1024 {
		return result
	}
	if json.Unmarshal(data, &result) != nil || len(result) > maxExtensionImages {
		return map[string]extensionCacheEntry{}
	}
	for key, value := range result {
		if len(value.Value) > 256 {
			delete(result, key)
		}
	}
	return result
}
func saveExtensionCache(session *librarySession, id, version string, cache map[string]extensionCacheEntry) error {
	data, err := json.Marshal(cache)
	if err != nil {
		return err
	}
	if len(data) > 8*1024*1024 {
		return errors.New("extension cache budget exceeded")
	}
	path := extensionCachePath(session, id, version)
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".cache-*")
	if err != nil {
		return err
	}
	name := file.Name()
	defer os.Remove(name)
	if _, err = file.Write(data); err != nil {
		file.Close()
		return err
	}
	if err = file.Close(); err != nil {
		return err
	}
	return os.Rename(name, path)
}
