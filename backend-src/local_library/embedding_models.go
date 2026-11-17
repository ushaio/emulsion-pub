package local_library

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// 向量模型安装：把 embedding 插件声明（embedding.getModelSpecs）的权重补到
// <config>/models/embedding/ 下。文件由应用配置目录共享，embedding_models 记录写在
// 当前打开的资源库里——模型换了要重新编码的是「这个库」，而文件本身是全局缓存。
//
// 不变量（与 face_models.go 完全相同）：
//   - 只有 sha256 与规格相符的文件才会出现在模型目录里（先落 .tmp/<file>.part，
//     校验通过后原子改名）。校验失败立刻删掉 .part，绝不加载。
//   - 下载中断保留 .part，下次带 Range 续传；服务器忽略 Range（返回 200）时从头写。
//   - 网络/HTTP 失败一律是 MODEL_DOWNLOAD_FAILED，且不碰已有文件。
const (
	// EmbeddingModelSourceEnv 允许用自建镜像替换下载源前缀（哈希仍在下载后强制校验，
	// 所以镜像不可信也不会引入坏模型）。
	EmbeddingModelSourceEnv = "MO_GALLERY_EMBEDDING_MODEL_SOURCE"

	embeddingModelsTempDirName        = ".tmp"
	embeddingModelsPartSuffix         = ".part"
	embeddingModelsDirPerm            = 0o755
	embeddingModelsFilePerm           = 0o644
	embeddingModelsProgressStepBytes  = 512 << 10
	embeddingModelsProgressMinSpacing = 250 * time.Millisecond
	embeddingModelsCopyBufferBytes    = 256 << 10
)

// 单个模型文件的状态（进度事件与快照共用）。
const (
	EmbeddingModelFileStatePending     = "pending"
	EmbeddingModelFileStateDownloading = "downloading"
	EmbeddingModelFileStateVerifying   = "verifying"
	EmbeddingModelFileStateInstalled   = "installed"
	EmbeddingModelFileStateFailed      = "failed"
)

// 整批安装的状态。
const (
	EmbeddingModelsStateIdle        = "idle"
	EmbeddingModelsStateChecking    = "checking"
	EmbeddingModelsStateDownloading = "downloading"
	EmbeddingModelsStateReady       = "ready"
	EmbeddingModelsStateFailed      = "failed"
	// EmbeddingModelsStatePaused 表示下载被用户主动打断（换了精度档位或换了编码后端），
	// 与 failed 不同：已下载的字节全部留在 .part 里，切回同一个档位会接着续传。
	EmbeddingModelsStatePaused = "paused"
)

// errEmbeddingModelNotInstalled 表示库里还没有编码器权重：不能编码，也不该静默当成
// 空向量。与 face 的对应变量一样，给上层流水线判断用。
var errEmbeddingModelNotInstalled = errors.New("向量模型尚未安装")

// embeddingModelsEventKind 是模型安装进度的事件类型；与其它本地库事件共用
// local-library:event 通道，靠 kind 区分。
const embeddingModelsEventKind = "embedding_models_status"

// EmbeddingModelFileStatus 是单个模型文件的安装进度。
type EmbeddingModelFileStatus struct {
	ID             string `json:"id"`
	File           string `json:"file"`
	Kind           string `json:"kind"`
	State          string `json:"state"`
	InstalledBytes int64  `json:"installedBytes"`
	TotalBytes     int64  `json:"totalBytes"`
	ErrorText      string `json:"errorText,omitempty"`
}

// EmbeddingModelsStatus 是一次安装（或最近一次安装）的整体快照，也是进度事件的载荷。
type EmbeddingModelsStatus struct {
	State     string                     `json:"state"`
	Files     []EmbeddingModelFileStatus `json:"files"`
	ErrorText string                     `json:"errorText,omitempty"`
	UpdatedAt int64                      `json:"updatedAt"`
}

// embeddingModelInstaller 负责单个模型的「已存在则复用 / 否则下载并校验」。
type embeddingModelInstaller struct {
	modelsDir  string
	client     *http.Client
	onProgress func(EmbeddingModelFileStatus)
}

func (inst *embeddingModelInstaller) tempDir() string {
	return filepath.Join(inst.modelsDir, embeddingModelsTempDirName)
}

func (inst *embeddingModelInstaller) targetPath(spec EmbeddingInferenceModel) string {
	return filepath.Join(inst.modelsDir, spec.File)
}

