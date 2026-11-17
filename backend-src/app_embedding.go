package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"mo-gallery-desktop/config"
	local_library "mo-gallery-desktop/local_library"
	"mo-gallery-desktop/storage_plugins"
)

// ─── Local Library · Embedding（语义向量）────────────
//
// 与 app_people.go 同样的理由单独成文件：Wails 生成的 bindings 按方法名导出，方法写在
// 哪个文件里不影响结果，但把「语义向量」的接口集中在一处，能避免与正在改 app.go /
// app_local_library.go 的其他改动互相污染 hunk。
//
// 本轮除了「模型」这一半（插件域校验、宿主启动路径与模型下载/校验），还接上了设计
// 文档 §4.2 / §4.6 / §4.7 的宿主侧那一半：向量库与全库批处理索引。检索（KNN 与
// FTS5 混合排序）仍不在本轮，所以这里没有查询入口——设置页需要的是「装没装、
// 能不能起来、模型齐不齐、编到哪一步了」，都能只读地问出来。

// ── 模型 ─────────────────────────────────────────────

// GetLocalEmbeddingModels 返回模型状态快照；不触发下载，设置页轮询得起。
func (a *App) GetLocalEmbeddingModels() local_library.EmbeddingModelsStatus {
	return a.LocalLibrary.EmbeddingModels()
}

// EnsureLocalEmbeddingModels 触发下载/校验，进度通过 embedding_models_status 事件回报。
// 模型清单由插件声明（`embedding.getModelSpecs`），宿主只负责传输与 sha256 校验。
func (a *App) EnsureLocalEmbeddingModels() (local_library.EmbeddingModelsStatus, error) {
	return a.LocalLibrary.EnsureEmbeddingModels(context.Background())
}

func (a *App) GetLocalEmbeddingModelSpecs() ([]local_library.EmbeddingInferenceModel, error) {
	return a.LocalLibrary.EmbeddingModelSpecs(context.Background())
}

func (a *App) VerifyLocalEmbeddingModels() (local_library.EmbeddingInferenceModels, error) {
	return a.LocalLibrary.VerifyEmbeddingModels(context.Background())
}

// GetLocalEmbeddingInferenceHealth 探活 embedding 插件，用于设置页显示推理服务状态。
// 它会真的把插件进程拉起来（分词器就绪后还要建 ONNX 会话），所以只在设置页按需调用。
func (a *App) GetLocalEmbeddingInferenceHealth() (local_library.EmbeddingInferenceHealth, error) {
	return a.LocalLibrary.EmbeddingInferenceHealth(context.Background())
}

// ── 索引（全库批处理）────────────────────────────────

// StartLocalEmbeddingIndex 启动一轮向量批处理，进度经 embedding_index_status 事件
// 回报。TextOnly 为真时只编标题 / 文件名 / 备注，完全不读图像；图像路径每张约
// 4.4 s（50×50 网格，设计文档 §5.5），所以它必须由用户显式发起，绝不会挂在扫描之后
// 自动开跑。重复调用是幂等的（已经在跑时只返回当前快照）。
func (a *App) StartLocalEmbeddingIndex(scope local_library.EmbeddingIndexScope) (local_library.EmbeddingIndexStatus, error) {
	return a.LocalLibrary.StartEmbeddingIndex(scope)
}

// GetLocalEmbeddingIndexStatus 返回当前索引进度快照，并附上库里**真实存在**的向量空间
// （Spaces / Stored）。资源库底部的状态栏与「语义排序」的可用性判定都读这一个方法：
// 进度快照是进程内一次运行的，重开 app 之后全归零，而 Spaces 每次现读库文件，所以
// 「这个库编过没有」不会因为重启而变回「未开始」。不触发工作，界面轮询得起。
func (a *App) GetLocalEmbeddingIndexStatus() local_library.EmbeddingIndexStatus {
	return a.LocalLibrary.EmbeddingIndexWithSpaces(context.Background())
}

// CancelLocalEmbeddingIndex 请求停止当前索引；已入库的向量保留，下次接着编。
func (a *App) CancelLocalEmbeddingIndex() error {
	return a.LocalLibrary.CancelEmbeddingIndex()
}

