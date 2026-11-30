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

// 人脸模型安装（Step 3）：把人脸插件声明（model.specs）的权重补到
// <config>/models/face/ 下。文件由应用配置目录共享，face_models 记录写在当前打开
// 的资源库里——模型换了要重新分析的是「这个库」，而文件本身是全局缓存。
//
// 不变量：
//   - 只有 sha256 与规格相符的文件才会出现在模型目录里（先落 .tmp/<file>.part，
//     校验通过后原子改名）。校验失败立刻删掉 .part，绝不加载。
//   - 下载中断保留 .part，下次带 Range 续传；服务器忽略 Range（返回 200）时从头写。
//   - 网络/HTTP 失败一律是 MODEL_DOWNLOAD_FAILED，且不碰已有文件。
const (
	// FaceModelSourceEnv 允许用自建镜像替换下载源前缀（哈希仍在下载后强制校验，
	// 所以镜像不可信也不会引入坏模型）。
	FaceModelSourceEnv = "MO_GALLERY_FACE_MODEL_SOURCE"

	faceModelsTempDirName        = ".tmp"
	faceModelsPartSuffix         = ".part"
	faceModelsDirPerm            = 0o755
	faceModelsFilePerm           = 0o644
	faceModelsProgressStepBytes  = 512 << 10
	faceModelsProgressMinSpacing = 250 * time.Millisecond
	faceModelsCopyBufferBytes    = 256 << 10
)

// 单个模型文件的状态（进度事件与快照共用）。
const (
	FaceModelFileStatePending     = "pending"
	FaceModelFileStateDownloading = "downloading"
	FaceModelFileStateVerifying   = "verifying"
	FaceModelFileStateInstalled   = "installed"
	FaceModelFileStateFailed      = "failed"
)

// 整批安装的状态。
const (
	FaceModelsStateIdle        = "idle"
	FaceModelsStateChecking    = "checking"
	FaceModelsStateDownloading = "downloading"
	FaceModelsStateReady       = "ready"
	FaceModelsStateFailed      = "failed"
)

// 模型槽位（人脸插件的 model.specs 里声明）：检测器负责找脸，识别器负责把脸
// 变成 128 维向量。人脸索引的身份取识别器——向量的可比性由它定义。
const (
	faceModelKindDetector   = "detector"
	faceModelKindRecognizer = "recognizer"
)

// errFaceModelNotInstalled 表示库里还没有识别器：不能分析，也不该静默当成零人脸。
var errFaceModelNotInstalled = errors.New("人脸识别模型尚未安装")

// faceModelsEventKind 是模型安装进度的事件类型；与其它本地库事件共用
// local-library:event 通道，靠 kind 区分。
const faceModelsEventKind = "face_models_status"

// FaceModelFileStatus 是单个模型文件的安装进度。
type FaceModelFileStatus struct {
	ID             string `json:"id"`
	File           string `json:"file"`
	State          string `json:"state"`
	InstalledBytes int64  `json:"installedBytes"`
	TotalBytes     int64  `json:"totalBytes"`
	ErrorText      string `json:"errorText,omitempty"`
}

// FaceModelsStatus 是一次安装（或最近一次安装）的整体快照，也是进度事件的载荷。
type FaceModelsStatus struct {
	State     string                `json:"state"`
	Files     []FaceModelFileStatus `json:"files"`
	ErrorCode string                `json:"errorCode,omitempty"`
	ErrorText string                `json:"errorText,omitempty"`
	UpdatedAt int64                 `json:"updatedAt"`
}

// faceModelInstaller 负责单个模型的「已存在则复用 / 否则下载并校验」。
type faceModelInstaller struct {
	modelsDir  string
	client     *http.Client
	onProgress func(FaceModelFileStatus)
}

func (inst *faceModelInstaller) tempDir() string {
	return filepath.Join(inst.modelsDir, faceModelsTempDirName)
}