func (inst *embeddingModelInstaller) partPath(spec EmbeddingInferenceModel) string {
	return filepath.Join(inst.tempDir(), spec.File+embeddingModelsPartSuffix)
}

// sourceURL 优先用镜像前缀（企业内网），否则用插件声明的上游地址。
func (inst *embeddingModelInstaller) sourceURL(spec EmbeddingInferenceModel) string {
	if prefix := strings.TrimSpace(os.Getenv(EmbeddingModelSourceEnv)); prefix != "" {
		return strings.TrimRight(prefix, "/") + "/" + spec.File
	}
	return spec.Source
}

func (inst *embeddingModelInstaller) report(status EmbeddingModelFileStatus) {
	if inst.onProgress != nil {
		inst.onProgress(status)
	}
}

// install 保证返回时 target 是一个体积与 sha256 都正确的文件。
func (inst *embeddingModelInstaller) install(ctx context.Context, spec EmbeddingInferenceModel) (EmbeddingModelFileStatus, error) {
	status := EmbeddingModelFileStatus{
		ID:         spec.ID,
		File:       spec.File,
		Kind:       spec.Kind,
		State:      EmbeddingModelFileStatePending,
		TotalBytes: spec.SizeBytes,
	}
	if err := validateEmbeddingModelSpec(spec); err != nil {
		status.State = EmbeddingModelFileStateFailed
		status.ErrorText = err.Error()
		inst.report(status)
		return status, err
	}
	if err := validateEmbeddingModelTarget(inst.targetPath(spec)); err != nil {
		status.State = EmbeddingModelFileStateFailed
		status.ErrorText = err.Error()
		inst.report(status)
		return status, err
	}
	if err := os.MkdirAll(inst.modelsDir, embeddingModelsDirPerm); err != nil {
		return status, inst.fail(&status, "无法创建模型目录", err)
	}
	// 已经就位的就复用：体积先筛（省掉 174MB 的哈希），再算哈希。
	present, size, err := embeddingModelFileState(inst.targetPath(spec), spec)
	if err != nil {
		return status, inst.fail(&status, "无法读取已有模型文件", err)
	}
	if present {
		status.State = EmbeddingModelFileStateInstalled
		status.InstalledBytes = size
		inst.report(status)
		return status, nil
	}
	if err := os.MkdirAll(inst.tempDir(), embeddingModelsDirPerm); err != nil {
		return status, inst.fail(&status, "无法创建下载临时目录", err)
	}
	status.State = EmbeddingModelFileStateDownloading
	status.InstalledBytes = embeddingModelPartSize(inst.partPath(spec))
	inst.report(status)
	if err := inst.download(ctx, spec, &status); err != nil {
		return status, inst.fail(&status, "", err)
	}
	status.State = EmbeddingModelFileStateVerifying
	inst.report(status)
	digest, err := hashFileHex(inst.partPath(spec))
	if err != nil {
		return status, inst.fail(&status, "无法校验下载的模型", err)
	}
	if !strings.EqualFold(digest, spec.SHA256) {
		// 校验失败即删：留着残缺文件只会让下次续传接着产出坏文件。
		_ = os.Remove(inst.partPath(spec))
		err := embeddingInferenceErrorf(EmbeddingInferenceCodeModelHashMismatch,
			"模型 %s 的 sha256 是 %s，期望 %s", spec.ID, digest, spec.SHA256)
		return status, inst.fail(&status, "", err)
	}
	// 原子改名。Windows 上 rename 不能覆盖已存在的文件，而走到这里只可能是
	// 一个校验失败的旧文件（体积不符者会在上面被判定为需要重下），先移除它。
	if err := os.Remove(inst.targetPath(spec)); err != nil && !os.IsNotExist(err) {
		return status, inst.fail(&status, "无法替换旧模型文件", err)
	}
	if err := os.Rename(inst.partPath(spec), inst.targetPath(spec)); err != nil {
		return status, inst.fail(&status, "无法就位模型文件", err)
	}
	status.State = EmbeddingModelFileStateInstalled
	status.InstalledBytes = spec.SizeBytes
	inst.report(status)
	return status, nil
}