// GetEmbeddingRuntimeStatus 返回内置向量编码器的状态。它不启动 worker 进程：
// 只检查随包的 worker 脚本与原生运行时是否都在，侧栏/设置页轮询得起。
func (a *App) GetEmbeddingRuntimeStatus() storage_plugins.EmbeddingRuntimeStatus {
	if a.StoragePlugins == nil {
		return storage_plugins.EmbeddingRuntimeStatus{Reason: "存储插件管理器未初始化"}
	}
	return a.StoragePlugins.EmbeddingStatus()
}

// ── 编码后端（本地模型 / 模型站）────────────────────

// EmbeddingBackendConfig 是设置页「编码后端」那一段的整体读写形状。
//
// 它单独成段，没有复用 AI 设置里的 providers：对话模型和向量模型是两件商品，同一条
// Key 常常只支持其中一半，混在一个列表里用户就没法表达「聊天用甲、向量用乙」。
type EmbeddingBackendConfig struct {
	Backend string `json:"backend"`
	// Variant 是本地编码器的权重精度档位（q4 / quantized / fp32）。空字符串表示「用插件
	// 自己的默认档」——旧配置读到空值时就是这个意思，不需要迁移。
	Variant string `json:"variant"`
	// Remote 里的 APIKey 照 AI 设置的老规矩明文回传给界面：用户要在同一张表单里看到
	// 自己填的钥匙，遮起来只会让人以为没保存上。
	Remote config.EmbeddingRemoteConfig `json:"remote"`
	// Concurrency 是实际生效的并发上限（已归一化），界面直接显示它。
	Concurrency int `json:"concurrency"`
}

// EmbeddingLocalVariant 是「本地模型档位」下拉的一项：档位本身 + 代价，让用户在
// 「想更准」和「硬盘/内存够不够」之间自己做决定，而不是由我们替他选。
type EmbeddingLocalVariant struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Note        string `json:"note"`
	Activations string `json:"activations"`
	Recommended bool   `json:"recommended"`
	TotalBytes  int64  `json:"totalBytes"`
	FileCount   int    `json:"fileCount"`
}

// EmbeddingLocalVariantMenu 是档位下拉的全部数据。DefaultID 来自插件自己声明的默认档。
type EmbeddingLocalVariantMenu struct {
	DefaultID string                  `json:"defaultId"`
	Selected  string                  `json:"selected"`
	Variants  []EmbeddingLocalVariant `json:"variants"`
	// Reason 在拿不到菜单时说明原因（插件未安装、旧版插件不认这个方法等），此时
	// Variants 为空，界面应当只显示「当前档位」而不能给出选择。
	Reason string `json:"reason"`
}

// EmbeddingRemoteProbe 是「测试连接」的结果。
type EmbeddingRemoteProbe struct {
	Dim      int    `json:"dim"`
	Model    string `json:"model"`
	Protocol string `json:"protocol"`
	Endpoint string `json:"endpoint"`
}

// GetEmbeddingBackendConfig 读出当前选中的编码后端。不联网、不启动插件，轮询得起。
func (a *App) GetEmbeddingBackendConfig() EmbeddingBackendConfig {
	backend := config.NormalizeEmbeddingBackend(a.cfg.Embedding.Backend)
	remote := a.cfg.Embedding.Remote
	remote.Concurrency = config.EmbeddingConcurrency(remote.Concurrency)
	return EmbeddingBackendConfig{
		Backend:     backend,
		Variant:     strings.TrimSpace(a.cfg.Embedding.Local.Variant),
		Remote:      remote,
		Concurrency: remote.Concurrency,
	}
}

