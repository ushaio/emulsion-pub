package agent_runtime

// DSH 随包载荷的首次解压。
//
// 背景：安装器如果逐个写入 DSH 运行时目录树（prune 后仍有约 1.27 万个文件），
// 几乎全部耗时都花在"每文件一次 CreateFile + 杀毒扫描"上，实测单线程复制
// 453 MB / 2.58 万文件要 65.8 s，而同样体积的大文件顺序写只要 0.1 s。
// 因此安装包只携带一个 dsh-runtime.tar（1 个文件），由应用在首次需要 DSH 时
// 解到 AppData 的 runtime-bundles 下，并用并发写把逐文件开销摊到多核。
//
// 这里的实现只依赖标准库：archive/tar 顺序解码 + 固定 worker 池并发落盘。
// 校验沿用 runtime-manifest.json（版本 / 平台 / entry / sha256），解压完成后
// 才写安装标记，这样中途失败/断电不会留下一个"看起来装好了"的半成品目录。

import (
	"archive/tar"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// dshPayloadArchiveName 是安装器随包携带的单文件载荷，放在
	// <exeDir>/resources/dsh-payload/<platform>/ 下。
	dshPayloadArchiveName = "dsh-runtime.tar"
	// dshPayloadMarkerName 与 Node 运行时的 node-runtime-install.json 同构：
	// 记录载荷指纹，命中即跳过解压。
	dshPayloadMarkerName = "dsh-payload-install.json"
	// dshPayloadWorkers 是并发落盘的 goroutine 数。逐文件写盘是纯 I/O 等待，
	// 8 个足以打满普通 SSD 的队列深度，又不会在机械盘上退化成寻道抖动。
	dshPayloadWorkers = 8
	// dshPayloadQueueDepth 是每个 worker 之前允许积压的条目数，仅用于防止
	// 解码侧跑得太快把整棵树攒进内存。
	dshPayloadQueueDepth = 4
	// dshPayloadFileMemoryBudget 限制单个文件读入内存的上限；node_modules 里
	// 最大的原生模块约 10 MB 级，超过这个值就退化成流式写（不并发）。
	dshPayloadFileMemoryBudget = 32 << 20
)

// DSHPayloadProgress 描述解压进度，字段形状与 Node 运行时的
// NodeRuntimeProgress 对齐，前端可以直接复用同一套展示。
type DSHPayloadProgress struct {
	Phase     string `json:"phase"`
	Extracted int64  `json:"extracted"`
	Total     int64  `json:"total"`
	Files     int    `json:"files"`
	FilesDone int    `json:"filesDone"`
}

type dshPayloadMarker struct {
	Version       string `json:"version"`
	Platform      string `json:"platform"`
	ArchiveSHA256 string `json:"archiveSha256"`
	InstalledAt   string `json:"installedAt"`
}

// dshPayloadEntry 是 tar 里一个需要落盘的文件。
type dshPayloadEntry struct {
	name string
	mode os.FileMode
	size int64
}

// DSHPayloadPath 返回某平台随包载荷的路径。payloadRoot 为空时按可执行文件
// 所在目录推导，与 ResolveDSHRuntimeRoot 的 exeDir 约定保持一致。
func DSHPayloadPath(payloadRoot string) string {
	return filepath.Join(payloadRoot, dshPayloadArchiveName)
}

// HasDSHPayload 判断给定目录里是否有单文件载荷（即"还没解压过"的状态）。
func HasDSHPayload(root string) bool {
	if root == "" {
		return false
	}
	info, err := os.Stat(filepath.Join(root, dshPayloadArchiveName))
	return err == nil && info.Mode().IsRegular()
}

// DefaultDSHPayloadCacheRoot 返回解压目标目录：
// <UserConfigDir>/mo-gallery-desktop/runtime-bundles/dsh-<version>/<platform>。
// 与 config.ConfigDir 的分支一致（Windows 是 %APPDATA%），但刻意不 import
// config 包，避免 agent_runtime 与 config 之间产生环形依赖。
func DefaultDSHPayloadCacheRoot() string {
	base, err := os.UserConfigDir()
	if err != nil || base == "" {
		base = os.TempDir()
	}
	return filepath.Join(base, "mo-gallery-desktop", "runtime-bundles", "dsh-"+dshVersion, dshPlatformKey())
}