func (inst *faceModelInstaller) targetPath(spec FaceInferenceModel) string {
	return filepath.Join(inst.modelsDir, spec.File)
}

func (inst *faceModelInstaller) partPath(spec FaceInferenceModel) string {
	return filepath.Join(inst.tempDir(), spec.File+faceModelsPartSuffix)
}

// sourceURL 优先用镜像前缀（企业内网），否则用插件声明的上游地址。
func (inst *faceModelInstaller) sourceURL(spec FaceInferenceModel) string {
	if prefix := strings.TrimSpace(os.Getenv(FaceModelSourceEnv)); prefix != "" {
		return strings.TrimRight(prefix, "/") + "/" + spec.File
	}
	return spec.Source
}

func (inst *faceModelInstaller) report(status FaceModelFileStatus) {
	if inst.onProgress != nil {
		inst.onProgress(status)
	}
}

// install 保证返回时 target 是一个体积与 sha256 都正确的文件。
func (inst *faceModelInstaller) install(ctx context.Context, spec FaceInferenceModel) (FaceModelFileStatus, error) {
	status := FaceModelFileStatus{
		ID:         spec.ID,
		File:       spec.File,
		State:      FaceModelFileStatePending,
		TotalBytes: spec.SizeBytes,
	}
	if err := validateFaceModelSpec(spec); err != nil {
		status.State = FaceModelFileStateFailed
		status.ErrorText = err.Error()
		inst.report(status)
		return status, err
	}
	if err := validateFaceModelTarget(inst.targetPath(spec)); err != nil {
		status.State = FaceModelFileStateFailed
		status.ErrorText = err.Error()
		inst.report(status)
		return status, err
	}
	if err := os.MkdirAll(inst.modelsDir, faceModelsDirPerm); err != nil {
		return status, inst.fail(&status, "无法创建模型目录", err)
	}
	// 已经就位的就复用：体积先筛（省掉 38MB 的哈希），再算哈希。
	present, size, err := faceModelFileState(inst.targetPath(spec), spec)
	if err != nil {
		return status, inst.fail(&status, "无法读取已有模型文件", err)
	}
	if present {
		status.State = FaceModelFileStateInstalled
		status.InstalledBytes = size
		inst.report(status)
		return status, nil
	}
	if err := os.MkdirAll(inst.tempDir(), faceModelsDirPerm); err != nil {
		return status, inst.fail(&status, "无法创建下载临时目录", err)
	}
	status.State = FaceModelFileStateDownloading
	status.InstalledBytes = faceModelPartSize(inst.partPath(spec))
	inst.report(status)
	if err := inst.download(ctx, spec, &status); err != nil {
		return status, inst.fail(&status, "", err)
	}
	status.State = FaceModelFileStateVerifying
	inst.report(status)
	digest, err := hashFileHex(inst.partPath(spec))
	if err != nil {
		return status, inst.fail(&status, "无法校验下载的模型", err)
	}
	if !strings.EqualFold(digest, spec.SHA256) {
		// 校验失败即删：留着残缺文件只会让下次续传接着产出坏文件。
		_ = os.Remove(inst.partPath(spec))
		err := faceInferenceErrorf(FaceInferenceCodeModelHashMismatch,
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
	status.State = FaceModelFileStateInstalled
	status.InstalledBytes = spec.SizeBytes
	inst.report(status)
	return status, nil
}

// fail 统一写失败状态并返回错误；cause 为用户不可读的底层错误时用 message 兜底。
func (inst *faceModelInstaller) fail(status *FaceModelFileStatus, message string, cause error) error {
	if message != "" {
		cause = fmt.Errorf("%s: %w", message, cause)
	}
	wrapped := cause
	if FaceInferenceErrorCode(cause) == "" {
		wrapped = faceInferenceErrorf(FaceInferenceCodeDownloadFailed,
			"模型 %s 安装失败: %s", status.ID, cause.Error())
	}
	status.State = FaceModelFileStateFailed
	status.ErrorText = wrapped.Error()
	inst.report(*status)
	return wrapped
}

// download 把模型写入 .tmp/<file>.part，支持断点续传。
func (inst *faceModelInstaller) download(ctx context.Context, spec FaceInferenceModel, status *FaceModelFileStatus) error {
	part := inst.partPath(spec)
	offset := faceModelPartSize(part)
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
	file, err := os.OpenFile(part, flags, faceModelsFilePerm)
	if err != nil {
		return err
	}
	written := offset
	reported := offset
	lastReport := time.Time{}
	buffer := make([]byte, faceModelsCopyBufferBytes)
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
			if written-reported >= faceModelsProgressStepBytes && time.Since(lastReport) >= faceModelsProgressMinSpacing {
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

// validateFaceModelSpec 挡住会让下载器行为不可预期的规格。
func validateFaceModelSpec(spec FaceInferenceModel) error {
	switch {
	case strings.TrimSpace(spec.ID) == "":
		return faceInferenceErrorf(FaceInferenceCodeInternal, "插件返回了没有 id 的模型规格")
	case strings.TrimSpace(spec.File) == "":
		return faceInferenceErrorf(FaceInferenceCodeInternal, "模型 %s 没有文件名", spec.ID)
	case filepath.Base(spec.File) != spec.File || spec.File == "." || spec.File == "..":
		// 文件名来自插件的声明；它必须是一个纯文件名，否则会写到模型目录之外。
		return faceInferenceErrorf(FaceInferenceCodeInternal, "模型 %s 的文件名 %q 不是纯文件名", spec.ID, spec.File)
	case spec.SizeBytes <= 0:
		return faceInferenceErrorf(FaceInferenceCodeInternal, "模型 %s 没有声明体积", spec.ID)
	case len(spec.SHA256) != sha256.Size*2:
		return faceInferenceErrorf(FaceInferenceCodeInternal, "模型 %s 的 sha256 长度不对", spec.ID)
	case !strings.HasPrefix(spec.Source, "https://") && !strings.HasPrefix(spec.Source, "http://"):
		return faceInferenceErrorf(FaceInferenceCodeInternal, "模型 %s 没有可用的下载源", spec.ID)
	}
	if _, err := hex.DecodeString(spec.SHA256); err != nil {
		return faceInferenceErrorf(FaceInferenceCodeInternal, "模型 %s 的 sha256 不是十六进制", spec.ID)
	}
	return nil
}

// validateFaceModelTarget 保证目标路径不会被同名目录占住（那样 rename 会失败，
// 或者更糟：把目录删掉）。
func validateFaceModelTarget(target string) error {
	info, err := os.Stat(target)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if !info.Mode().IsRegular() {
		return faceInferenceErrorf(FaceInferenceCodeDownloadFailed,
			"模型路径 %s 已被非普通文件占用", target)
	}
	return nil
}

// faceModelFileState 判断目标文件是否已经可用：体积不符直接判否，体积相符才算哈希。
func faceModelFileState(target string, spec FaceInferenceModel) (bool, int64, error) {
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

// faceModelPartSize 是已下载的部分字节数（不存在就是 0）。
func faceModelPartSize(path string) int64 {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return 0
	}
	return info.Size()
}

// hashFileHex 流式算 sha256，避免把 38MB 一次读进内存。
func hashFileHex(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	digest := sha256.New()
	if _, err := io.Copy(digest, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(digest.Sum(nil)), nil
}

// EnsureFaceModels 把人脸模型补齐到本地：问人脸插件该装什么 → 断点续传下载 →
// sha256 校验 → 原子改名 → 让宿主按清单再校验一遍磁盘文件 → 写 face_models 记录。
// 同一时刻只允许一次安装：并发调用会直接拿到「进行中」错误与当前进度快照。
func (m *Manager) EnsureFaceModels(ctx context.Context) (FaceModelsStatus, error) {
	return m.ensureRecognitionModels(ctx, "people")
}

func (m *Manager) ensureRecognitionModels(ctx context.Context, kind string) (FaceModelsStatus, error) {
	modelsDir := m.faceModelsDirectory()
	if modelsDir == "" {
		return m.recognitionModels(kind), faceInferenceErrorf(FaceInferenceCodeUnavailable, "人脸模型目录尚未配置")
	}
	if !m.beginRecognitionModelsInstall(kind) {
		return m.recognitionModels(kind), faceInferenceErrorf(FaceInferenceCodeUnavailable, "人脸模型安装已在进行中")
	}
	defer m.endRecognitionModelsInstall(kind)

	specs, err := m.recognitionModelSpecList(ctx, kind)
	if err != nil {
		return m.publishRecognitionModelsStatus(kind, FaceModelsStatus{
			State:     FaceModelsStateFailed,
			Files:     []FaceModelFileStatus{},
			ErrorCode: FaceInferenceErrorCode(err),
			ErrorText: err.Error(),
		}), err
	}
	status := FaceModelsStatus{State: FaceModelsStateChecking, Files: make([]FaceModelFileStatus, 0, len(specs))}
	for _, spec := range specs {
		status.Files = append(status.Files, FaceModelFileStatus{
			ID:         spec.ID,
			File:       spec.File,
			State:      FaceModelFileStatePending,
			TotalBytes: spec.SizeBytes,
		})
	}
	m.publishRecognitionModelsStatus(kind, status)

	installer := &faceModelInstaller{
		modelsDir: modelsDir,
		client:    m.faceModelsHTTPClient(),
		onProgress: func(file FaceModelFileStatus) {
			m.updateRecognitionModelsFile(kind, file)
		},
	}
	status.State = FaceModelsStateDownloading
	m.publishRecognitionModelsStatus(kind, status)
	for index, spec := range specs {
		fileStatus, err := installer.install(ctx, spec)
		status.Files[index] = fileStatus
		if err != nil {
			status.State = FaceModelsStateFailed
			status.ErrorCode = FaceInferenceErrorCode(err)
			status.ErrorText = err.Error()
			m.publishRecognitionModelsStatus(kind, status)
			return m.recognitionModels(kind), err
		}
		m.publishRecognitionModelsStatus(kind, status)
	}
	// 清单由插件声明，权威校验在宿主：VerifyFaceModels 直接量磁盘上的体积与哈希。
	verified, err := m.verifyRecognitionModels(ctx, kind)
	if err != nil {
		status.State = FaceModelsStateFailed
		status.ErrorCode = FaceInferenceErrorCode(err)
		status.ErrorText = err.Error()
		m.publishRecognitionModelsStatus(kind, status)
		return m.recognitionModels(kind), err
	}
	records := append([]FaceInferenceModel(nil), verified.Models...)
	if kind == "animals" {
		for i := range records {
			records[i].Kind = "animal-" + records[i].Kind
		}
	}
	if err := m.recordFaceModels(records); err != nil {
		status.State = FaceModelsStateFailed
		status.ErrorCode = FaceInferenceErrorCode(err)
		status.ErrorText = err.Error()
		m.publishRecognitionModelsStatus(kind, status)
		return m.recognitionModels(kind), err
	}
	status.State = FaceModelsStateReady
	status.ErrorCode = ""
	status.ErrorText = ""
	m.publishRecognitionModelsStatus(kind, status)
	return m.recognitionModels(kind), nil
}

// FaceModels 返回最近一次安装的状态快照（从未安装过时是 idle）。
func (m *Manager) FaceModels() FaceModelsStatus {
	m.faceModelsMu.Lock()
	defer m.faceModelsMu.Unlock()
	return cloneFaceModelsStatus(m.faceModels)
}

// faceModelsStatusFromVerified 把宿主校验通过的模型换算成安装快照。校验通过
// 就意味着文件已经在位，所以每个文件的已下载字节直接取完整体积。
//
// 清单为空时返回 idle：那说明这个人脸插件不提供任何模型，谎报 ready 会让界面
// 给出一个点下去必然失败的「分析照片」。
func faceModelsStatusFromVerified(models []FaceInferenceModel) FaceModelsStatus {
	if len(models) == 0 {
		return FaceModelsStatus{State: FaceModelsStateIdle, Files: []FaceModelFileStatus{}}
	}
	status := FaceModelsStatus{State: FaceModelsStateReady, Files: make([]FaceModelFileStatus, 0, len(models))}
	for _, model := range models {
		status.Files = append(status.Files, FaceModelFileStatus{
			ID:             model.ID,
			File:           model.File,
			State:          FaceModelFileStateInstalled,
			InstalledBytes: model.SizeBytes,
			TotalBytes:     model.SizeBytes,
		})
	}
	return status
}

func (m *Manager) beginFaceModelsInstall() bool {
	m.faceModelsMu.Lock()
	defer m.faceModelsMu.Unlock()
	if m.faceModelsRun {
		return false
	}
	m.faceModelsRun = true
	return true
}

func (m *Manager) endFaceModelsInstall() {
	m.faceModelsMu.Lock()
	m.faceModelsRun = false
	m.faceModelsMu.Unlock()
}

// publishFaceModelsStatus 记录快照并发进度事件（无打开的库时只记录）。
func (m *Manager) publishFaceModelsStatus(status FaceModelsStatus) FaceModelsStatus {
	status.UpdatedAt = unixMillis(time.Now())
	m.faceModelsMu.Lock()
	m.faceModels = cloneFaceModelsStatus(status)
	stored := cloneFaceModelsStatus(m.faceModels)
	m.faceModelsMu.Unlock()
	m.emitFaceModelsStatus(stored)
	return stored
}

// updateFaceModelsFile 就地更新单个文件的状态，供下载器回调。
func (m *Manager) updateFaceModelsFile(file FaceModelFileStatus) {
	m.faceModelsMu.Lock()
	for index := range m.faceModels.Files {
		if m.faceModels.Files[index].ID == file.ID {
			m.faceModels.Files[index] = file
			break
		}
	}
	status := cloneFaceModelsStatus(m.faceModels)
	m.faceModelsMu.Unlock()
	m.emitFaceModelsStatus(status)
}

func (m *Manager) faceModelsDirectory() string {
	m.faceMu.Lock()
	defer m.faceMu.Unlock()
	return m.faceModelsDir
}

// faceModelSpecList 拿「该装什么」：默认问人脸插件，测试可注入。
func (m *Manager) faceModelSpecList(ctx context.Context) ([]FaceInferenceModel, error) {
	m.faceMu.Lock()
	override := m.faceModelsSpecs
	m.faceMu.Unlock()
	if override != nil {
		return override(ctx)
	}
	return m.FaceModelSpecs(ctx)
}

func (m *Manager) faceModelsHTTPClient() *http.Client {
	m.faceMu.Lock()
	client := m.faceModelsHTTP
	m.faceMu.Unlock()
	if client != nil {
		return client
	}
	return &http.Client{Timeout: 30 * time.Minute}
}

// recordFaceModels 把已确认的模型写进当前库的 face_models 表。没有打开的库时是
// 空操作：模型文件是全局缓存，而「要重新分析的是哪个库」还不存在。
func (m *Manager) recordFaceModels(models []FaceInferenceModel) error {
	if len(models) == 0 {
		return nil
	}
	session, err := m.currentSession()
	if err != nil {
		return nil
	}
	now := time.Now()
	for _, model := range models {
		if err := session.store.upsertFaceModel(session.ctx, faceModelRecordFor(model, now)); err != nil {
			return fmt.Errorf("写入 face_models 失败: %w", err)
		}
	}
	return nil
}

func cloneFaceModelsStatus(status FaceModelsStatus) FaceModelsStatus {
	clone := status
	clone.Files = append([]FaceModelFileStatus{}, status.Files...)
	return clone
}