// SaveEmbeddingBackendConfig 保存编码后端并立即生效。
//
// 正在建索引时拒绝切换：一轮批处理的向量空间是在开跑时定死的，中途换后端会让同一批
// 资产落进两个空间，最后哪个都用不了。
func (a *App) SaveEmbeddingBackendConfig(input EmbeddingBackendConfig) (EmbeddingBackendConfig, error) {
	if a.LocalLibrary == nil {
		return EmbeddingBackendConfig{}, errors.New("资源库未初始化")
	}
	if status := a.LocalLibrary.EmbeddingIndexWithSpaces(context.Background()); status.State == local_library.EmbeddingIndexStateRunning {
		return EmbeddingBackendConfig{}, errors.New("正在构建向量索引，请先停止或等这一轮跑完再切换编码后端")
	}
	backend := config.NormalizeEmbeddingBackend(input.Backend)
	remote := input.Remote
	remote.Concurrency = config.EmbeddingConcurrency(remote.Concurrency)
	if backend == config.EmbeddingBackendRemote {
		// 保存前就把「地址/模型名没填」拦下来，而不是等到第一次建索引才失败。
		normalized, err := local_library.NormalizeRemoteEmbeddingConfig(remote)
		if err != nil {
			return EmbeddingBackendConfig{}, err
		}
		remote = normalized
	}
	variant := strings.TrimSpace(input.Variant)
	if variant != "" && backend == config.EmbeddingBackendLocal {
		// 只接受插件真的声明过的档位。写进一个插件不认识的档位，最轻的后果是下次取引擎
		// 时才报错（用户已经以为保存成功了），最重的是旧插件静默忽略它、用户以为换了档。
		menu, err := a.embeddingLocalVariants(context.Background())
		if err != nil {
			return EmbeddingBackendConfig{}, err
		}
		if len(menu.Variants) == 0 {
			// 旧插件不认 getModelVariants：宁可拒绝显式档位，也不写一个它大概率会忽略的值。
			reason := menu.Reason
			if reason == "" {
				reason = "当前 embedding 插件没有声明任何模型档位"
			}
			return EmbeddingBackendConfig{}, fmt.Errorf("%s，无法保存档位 %q", reason, variant)
		}
		if !menu.hasVariant(variant) {
			return EmbeddingBackendConfig{}, fmt.Errorf("当前 embedding 插件不支持档位 %q", variant)
		}
	}
	a.cfg.Embedding = config.EmbeddingConfig{
		Backend: backend,
		Local:   config.EmbeddingLocalConfig{Variant: variant},
		Remote:  remote,
	}
	if err := a.cfg.Save(""); err != nil {
		return EmbeddingBackendConfig{}, err
	}
	a.applyEmbeddingInferenceSettings()
	return a.GetEmbeddingBackendConfig(), nil
}

// hasVariant 报告档位是否在菜单里。
func (menu *EmbeddingLocalVariantMenu) hasVariant(id string) bool {
	for _, variant := range menu.Variants {
		if variant.ID == id {
			return true
		}
	}
	return false
}

// GetLocalEmbeddingVariants 返回本地编码器可选的精度档位（含体积与一句说明）。
//
// 菜单来自插件自己（`embedding.getModelVariants`），宿主不硬编码 q4/quantized/fp32：
// 旧版插件不认识这个方法时返回空列表 + 原因，界面据此只显示当前档位而不会给出无效选项。
func (a *App) GetLocalEmbeddingVariants() EmbeddingLocalVariantMenu {
	menu, err := a.embeddingLocalVariants(context.Background())
	if err != nil {
		return EmbeddingLocalVariantMenu{
			Selected: strings.TrimSpace(a.cfg.Embedding.Local.Variant),
			Reason:   err.Error(),
		}
	}
	return *menu
}

// embeddingLocalVariants 是 GetLocalEmbeddingVariants 的内部形态：拿不到菜单时返回
// nil 且不报错（旧插件），真的出错才返回 error。
func (a *App) embeddingLocalVariants(ctx context.Context) (*EmbeddingLocalVariantMenu, error) {
	selected := strings.TrimSpace(a.cfg.Embedding.Local.Variant)
	empty := &EmbeddingLocalVariantMenu{Selected: selected}
	if a.StoragePlugins == nil {
		empty.Reason = "存储插件管理器未初始化"
		return empty, nil
	}
	menu, err := a.StoragePlugins.EmbeddingModelVariants(ctx)
	if err != nil {
		empty.Reason = err.Error()
		return empty, nil
	}
	if menu == nil {
		empty.Reason = "当前 embedding 插件版本还不支持切换模型档位，请更新插件"
		return empty, nil
	}
	result := &EmbeddingLocalVariantMenu{
		DefaultID: menu.Default,
		Selected:  selected,
	}
	if result.Selected == "" {
		result.Selected = menu.Default
	}
	for _, variant := range menu.Variants {
		result.Variants = append(result.Variants, EmbeddingLocalVariant{
			ID:          variant.ID,
			Label:       variant.Label,
			Note:        variant.Note,
			Activations: variant.Activations,
			Recommended: variant.Recommended,
			TotalBytes:  variant.TotalBytes,
			FileCount:   variant.FileCount,
		})
	}
	return result, nil
}

