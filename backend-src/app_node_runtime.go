package main

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/local_library"
	"mo-gallery-desktop/services/core"
	"mo-gallery-desktop/storage_plugins"
)

// Node 运行时是插件宿主、人脸插件、语义向量插件与 Agent runtime 共用的同一份可执行文件。
// 自 0.8.6 起安装包不再内置它，宿主按「应用包内 → 官方下载 → 系统 PATH（需显式允许）」
// 的顺序解析；这里把解析结果交给依赖它的组件，并把状态/下载能力暴露给设置页。
const (
	// nodeRuntimeProgressEvent 下载进度（storage_plugins.NodeRuntimeProgress）。
	nodeRuntimeProgressEvent = "node-runtime:progress"
	// nodeRuntimeDoneEvent 下载完成（storage_plugins.NodeRuntimeStatus）。
	nodeRuntimeDoneEvent = "node-runtime:done"
	// nodeRuntimeErrorEvent 下载失败（错误文本）。
	nodeRuntimeErrorEvent = "node-runtime:error"
)

// applyNodeRuntimeSettings 重新解析共享 Node 运行时并应用到依赖它的组件。
// 可在启动、下载完成、切换「允许使用系统 Node」之后反复调用。
func (a *App) applyNodeRuntimeSettings() {
	if a.StoragePlugins != nil && a.cfg != nil {
		a.StoragePlugins.SetAllowSystemNode(a.cfg.Node.AllowSystemNode)
	}
	nodePath := ""
	var nodeEnv []string
	if a.StoragePlugins != nil {
		resolved, err := a.StoragePlugins.NodeRuntime(context.Background())
		if err == nil {
			nodePath = resolved.Path
			nodeEnv = resolved.Env
			a.Logger.Info(core.LogCategorySystem, "node_runtime_resolved", "Node 运行时已就绪", nodePath)
		} else {
			a.Logger.Warn(core.LogCategorySystem, "node_runtime_unavailable", "Node 运行时不可用，插件与人脸推理需要先下载运行时", err.Error())
		}
	}
	a.nodeExecutablePath = nodePath
	a.nodeRuntimeEnv = nodeEnv
	if a.AgentRuntime != nil {
		a.AgentRuntime.SetNodeRuntimeEnv(nodeEnv)
	}
	a.applyFaceInferenceSettings()
	a.applyEmbeddingInferenceSettings()
}

// applyFaceInferenceSettings 把「人脸算法住在 faces@1 插件里」这件事接到流水线上。
//
// 宿主给插件三样东西：ONNX 原生运行时目录（addons:onnx 与只读授权都围绕它）、全局共享
// 的模型目录（只读；下载由宿主做）、以及当前资源库的库文件（只读，插件据此跳过已算过
// 的素材）。给本地资源库的则是一个 provider：要算的时候向插件宿主要引擎。
//
// 可以在启动、开库、关库、切库之后反复调用。SetFaceInference 只换 provider 不打断已经
// 在跑的插件进程，所以旧注释里「关库会停掉客户端因此必须重放」的理由不再成立——重放没
// 有坏处，只是不再必需。
func (a *App) applyFaceInferenceSettings() {
	if a.LocalLibrary == nil {
		return
	}
	modelsDir := filepath.Join(config.Paths().Models, "face")
	if a.StoragePlugins == nil {
		// 插件宿主还没起来（理论上只发生在极早的启动阶段）：把目录交出去，让
		// 「插件尚未配置」从流水线这边报出来，而不是留一个 nil 目录。
		a.LocalLibrary.SetFaceInference(nil, modelsDir)
		return
	}
	modelsDir = a.StoragePlugins.FaceModelsDir()
	runtimeDir := storage_plugins.ResolveFaceRuntimeDir()
	a.StoragePlugins.SetFaceRuntimeDir(runtimeDir)
	a.StoragePlugins.SetLibraryDatabase(a.LocalLibrary.LibraryDatabasePath())
	if runtimeDir == "" {
		a.Logger.Warn(core.LogCategoryAI, "face_runtime_missing", "未找到随包的 ONNX 原生运行时，人脸识别不可用（请重新安装应用）", "resources/inference")
	}
	a.LocalLibrary.SetFaceInference(
		local_library.FaceInferenceFromManager(a.StoragePlugins.FacesEngineHandle),
		modelsDir,
	)
}