// fail 统一写失败状态并返回错误；cause 为用户不可读的底层错误时用 message 兜底。
func (inst *embeddingModelInstaller) fail(status *EmbeddingModelFileStatus, message string, cause error) error {
	if message != "" {
		cause = fmt.Errorf("%s: %w", message, cause)
	}
	wrapped := cause
	if EmbeddingInferenceErrorCode(cause) == "" {
		wrapped = embeddingInferenceErrorf(EmbeddingInferenceCodeDownloadFailed,
			"模型 %s 安装失败: %s", status.ID, cause.Error())
	}
	status.State = EmbeddingModelFileStateFailed
	status.ErrorText = wrapped.Error()
	inst.report(*status)
	return wrapped
}

// download 把模型写入 .tmp/<file>.part，支持断点续传。
func (inst *embeddingModelInstaller) download(ctx context.Context, spec EmbeddingInferenceModel, status *EmbeddingModelFileStatus) error {
	part := inst.partPath(spec)
	offset := embeddingModelPartSize(part)
	if offset > spec.SizeBytes {
		// 残缺或来自另一版本的临时文件：从头来。
		if err := os.Remove(part); err != nil && !os.IsNotExist(err) {
			return err
		}
		offset = 0
	}
	source := inst.sourceURL(spec)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, source, nil)
	if err != nil {
		return err
	}
	request.Header.Set("User-Agent", "emulsion-desktop")
	if offset > 0 {
		request.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	response, err := inst.client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case http.StatusPartialContent:
		// 续传：文件已存在的部分与新字节拼起来。
	case http.StatusOK:
		// 服务器忽略了 Range：从头写，避免旧字节与新字节混在一起。
		offset = 0
	case http.StatusRequestedRangeNotSatisfiable:
		if offset == spec.SizeBytes {
			// 全部字节已在 .part 里，交给调用方校验。
			status.InstalledBytes = offset
			inst.report(*status)
			return nil
		}
		return fmt.Errorf("下载 %s 时服务器返回 416（已有 %d 字节，期望 %d）", source, offset, spec.SizeBytes)
	default:
		return fmt.Errorf("下载 %s 时服务器返回 %s", source, response.Status)
	}
	flags := os.O_WRONLY | os.O_CREATE
	if offset > 0 {
		flags |= os.O_APPEND
	} else {
		flags |= os.O_TRUNC
	}
	file, err := os.OpenFile(part, flags, embeddingModelsFilePerm)
	if err != nil {
		return err
	}
	written := offset
	reported := offset
	lastReport := time.Time{}
	buffer := make([]byte, embeddingModelsCopyBufferBytes)
	for {
		read, readErr := response.Body.Read(buffer)
		if read > 0 {
			if _, err := file.Write(buffer[:read]); err != nil {
				file.Close()
				return err
			}
			written += int64(read)
			if written > spec.SizeBytes {
				file.Close()
				return fmt.Errorf("下载 %s 超出声明体积 %d", source, spec.SizeBytes)
			}
			status.InstalledBytes = written
			if written-reported >= embeddingModelsProgressStepBytes && time.Since(lastReport) >= embeddingModelsProgressMinSpacing {
				inst.report(*status)
				reported = written
				lastReport = time.Now()
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			file.Close()
			return readErr
		}
	}
	if err := file.Close(); err != nil {
		return err
	}
	status.InstalledBytes = written
	inst.report(*status)
	if written != spec.SizeBytes {
		// 连接在到齐之前断掉：保留 .part 供下次续传，并明确报「不完整」。
		return fmt.Errorf("下载 %s 不完整：得到 %d 字节，期望 %d", source, written, spec.SizeBytes)
	}
	return nil
}