// ── 向量详情（宫格）─────────────────────────────────

// GetEmbeddingVectorOverview 读出「向量详情」宫格需要的全部数据：可选资源库、库里每个
// 向量空间的状态拆分、以及选定空间下逐张照片的覆盖格子。
//
// 出错不走 error 返回值而是塞进 Error 字段：这一屏是纯观察面板，读不到一个库不该弹一个
// 系统级错误弹窗，应该在面板里安静地说清原因（盘没插、库还没建、正在被写）。
func (a *App) GetEmbeddingVectorOverview(scope local_library.EmbeddingVectorScope) local_library.EmbeddingVectorOverview {
	if a.LocalLibrary == nil {
		return local_library.EmbeddingVectorOverview{Error: "资源库未初始化"}
	}
	overview, err := a.LocalLibrary.EmbeddingVectorOverview(context.Background(), scope)
	if err != nil {
		return local_library.EmbeddingVectorOverview{Error: err.Error()}
	}
	return overview
}

// GetEmbeddingVectorAsset 读宫格里某一格的详情（点开格子时用）。同样不抛错，原因写进
// Error 字段——照片可能刚被删、盘可能刚被拔，这些都不该变成系统级错误。
func (a *App) GetEmbeddingVectorAsset(scope local_library.EmbeddingVectorScope, assetID string) local_library.EmbeddingVectorAssetDetail {
	if a.LocalLibrary == nil {
		return local_library.EmbeddingVectorAssetDetail{AssetID: assetID, Error: "资源库未初始化"}
	}
	return a.LocalLibrary.EmbeddingVectorAsset(context.Background(), scope, assetID)
}

// RevealEmbeddingVectorAsset 在系统文件管理器里定位这张照片的原始文件。
//
// 路径不从前端传回来，而是按 (库, 照片) 重新解析：库里的相对路径已经在 Library 层校验过
// 必须落在库根之下，绕过它等于给前端开一个「打开任意路径」的口子。
func (a *App) RevealEmbeddingVectorAsset(scope local_library.EmbeddingVectorScope, assetID string) error {
	if a.LocalLibrary == nil {
		return fmt.Errorf("资源库未初始化")
	}
	detail := a.LocalLibrary.EmbeddingVectorAsset(context.Background(), scope, assetID)
	if detail.Error != "" {
		return errors.New(detail.Error)
	}
	return revealFileInFileManager(detail.AbsolutePath)
}

// revealFileInFileManager 打开系统文件管理器并选中这个文件。
func revealFileInFileManager(path string) error {
	path = strings.TrimSpace(path)
	if path == "" {
		return fmt.Errorf("文件路径为空")
	}
	if _, err := os.Stat(path); err != nil {
		return fmt.Errorf("找不到这个文件：%v", err)
	}
	switch runtime.GOOS {
	case "windows":
		return exec.Command("explorer.exe", "/select,"+path).Start()
	case "darwin":
		return exec.Command("open", "-R", path).Start()
	default:
		return exec.Command("xdg-open", filepath.Dir(path)).Start()
	}
}

// TestEmbeddingRemote 用表单里**尚未保存**的值打一次真实的编码请求，返回端点给出的
// 原生维度。用户点这个按钮就是为了确认「现在到底通不通」，所以它不复用任何缓存。
func (a *App) TestEmbeddingRemote(remote config.EmbeddingRemoteConfig) (EmbeddingRemoteProbe, error) {
	normalized, err := local_library.NormalizeRemoteEmbeddingConfig(remote)
	if err != nil {
		return EmbeddingRemoteProbe{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	dim, err := local_library.ProbeRemoteEmbedding(ctx, normalized)
	if err != nil {
		return EmbeddingRemoteProbe{}, err
	}
	endpoint := local_library.RemoteEmbeddingEndpoint(normalized)
	return EmbeddingRemoteProbe{
		Dim:      dim,
		Model:    normalized.Model,
		Protocol: normalized.Protocol,
		Endpoint: endpoint,
	}, nil
}