// EnsureDSHPayload 确保 payloadRoot 里的单文件载荷已经解开，返回可直接作为
// DSH Root 使用的目录。已经解压过（标记与载荷指纹一致）时直接返回缓存目录，
// 不做任何 I/O 拷贝；没有载荷时返回空串与 nil，交由调用方继续用原始目录。
func EnsureDSHPayload(ctx context.Context, payloadRoot string, progress func(DSHPayloadProgress)) (string, error) {
	if !HasDSHPayload(payloadRoot) {
		return "", nil
	}
	archive := DSHPayloadPath(payloadRoot)
	digest, err := hashFile(archive)
	if err != nil {
		return "", fmt.Errorf("DSH 载荷读取失败: %w", err)
	}
	target := DefaultDSHPayloadCacheRoot()
	if installedPayloadMatches(target, digest) {
		return target, nil
	}

	// 先解到同级的临时目录，成功了再整体改名，避免留下半成品被当成可用运行时。
	parent := filepath.Dir(target)
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return "", fmt.Errorf("DSH 载荷目录创建失败: %w", err)
	}
	staging, err := os.MkdirTemp(parent, ".dsh-extract-")
	if err != nil {
		return "", fmt.Errorf("DSH 载荷临时目录创建失败: %w", err)
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.RemoveAll(staging)
		}
	}()

	if err := extractDSHPayload(ctx, archive, staging, progress); err != nil {
		return "", err
	}
	// 解压结果必须能通过 runtime-manifest.json 的自校验，否则宁可不启用。
	if err := verifyExtractedDSHPayload(staging); err != nil {
		return "", err
	}
	if err := writeDSHPayloadMarker(staging, dshPayloadMarker{
		Version:       dshVersion,
		Platform:      dshPlatformKey(),
		ArchiveSHA256: digest,
		InstalledAt:   time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		return "", err
	}

	_ = os.RemoveAll(target)
	if err := os.Rename(staging, target); err != nil {
		// 跨设备或目标被占用时退化成复制，仍然是"先完整再发布"。
		if copyErr := copyTree(staging, target); copyErr != nil {
			return "", fmt.Errorf("DSH 载荷落地失败: %w", err)
		}
	}
	cleanup = false
	return target, nil
}

// SyncDSHPayload 是给启动钩子用的薄封装：找到随包载荷就确保它已解开，返回
// 最终可用的 DSH Root。没有载荷（开发流程 / 旧安装包）时返回空串，调用方
// 忽略即可，不影响已解压目录树的解析路径。
func SyncDSHPayload(ctx context.Context, explicit string, development bool, progress func(DSHPayloadProgress)) (string, error) {
	payloadRoot := DSHPayloadRoot(explicit, development)
	if payloadRoot == "" {
		return "", nil
	}
	return EnsureDSHPayload(ctx, payloadRoot, progress)
}

// 首次解压可能同时被两处触发：启动钩子的后台预热，以及真正要拉起 DSH 时的
// 兜底解析。这里做单飞：并发调用共享同一次解压，避免两个 goroutine 同时把
// 146 MB 写到同一个目标目录。失败不缓存，下次调用可以重试。
var (
	dshPayloadMu   sync.Mutex
	dshPayloadDone bool
	dshPayloadRoot string
	dshPayloadErr  error
)

// EnsureDSHPayloadOnce 是进程内单飞的载荷准备入口，返回可用的 DSH Root。
// 没有随包载荷时返回空串。
func EnsureDSHPayloadOnce(ctx context.Context, explicit string, development bool) (string, error) {
	dshPayloadMu.Lock()
	defer dshPayloadMu.Unlock()
	if dshPayloadDone {
		return dshPayloadRoot, nil
	}
	root, err := SyncDSHPayload(ctx, explicit, development, nil)
	if err != nil {
		// 不置 done：下次调用重试（例如用户临时清理了磁盘或杀软拦了一次）。
		dshPayloadErr = err
		return "", err
	}
	dshPayloadRoot = root
	dshPayloadDone = true
	dshPayloadErr = nil
	return root, nil
}