// validateEmbeddingModelSpec 挡住会让下载器行为不可预期的规格。它与
// storage_plugins.validateEmbeddingModelSpec 是同一组约束的宿主侧版本：声明已经在
// 握手时校验过一次，这里再挡一次是因为安装规格也可能来自测试注入或数据库重建。
func validateEmbeddingModelSpec(spec EmbeddingInferenceModel) error {
	switch {
	case strings.TrimSpace(spec.ID) == "":
		return embeddingInferenceErrorf(EmbeddingInferenceCodeInternal, "插件返回了没有 id 的模型规格")
	case strings.TrimSpace(spec.File) == "":
		return embeddingInferenceErrorf(EmbeddingInferenceCodeInternal, "模型 %s 没有文件名", spec.ID)
	case filepath.Base(spec.File) != spec.File || spec.File == "." || spec.File == "..":
		// 文件名来自插件的声明；它必须是一个纯文件名，否则会写到模型目录之外。
		return embeddingInferenceErrorf(EmbeddingInferenceCodeInternal, "模型 %s 的文件名 %q 不是纯文件名", spec.ID, spec.File)
	case spec.SizeBytes <= 0:
		return embeddingInferenceErrorf(EmbeddingInferenceCodeInternal, "模型 %s 没有声明体积", spec.ID)
	case len(spec.SHA256) != sha256.Size*2:
		return embeddingInferenceErrorf(EmbeddingInferenceCodeInternal, "模型 %s 的 sha256 长度不对", spec.ID)
	case !strings.HasPrefix(spec.Source, "https://") && !strings.HasPrefix(spec.Source, "http://"):
		return embeddingInferenceErrorf(EmbeddingInferenceCodeInternal, "模型 %s 没有可用的下载源", spec.ID)
	}
	if _, err := hex.DecodeString(spec.SHA256); err != nil {
		return embeddingInferenceErrorf(EmbeddingInferenceCodeInternal, "模型 %s 的 sha256 不是十六进制", spec.ID)
	}
	return nil
}

// validateEmbeddingModelTarget 保证目标路径不会被同名目录占住（那样 rename 会失败，
// 或者更糟：把目录删掉）。
func validateEmbeddingModelTarget(target string) error {
	info, err := os.Stat(target)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if !info.Mode().IsRegular() {
		return embeddingInferenceErrorf(EmbeddingInferenceCodeDownloadFailed,
			"模型路径 %s 已被非普通文件占用", target)
	}
	return nil
}

// embeddingModelFileState 判断目标文件是否已经可用：体积不符直接判否，体积相符才算哈希。
func embeddingModelFileState(target string, spec EmbeddingInferenceModel) (bool, int64, error) {
	info, err := os.Stat(target)
	if err != nil {
		if os.IsNotExist(err) {
			return false, 0, nil
		}
		return false, 0, err
	}
	if !info.Mode().IsRegular() || info.Size() != spec.SizeBytes {
		return false, info.Size(), nil
	}
	digest, err := hashFileHex(target)
	if err != nil {
		return false, info.Size(), err
	}
	return strings.EqualFold(digest, spec.SHA256), info.Size(), nil
}

// embeddingModelPartSize 是已下载的部分字节数（不存在就是 0）。
func embeddingModelPartSize(path string) int64 {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return 0
	}
	return info.Size()
}