// applyEmbeddingInferenceSettings 把语义向量编码器接到流水线上。
//
// 编码器有两个来源，接缝是同一个 EmbeddingInferenceEngine，所以批处理、向量表与检索
// 一行都不用改：
//
//   - 本地（默认）：交给 embedding@1 插件在本机跑 ONNX。下文的目录授权都是为它准备的：
//     原生 ONNX 运行时目录（addons:onnx 与只读授权都围绕它，**分词器也 staged 在这个目录
//     里**）、全局共享的模型目录（只读；下载由宿主做）。分词器跟着运行时目录走而不是跟着
//     插件包走，是设计文档 §4.4 定档的方案 (a)：原生/大头依赖由宿主随包供给，插件保持
//     零 npm 依赖。
//   - 模型站：直接给一个 HTTP 编码器，宿主这边不需要 Node、不需要插件、也不需要模型文件。
//
// 可以在启动、开库、关库、切库、改设置之后反复调用：SetEmbeddingInference 只换 provider，
// 不打断已经在跑的插件进程。
func (a *App) applyEmbeddingInferenceSettings() {
	if a.LocalLibrary == nil {
		return
	}
	modelsDir := filepath.Join(config.Paths().Models, "embedding")
	if a.StoragePlugins != nil {
		modelsDir = a.StoragePlugins.EmbeddingModelsDir()
	}
	// 后端签名变了就先丢掉旧引擎。SetEmbeddingInference 只换「去哪儿要引擎」，不换
	// 已经拿到的那个——不重置的话，切到模型站之后实际还在用本地 ONNX。
	if signature := a.embeddingBackendSignature(); signature != a.embeddingBackend {
		a.LocalLibrary.ResetEmbeddingInference()
		a.embeddingBackend = signature
		// 换档位/换后端会把「该下哪些文件」整份换掉：正在跑的那一轮下载属于旧后端，
		// 再下只是白占带宽，末尾拿新后端重新取的清单去量旧文件也必然对不上。停掉它并
		// 把原因写进状态，界面据此显示「已暂停」而不是「安装失败」——已下载的字节全部
		// 保留，切回该档位时从 .part 续传。启动时签名从空变非空也会走到这里，但那时没有
		// 在跑的安装（没有登记 cancel），所以是空操作。
		a.LocalLibrary.PauseEmbeddingModelsInstall(a.embeddingPauseReason())
	}
	if config.NormalizeEmbeddingBackend(a.cfg.Embedding.Backend) == config.EmbeddingBackendRemote {
		remote := a.cfg.Embedding.Remote
		a.LocalLibrary.SetEmbeddingInference(local_library.RemoteEmbeddingProvider(remote), modelsDir)
		// 本地插件必须串行（ONNX 会话不可重入），模型站则要把 HTTP 往返并行起来，
		// 否则一万条文本就是一万次串行等待。
		a.LocalLibrary.SetEmbeddingConcurrency(config.EmbeddingConcurrency(remote.Concurrency))
		return
	}
	if a.StoragePlugins == nil {
		// 与 faces 同因：插件宿主还没起来时把目录交出去，让「插件尚未配置」从流水线
		// 这边报出来，而不是留一个 nil 目录。
		a.LocalLibrary.SetEmbeddingInference(nil, modelsDir)
		a.LocalLibrary.SetEmbeddingConcurrency(1)
		return
	}
	runtimeDir := storage_plugins.ResolveInferenceRuntimeDir()
	a.StoragePlugins.SetEmbeddingRuntimeDir(runtimeDir)
	if runtimeDir == "" {
		a.Logger.Warn(core.LogCategoryAI, "embedding_runtime_missing", "未找到随包的 ONNX 原生运行时，语义向量不可用（请重新安装应用）", "resources/inference")
	}
	// 档位必须在取引擎之前设：SetEmbeddingVariant 变了值会关掉旧进程，而 EmbeddingEngineHandle
	// 拿到的必须是新档的引擎。空字符串表示「用插件默认档」，与旧配置等价。
	a.StoragePlugins.SetEmbeddingVariant(a.cfg.Embedding.Local.Variant)
	a.LocalLibrary.SetEmbeddingInference(
		local_library.EmbeddingInferenceFromManager(a.StoragePlugins.EmbeddingEngineHandle),
		modelsDir,
	)
	// 从模型站切回本地时并发必须收回 1：两个 goroutine 同时用同一个 ONNX 会话会崩。
	a.LocalLibrary.SetEmbeddingConcurrency(1)
}

// embeddingPauseReason 说明「正在跑的下载为什么被叫停」。这句话会原样显示给用户，
// 所以说清楚切到了什么，以及进度没丢——否则一次正常的暂停看起来就像一次失败。
func (a *App) embeddingPauseReason() string {
	if config.NormalizeEmbeddingBackend(a.cfg.Embedding.Backend) == config.EmbeddingBackendRemote {
		return "编码后端已切到模型站，下载已暂停，已下载的进度已保留"
	}
	if variant := strings.TrimSpace(a.cfg.Embedding.Local.Variant); variant != "" {
		return fmt.Sprintf("档位已切到 %s，下载已暂停，已下载的进度已保留", embeddingVariantLabel(variant))
	}
	return "编码后端已切换，下载已暂停，已下载的进度已保留"
}

