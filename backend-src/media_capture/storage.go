// Package media_capture owns credential-free provenance and collision-safe files.
package media_capture

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
)

type Source struct {
	Title      string    `json:"title"`
	PageURL    string    `json:"pageUrl"`
	CapturedAt time.Time `json:"capturedAt"`
	Kind       string    `json:"kind"`
	SHA256     string    `json:"sha256"`
}

// CopyExclusive never overwrites and removes only its own incomplete file.
func CopyExclusive(ctx context.Context, source, destination string) (err error) {
	input, err := os.Open(source)
	if err != nil {
		return err
	}
	defer input.Close()
	output, err := os.OpenFile(destination, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer func() {
		closeErr := output.Close()
		if err == nil {
			err = closeErr
		}
		if err != nil {
			_ = os.Remove(destination)
		}
	}()
	buffer := make([]byte, 256<<10)
	for {
		if err = ctx.Err(); err != nil {
			return err
		}
		n, readErr := input.Read(buffer)
		if n > 0 {
			if _, err = output.Write(buffer[:n]); err != nil {
				return err
			}
		}
		if readErr == io.EOF {
			return output.Sync()
		}
		if readErr != nil {
			return readErr
		}
	}
}

func CleanPageURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return ""
	}
	u.User = nil
	u.RawQuery = "" // Short-lived tokens cannot be reliably identified by key name.
	u.Fragment = ""
	return u.String()
}

func Filename(name, hash, extension string) string {
	var b strings.Builder
	for _, r := range name {
		if unicode.IsControl(r) || strings.ContainsRune(`<>:"/\|?*`, r) {
			b.WriteByte('_')
		} else {
			b.WriteRune(r)
		}
		if b.Len() >= 100 {
			break
		}
	}
	base := strings.Trim(b.String(), " .")
	if base == "" {
		base = "素材"
	}
	return base + "-" + hash[:min(8, len(hash))] + extension
}

func HashFile(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Destination verifies the complete digest, including numbered collisions.
// Callers must still publish with no-replace semantics (O_EXCL / hard link).
func Destination(directory, name, hash string) (string, bool, error) {
	if name != filepath.Base(name) || strings.ContainsAny(name, `/\`) {
		return "", false, errors.New("素材文件名无效")
	}
	ext := filepath.Ext(name)
	base := strings.TrimSuffix(name, ext)
	for n := 0; n < 10000; n++ {
		candidate := name
		if n > 0 {
			candidate = fmt.Sprintf("%s (%d)%s", base, n, ext)
		}
		path := filepath.Join(directory, candidate)
		info, err := os.Stat(path)
		if errors.Is(err, os.ErrNotExist) {
			return path, false, nil
		}
		if err != nil {
			return "", false, err
		}
		if !info.Mode().IsRegular() {
			continue
		}
		existing, err := HashFile(path)
		if err != nil {
			return "", false, err
		}
		if existing == hash {
			return path, true, nil
		}
	}
	return "", false, errors.New("目录内同名文件过多")
}

func SaveToFolder(ctx context.Context, source, directory, name string, metadata Source) (string, bool, error) {
	info, err := os.Stat(directory)
	if err != nil || !info.IsDir() {
		return "", false, errors.New("保存目录不存在")
	}
	path, duplicate, err := Destination(directory, name, metadata.SHA256)
	if err != nil {
		return "", false, err
	}
	if duplicate {
		return path, true, nil
	}
	input, err := os.Open(source)
	if err != nil {
		return "", false, err
	}
	defer input.Close()
	temp, err := os.CreateTemp(directory, ".emulsion-capture-*")
	if err != nil {
		return "", false, err
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath)
	buffer := make([]byte, 256<<10)
	for {
		if err = ctx.Err(); err != nil {
			break
		}
		var n int
		n, err = input.Read(buffer)
		if n > 0 {
			if _, writeErr := temp.Write(buffer[:n]); writeErr != nil {
				err = writeErr
				break
			}
		}
		if err != nil {
			if err == io.EOF {
				err = nil
			}
			break
		}
	}
	if err == nil {
		err = temp.Sync()
	}
	closeErr := temp.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		return "", false, err
	}
	if err = ctx.Err(); err != nil {
		return "", false, err
	}
	path, duplicate, err = publishFile(ctx, tempPath, directory, name, metadata.SHA256, os.Link)
	if err != nil {
		return "", false, err
	}
	if duplicate {
		return path, true, nil
	}
	data, err := json.MarshalIndent(metadata, "", "  ")
	if err == nil {
		var sidecar *os.File
		sidecar, err = os.OpenFile(path+".source.json", os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err == nil {
			_, err = sidecar.Write(data)
			if err == nil {
				err = sidecar.Sync()
			}
			closeErr := sidecar.Close()
			if err == nil {
				err = closeErr
			}
		}
	}
	if err != nil {
		return path, false, fmt.Errorf("素材已保存，但来源记录失败: %w", err)
	}
	return path, false, nil
}

// Link publishes atomically and never replaces an existing file. Keep retry
// exhaustion separate from choosing the next available name: that lookup can
// succeed even though no publication has succeeded yet.
func publishFile(ctx context.Context, source, directory, name, hash string, link func(string, string) error) (string, bool, error) {
	for retries := 0; retries < 10; retries++ {
		if err := ctx.Err(); err != nil {
			return "", false, err
		}
		path, duplicate, err := Destination(directory, name, hash)
		if err != nil || duplicate {
			return path, duplicate, err
		}
		err = link(source, path)
		if err == nil {
			return path, false, nil
		}
		if !errors.Is(err, os.ErrExist) {
			// FAT/exFAT and some network shares do not support hard links.
			// Exclusive copy has the same no-overwrite and cancel guarantees.
			err = CopyExclusive(ctx, source, path)
			if err == nil {
				return path, false, nil
			}
			if !errors.Is(err, os.ErrExist) {
				return "", false, err
			}
		}
	}
	return "", false, errors.New("保存目录中的同名文件持续变化，请重试采集")
}