// EnsureEmbeddingModels 把向量模型补齐到本地：问 embedding 插件该装什么 → 断点续传
// 下载 → sha256 校验 → 原子改名 → 让宿主按清单再校验一遍磁盘文件 → 写 embedding_models
// 记录。同一时刻只允许一次安装：并发调用会直接拿到「进行中」错误与当前进度快照。
func (m *Manager) EnsureEmbeddingModels(ctx context.Context) (EmbeddingModelsStatus, error) {
	modelsDir := m.embeddingModelsDirectory()
	if modelsDir == "" {
		return m.EmbeddingModels(), embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "向量模型目录尚未配置")
	}
	if !m.beginEmbeddingModelsInstall() {
		return m.EmbeddingModels(), embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "向量模型安装已在进行中")
	}
	defer m.endEmbeddingModelsInstall()

	// 这一轮安装的中断开关：换档位/换后端时 PauseEmbeddingModelsInstall 会 cancel 它，
	// 正在跑的 HTTP 请求立刻断开，而不是把旧档剩下的文件一路下完。
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	m.beginEmbeddingModelsCancel(cancel)
	defer m.clearEmbeddingModelsCancel()

	specs, err := m.embeddingModelSpecList(runCtx)
	if err != nil {
		return m.publishEmbeddingModelsStatus(EmbeddingModelsStatus{
			State:     EmbeddingModelsStateFailed,
			Files:     []EmbeddingModelFileStatus{},
			ErrorText: err.Error(),
		}), err
	}
	// 初始清单也带上 .part 的字节数：上一轮被暂停/被关应用留下的进度必须看得见，
	// 否则界面会把「已经下了 900 MB」显示成 0，而 install 其实是从那儿续传的。
	status := EmbeddingModelsStatus{State: EmbeddingModelsStateChecking, Files: embeddingModelFileStatuses(specs, modelsDir)}
	m.publishEmbeddingModelsStatus(status)

	installer := &embeddingModelInstaller{
		modelsDir: modelsDir,
		client:    m.embeddingModelsHTTPClient(),
		onProgress: func(file EmbeddingModelFileStatus) {
			m.updateEmbeddingModelsFile(file)
		},
	}
	status.State = EmbeddingModelsStateDownloading
	m.publishEmbeddingModelsStatus(status)
	for index, spec := range specs {
		// 两个检查点：进文件前（还没开始下就已被叫停）和 install 返回错误后（下载中途被
		// 叫停，错误是 context.Canceled —— 那不是失败，是用户换了档位）。
		if reason := m.takeEmbeddingModelsPause(); reason != "" {
			return m.publishEmbeddingModelsPaused(status, specs, modelsDir, reason),
				embeddingInferenceErrorf(EmbeddingInferenceCodeModelsPaused, "%s", reason)
		}
		fileStatus, err := installer.install(runCtx, spec)
		status.Files[index] = fileStatus
		if err != nil {
			if reason := m.takeEmbeddingModelsPause(); reason != "" {
				return m.publishEmbeddingModelsPaused(status, specs, modelsDir, reason),
					embeddingInferenceErrorf(EmbeddingInferenceCodeModelsPaused, "%s", reason)
			}
			status.State = EmbeddingModelsStateFailed
			status.ErrorText = err.Error()
			m.publishEmbeddingModelsStatus(status)
			return m.EmbeddingModels(), err
		}
		m.publishEmbeddingModelsStatus(status)
	}
	// 清单由插件声明，权威校验在宿主：VerifyEmbeddingModels 直接量磁盘上的体积与哈希。
	verified, err := m.VerifyEmbeddingModels(runCtx)
	if err != nil {
		// 暂停也可能正好落在这之后：最后一个文件刚装完，用户就换了档位，于是这里的校验
		// 拿的是**新档**的声明。用新档的清单去量旧档文件必然 MODEL_MISSING，若不先认暂停，
		// 一次换档就会被记成「安装失败」——正是这个缺陷原本的症状。
		if reason := m.takeEmbeddingModelsPause(); reason != "" {
			return m.publishEmbeddingModelsPaused(status, specs, modelsDir, reason),
				embeddingInferenceErrorf(EmbeddingInferenceCodeModelsPaused, "%s", reason)
		}
		status.State = EmbeddingModelsStateFailed
		status.ErrorText = err.Error()
		m.publishEmbeddingModelsStatus(status)
		return m.EmbeddingModels(), err
	}
	if err := m.recordEmbeddingModels(verified.Models); err != nil {
		status.State = EmbeddingModelsStateFailed
		status.ErrorText = err.Error()
		m.publishEmbeddingModelsStatus(status)
		return m.EmbeddingModels(), err
	}
	status.State = EmbeddingModelsStateReady
	status.ErrorText = ""
	m.publishEmbeddingModelsStatus(status)
	return m.EmbeddingModels(), nil
}

// EmbeddingModels 返回最近一次安装的状态快照（从未安装过时是 idle）。
func (m *Manager) EmbeddingModels() EmbeddingModelsStatus {
	m.embeddingModelsMu.Lock()
	defer m.embeddingModelsMu.Unlock()
	return cloneEmbeddingModelsStatus(m.embeddingModels)
}

// embeddingModelsStatusFromVerified 把宿主校验通过的模型换算成安装快照。校验通过
// 就意味着文件已经在位，所以每个文件的已下载字节直接取完整体积。
//
// 清单为空时返回 idle：那说明这个 embedding 插件不提供任何模型，谎报 ready 会让界面
// 给出一个点下去必然失败的「编码」入口。
func embeddingModelsStatusFromVerified(models []EmbeddingInferenceModel) EmbeddingModelsStatus {
	if len(models) == 0 {
		return EmbeddingModelsStatus{State: EmbeddingModelsStateIdle, Files: []EmbeddingModelFileStatus{}}
	}
	status := EmbeddingModelsStatus{State: EmbeddingModelsStateReady, Files: make([]EmbeddingModelFileStatus, 0, len(models))}
	for _, model := range models {
		status.Files = append(status.Files, EmbeddingModelFileStatus{
			ID:             model.ID,
			File:           model.File,
			Kind:           model.Kind,
			State:          EmbeddingModelFileStateInstalled,
			InstalledBytes: model.SizeBytes,
			TotalBytes:     model.SizeBytes,
		})
	}
	return status
}