// embeddingVariantLabel 与设置页的档位文案保持一致，免得用户看到内部标识（quantized）。
func embeddingVariantLabel(variant string) string {
	switch variant {
	case "q4":
		return "q4 档"
	case "quantized":
		return "int8 档"
	case "fp32":
		return "fp32 档"
	}
	return variant
}

// embeddingBackendSignature 概括「当前后端是谁」。
//
// 只用于判断要不要丢掉旧引擎，所以必须包含所有会改变向量空间的字段：同一枚 API Key
// 换个模型、换个协议、换个维度，产出的向量就落在另一个空间里，不能算同一个后端。
func (a *App) embeddingBackendSignature() string {
	if config.NormalizeEmbeddingBackend(a.cfg.Embedding.Backend) != config.EmbeddingBackendRemote {
		// 本地后端把档位也算进签名：换档要换引擎，而 SetEmbeddingInference 只换「去哪儿
		// 要引擎」，不换已经拿到的那个。
		return config.EmbeddingBackendLocal + "|" + strings.TrimSpace(a.cfg.Embedding.Local.Variant)
	}
	remote := a.cfg.Embedding.Remote
	return strings.Join([]string{
		config.EmbeddingBackendRemote,
		remote.Protocol,
		remote.BaseURL,
		remote.APIKey,
		remote.Model,
		fmt.Sprint(remote.Dim),
		fmt.Sprint(remote.Images),
		remote.DocumentPrefix,
		remote.QueryPrefix,
	}, "|")
}

// GetNodeRuntimeStatus 返回当前 Node 运行时状态（设置页「运行环境」卡片）。
func (a *App) GetNodeRuntimeStatus() (storage_plugins.NodeRuntimeStatus, error) {
	if a.StoragePlugins == nil {
		return storage_plugins.NodeRuntimeStatus{}, errors.New("存储插件管理器未初始化")
	}
	return a.StoragePlugins.NodeRuntimeStatus(context.Background()), nil
}

// InstallNodeRuntime 下载并安装官方 Node 运行时（nodejs.org，SHA-256 校验）。
// 进度通过 nodeRuntimeProgressEvent 上报；完成后重新解析运行时并通知前端。
func (a *App) InstallNodeRuntime() (storage_plugins.NodeRuntimeStatus, error) {
	if a.StoragePlugins == nil {
		return storage_plugins.NodeRuntimeStatus{}, errors.New("存储插件管理器未初始化")
	}
	if !a.nodeRuntimeInstalling.CompareAndSwap(false, true) {
		return storage_plugins.NodeRuntimeStatus{}, errors.New("Node 运行时正在下载中")
	}
	defer a.nodeRuntimeInstalling.Store(false)
	status, err := a.StoragePlugins.InstallNodeRuntime(context.Background(), func(progress storage_plugins.NodeRuntimeProgress) {
		a.emitEvent(nodeRuntimeProgressEvent, progress)
	})
	if err != nil {
		a.emitEvent(nodeRuntimeErrorEvent, err.Error())
		return storage_plugins.NodeRuntimeStatus{}, err
	}
	a.applyNodeRuntimeSettings()
	a.emitEvent(nodeRuntimeDoneEvent, status)
	return status, nil
}

// SetAllowSystemNode 打开/关闭「使用系统已安装的 Node」兜底，并持久化到本机配置。
func (a *App) SetAllowSystemNode(enabled bool) (storage_plugins.NodeRuntimeStatus, error) {
	if a.StoragePlugins == nil {
		return storage_plugins.NodeRuntimeStatus{}, errors.New("存储插件管理器未初始化")
	}
	if a.cfg != nil {
		if a.cfg.Node.AllowSystemNode != enabled {
			a.cfg.Node.AllowSystemNode = enabled
			if err := a.cfg.Save(""); err != nil {
				a.Logger.Warn(core.LogCategorySystem, "node_runtime_settings_save_failed", "保存 Node 运行时设置失败", err.Error())
			}
		}
	}
	// SetAllowSystemNode 会重建解析器；随后重新解析并把结果交给人脸推理。
	a.StoragePlugins.SetAllowSystemNode(enabled)
	a.applyNodeRuntimeSettings()
	return a.StoragePlugins.NodeRuntimeStatus(context.Background()), nil
}