func hashFile(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	hasher := sha256.New()
	if _, err := io.Copy(hasher, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(hasher.Sum(nil)), nil
}

func installedPayloadMatches(target, digest string) bool {
	raw, err := os.ReadFile(filepath.Join(target, dshPayloadMarkerName))
	if err != nil {
		return false
	}
	var marker dshPayloadMarker
	if err := json.Unmarshal(raw, &marker); err != nil {
		return false
	}
	if marker.Version != dshVersion || marker.Platform != dshPlatformKey() || marker.ArchiveSHA256 != digest {
		return false
	}
	return verifyExtractedDSHPayload(target) == nil
}

func writeDSHPayloadMarker(target string, marker dshPayloadMarker) error {
	encoded, err := json.MarshalIndent(marker, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(target, dshPayloadMarkerName), append(encoded, '\n'), 0o644)
}

// verifyExtractedDSHPayload 只做"能不能启动"的最低限度检查：清单存在且
// 版本/平台/entry 对得上。entry 的 sha256 由 dsh.go 的 bundledCommand 复核，
// 这里不重复读一遍 100 KB 以上的文件。
func verifyExtractedDSHPayload(root string) error {
	raw, err := os.ReadFile(filepath.Join(root, "runtime-manifest.json"))
	if err != nil {
		return fmt.Errorf("DSH 载荷缺少清单: %w", err)
	}
	var manifest struct {
		Version  string `json:"version"`
		Platform string `json:"platform"`
		Entry    string `json:"entry"`
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return errors.New("DSH 载荷清单无效")
	}
	if manifest.Version != dshVersion || manifest.Platform != dshPlatformKey() || manifest.Entry != dshEntry {
		return errors.New("DSH 载荷版本或平台不匹配")
	}
	if _, err := os.Stat(filepath.Join(root, filepath.FromSlash(dshEntry))); err != nil {
		return fmt.Errorf("DSH 载荷缺少入口: %w", err)
	}
	return nil
}

// extractDSHPayload 顺序解码 tar，把文件落盘交给固定大小的 worker 池并发完成。
// 解码是单 goroutine（tar 本身是流式的），真正的并行收益来自逐文件写盘。
func extractDSHPayload(ctx context.Context, archive, target string, progress func(DSHPayloadProgress)) error {
	file, err := os.Open(archive)
	if err != nil {
		return fmt.Errorf("DSH 载荷打开失败: %w", err)
	}
	defer file.Close()

	root, err := filepath.Abs(target)
	if err != nil {
		return err
	}

	type job struct {
		path string
		mode os.FileMode
		data []byte
	}
	jobs := make(chan job, dshPayloadWorkers*dshPayloadQueueDepth)
	var (
		wg        sync.WaitGroup
		writeErr  error
		errOnce   sync.Once
		bytesDone int64
		filesDone int64
		total     int64
	)
	report := func(phase string) {
		if progress == nil {
			return
		}
		progress(DSHPayloadProgress{
			Phase:     phase,
			Extracted: atomic.LoadInt64(&bytesDone),
			Total:     atomic.LoadInt64(&total),
			FilesDone: int(atomic.LoadInt64(&filesDone)),
		})
	}

	workers := dshPayloadWorkers
	if runtime.NumCPU() < workers {
		workers = runtime.NumCPU()
	}
	if workers < 1 {
		workers = 1
	}
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for item := range jobs {
				if err := os.MkdirAll(filepath.Dir(item.path), 0o755); err != nil {
					errOnce.Do(func() { writeErr = err })
					continue
				}
				if err := os.WriteFile(item.path, item.data, item.mode); err != nil {
					errOnce.Do(func() { writeErr = err })
					continue
				}
				atomic.AddInt64(&bytesDone, int64(len(item.data)))
				atomic.AddInt64(&filesDone, 1)
			}
		}()
	}

	reader := tar.NewReader(file)
	var dispatchErr error
	for {
		if err := ctx.Err(); err != nil {
			dispatchErr = err
			break
		}
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			dispatchErr = fmt.Errorf("DSH 载荷解码失败: %w", err)
			break
		}
		name := filepath.Clean(filepath.FromSlash(header.Name))
		if name == "." || name == "" {
			continue
		}
		// Zip Slip 防护：任何跳出目标目录的条目一律拒绝。
		destination := filepath.Join(root, name)
		if destination != root && !strings.HasPrefix(destination, root+string(os.PathSeparator)) {
			dispatchErr = fmt.Errorf("DSH 载荷含越界路径: %s", header.Name)
			break
		}
		switch header.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(destination, 0o755); err != nil {
				dispatchErr = err
				break
			}
			continue
		case tar.TypeReg:
			// 正常路径：读进内存后交给 worker，解码与落盘因此可以重叠。
		default:
			// prune 之后的载荷里不应出现符号链接/硬链接/设备节点；跳过而不是
			// 失败，避免上游打 tar 工具换了行为就整包装不上。
			continue
		}
		if header.Size > dshPayloadFileMemoryBudget {
			// 超大文件不并发，直接在当前 goroutine 顺序写，避免内存尖峰。
			out, err := os.OpenFile(destination, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
			if err != nil {
				dispatchErr = err
				break
			}
			if _, err := io.Copy(out, reader); err != nil {
				out.Close()
				dispatchErr = err
				break
			}
			out.Close()
			atomic.AddInt64(&total, header.Size)
			atomic.AddInt64(&bytesDone, header.Size)
			atomic.AddInt64(&filesDone, 1)
			continue
		}
		buffer := make([]byte, header.Size)
		if _, err := io.ReadFull(reader, buffer); err != nil {
			dispatchErr = fmt.Errorf("DSH 载荷读取失败: %w", err)
			break
		}
		atomic.AddInt64(&total, header.Size)
		jobs <- job{path: destination, mode: 0o644, data: buffer}
		report("extracting")
	}
	close(jobs)
	wg.Wait()

	if dispatchErr != nil {
		return dispatchErr
	}
	if writeErr != nil {
		return fmt.Errorf("DSH 载荷写入失败: %w", writeErr)
	}
	report("done")
	return nil
}

// copyTree 是 os.Rename 跨设备失败时的兜底，仅用于把已校验的临时目录搬到
// 目标位置；这里不追求并发，因为走这条路的概率极低。
func copyTree(source, target string) error {
	return filepath.WalkDir(source, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		relative, err := filepath.Rel(source, path)
		if err != nil {
			return err
		}
		destination := filepath.Join(target, relative)
		if entry.IsDir() {
			return os.MkdirAll(destination, 0o755)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(destination, data, 0o644)
	})
}