func (m *Manager) beginEmbeddingModelsInstall() bool {
	m.embeddingModelsMu.Lock()
	defer m.embeddingModelsMu.Unlock()
	if m.embeddingModelsRun {
		return false
	}
	m.embeddingModelsRun = true
	return true
}

func (m *Manager) endEmbeddingModelsInstall() {
	m.embeddingModelsMu.Lock()
	m.embeddingModelsRun = false
	m.embeddingModelsMu.Unlock()
}

// beginEmbeddingModelsCancel 登记这一轮安装的中断开关。安装是单飞的，所以同一时刻
// 至多一个；被 PauseEmbeddingModelsInstall 叫停后 reason 留在 embeddingModelsPause
// 里，由下载循环取走。
func (m *Manager) beginEmbeddingModelsCancel(cancel context.CancelFunc) {
	m.embeddingModelsMu.Lock()
	m.embeddingModelsCancel = cancel
	m.embeddingModelsPause = ""
	m.embeddingModelsMu.Unlock()
}

func (m *Manager) clearEmbeddingModelsCancel() {
	m.embeddingModelsMu.Lock()
	m.embeddingModelsCancel = nil
	m.embeddingModelsPause = ""
	m.embeddingModelsMu.Unlock()
}

// PauseEmbeddingModelsInstall 打断正在进行的下载，并记下原因。被打断的 .part 全部保留，
// 切回同一个档位时 install 会带 Range 续传；不同档位各有自己的 .part 文件名，互不覆盖。
//
// 没有正在进行的安装时是空操作：那说明没有东西可暂停，不该凭空留下一条「已暂停」状态。
// 原因取第一次为准，后面的调用不会把「档位已切到 fp32」改写成启动时的通用文案。
func (m *Manager) PauseEmbeddingModelsInstall(reason string) {
	m.embeddingModelsMu.Lock()
	cancel := m.embeddingModelsCancel
	if cancel != nil && m.embeddingModelsPause == "" {
		m.embeddingModelsPause = strings.TrimSpace(reason)
	}
	m.embeddingModelsMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// takeEmbeddingModelsPause 取走（并清空）中断原因；空字符串表示这一轮不是被叫停的。
func (m *Manager) takeEmbeddingModelsPause() string {
	m.embeddingModelsMu.Lock()
	defer m.embeddingModelsMu.Unlock()
	reason := m.embeddingModelsPause
	m.embeddingModelsPause = ""
	return reason
}

// publishEmbeddingModelsPaused 把快照改成「已暂停」：已装好的行保留 installed，其余退回
// pending 并带上 .part 的真实字节数。界面据此显示「已下载 900 MB / 1.08 GB」而不是一句
// 失败——这些字节确实还在磁盘上，切回该档位就能接着用。
func (m *Manager) publishEmbeddingModelsPaused(status EmbeddingModelsStatus, specs []EmbeddingInferenceModel, modelsDir, reason string) EmbeddingModelsStatus {
	status.State = EmbeddingModelsStatePaused
	status.ErrorText = reason
	status.Files = embeddingModelPausedFiles(status.Files, specs, modelsDir)
	return m.publishEmbeddingModelsStatus(status)
}

// embeddingModelPausedFiles 把快照里的文件行改写成暂停态：已经装好（installed）的行原样
// 保留——它们的 .part 早就改名成目标文件了，从磁盘上找不回「已完成」这个事实；其余行退回
// pending 并带上 .part 的真实字节数。
func embeddingModelPausedFiles(current []EmbeddingModelFileStatus, specs []EmbeddingInferenceModel, modelsDir string) []EmbeddingModelFileStatus {
	installed := make(map[string]bool, len(current))
	for _, file := range current {
		if file.State == EmbeddingModelFileStateInstalled {
			installed[file.ID] = true
		}
	}
	files := embeddingModelFileStatuses(specs, modelsDir)
	for index := range files {
		if installed[files[index].ID] {
			files[index].State = EmbeddingModelFileStateInstalled
			files[index].InstalledBytes = files[index].TotalBytes
		}
	}
	return files
}

// embeddingModelFileStatuses 是「还没开始下载」时的文件清单，未装好的文件带上已有
// .part 的字节数。两种场合都用它：新一轮安装的初始快照（续传进度可见），以及暂停时
// 的快照（把下载中/失败的行退回 pending）。
func embeddingModelFileStatuses(specs []EmbeddingInferenceModel, modelsDir string) []EmbeddingModelFileStatus {
	files := make([]EmbeddingModelFileStatus, 0, len(specs))
	for _, spec := range specs {
		files = append(files, EmbeddingModelFileStatus{
			ID:             spec.ID,
			File:           spec.File,
			Kind:           spec.Kind,
			State:          EmbeddingModelFileStatePending,
			InstalledBytes: embeddingModelPartBytes(modelsDir, spec),
			TotalBytes:     spec.SizeBytes,
		})
	}
	return files
}

// embeddingModelPartBytes 是 .part 已有字节数，封顶在声明体积：.part 比声明还大只可能
// 是声明变了（换档位后残留），进度条不能因此超过 100%。
func embeddingModelPartBytes(modelsDir string, spec EmbeddingInferenceModel) int64 {
	size := embeddingModelPartSize(filepath.Join(modelsDir, embeddingModelsTempDirName, spec.File+embeddingModelsPartSuffix))
	if size > spec.SizeBytes {
		return spec.SizeBytes
	}
	return size
}

// publishEmbeddingModelsStatus 记录快照并发进度事件（无打开的库时只记录）。
func (m *Manager) publishEmbeddingModelsStatus(status EmbeddingModelsStatus) EmbeddingModelsStatus {
	status.UpdatedAt = unixMillis(time.Now())
	m.embeddingModelsMu.Lock()
	m.embeddingModels = cloneEmbeddingModelsStatus(status)
	stored := cloneEmbeddingModelsStatus(m.embeddingModels)
	m.embeddingModelsMu.Unlock()
	m.emitEmbeddingModelsStatus(stored)
	return stored
}

// updateEmbeddingModelsFile 就地更新单个文件的状态，供下载器回调。
func (m *Manager) updateEmbeddingModelsFile(file EmbeddingModelFileStatus) {
	m.embeddingModelsMu.Lock()
	for index := range m.embeddingModels.Files {
		if m.embeddingModels.Files[index].ID == file.ID {
			m.embeddingModels.Files[index] = file
			break
		}
	}
	status := cloneEmbeddingModelsStatus(m.embeddingModels)
	m.embeddingModelsMu.Unlock()
	m.emitEmbeddingModelsStatus(status)
}

func (m *Manager) embeddingModelsDirectory() string {
	m.embeddingMu.Lock()
	defer m.embeddingMu.Unlock()
	return m.embeddingModelsDir
}

// embeddingModelSpecList 拿「该装什么」：默认问 embedding 插件，测试可注入。
func (m *Manager) embeddingModelSpecList(ctx context.Context) ([]EmbeddingInferenceModel, error) {
	m.embeddingMu.Lock()
	override := m.embeddingModelsSpecs
	m.embeddingMu.Unlock()
	if override != nil {
		return override(ctx)
	}
	return m.EmbeddingModelSpecs(ctx)
}

func (m *Manager) embeddingModelsHTTPClient() *http.Client {
	m.embeddingMu.Lock()
	client := m.embeddingModelsHTTP
	m.embeddingMu.Unlock()
	if client != nil {
		return client
	}
	return &http.Client{Timeout: 30 * time.Minute}
}

// recordEmbeddingModels 把已确认的模型写进当前库的 embedding_models 表。没有打开的库
// 时是空操作：模型文件是全局缓存，而「要重新编码的是哪个库」还不存在。
func (m *Manager) recordEmbeddingModels(models []EmbeddingInferenceModel) error {
	if len(models) == 0 {
		return nil
	}
	session, err := m.currentSession()
	if err != nil {
		return nil
	}
	now := time.Now()
	for _, model := range models {
		if err := session.store.upsertEmbeddingModel(session.ctx, embeddingModelRecordFor(model, now)); err != nil {
			return fmt.Errorf("写入 embedding_models 失败: %w", err)
		}
	}
	return nil
}

func cloneEmbeddingModelsStatus(status EmbeddingModelsStatus) EmbeddingModelsStatus {
	clone := status
	clone.Files = append([]EmbeddingModelFileStatus{}, status.Files...)
	return clone
}
