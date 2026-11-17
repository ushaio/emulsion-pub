/**
 * 语义检索（本地向量编码）的接口层。
 *
 * 只做薄包装：把绑定函数转成 Promise，并留一份进程级快照供设置页首屏使用。
 * 向量编码器随桌面端一起发布（`resources/inference` 里的内置 worker），所以没有安装/启用
 * 这一步：模型文件仍由宿主下载并校验 sha256，而「运行时状态」只反映随包文件在不在。
 * 索引部分同理：批处理跑在宿主侧的 goroutine 里，进度快照与设置页是否挂载无关。
 */
import {
  CancelLocalEmbeddingIndex,
  EnsureLocalEmbeddingModels,
  GetEmbeddingBackendConfig,
  GetEmbeddingRuntimeStatus,
  GetEmbeddingVectorAsset,
  GetEmbeddingVectorOverview,
  GetLocalEmbeddingIndexStatus,
  GetLocalEmbeddingModels,
  GetLocalEmbeddingVariants,
  RevealEmbeddingVectorAsset,
  SaveEmbeddingBackendConfig,
  StartLocalEmbeddingIndex,
  TestEmbeddingRemote,
  VerifyLocalEmbeddingModels,
} from '@/../bindings/mo-gallery-desktop/app'
import type {
  EmbeddingIndexScope,
  EmbeddingIndexStatus,
  EmbeddingModelsStatus,
  EmbeddingVectorAssetDetail,
  EmbeddingVectorCell,
  EmbeddingVectorLibrary,
  EmbeddingVectorOverview,
  EmbeddingVectorScope,
  EmbeddingVectorSpace,
} from '@/../bindings/mo-gallery-desktop/local_library/models'
import type {
  EmbeddingBackendConfig,
  EmbeddingLocalVariant,
  EmbeddingLocalVariantMenu,
  EmbeddingRemoteProbe,
} from '@/../bindings/mo-gallery-desktop/models'
import type { EmbeddingRemoteConfig } from '@/../bindings/mo-gallery-desktop/config/models'
import type { EmbeddingRuntimeStatus } from '@/../bindings/mo-gallery-desktop/storage_plugins/models'
import { peopleErrorMessage } from '@/features/library/local/people/api'

export type {
  EmbeddingBackendConfig,
  EmbeddingIndexScope,
  EmbeddingIndexStatus,
  EmbeddingLocalVariant,
  EmbeddingLocalVariantMenu,
  EmbeddingModelsStatus,
  EmbeddingRuntimeStatus,
  EmbeddingRemoteConfig,
  EmbeddingRemoteProbe,
  EmbeddingVectorAssetDetail,
  EmbeddingVectorCell,
  EmbeddingVectorLibrary,
  EmbeddingVectorOverview,
  EmbeddingVectorScope,
  EmbeddingVectorSpace,
}

/** Wails 的失败对象是 { code, message }，普通异常是 Error。与人物识别共用同一套拆法。 */
export const embeddingErrorMessage = peopleErrorMessage

// 模型状态是进程级的内存快照，与打开的库、会话无关。留一份最近一次读到的副本：
// 设置页每次打开都是重新挂载，有它就能直接上屏，不必先闪一下「未安装」。
let cachedEmbeddingModelsStatus: EmbeddingModelsStatus | null = null

/** 最近一次读到的语义向量模型状态（同步）。首屏用它，避免重新挂载时闪「尚未安装」。 */
export function readCachedEmbeddingModelsStatus(): EmbeddingModelsStatus | null {
  return cachedEmbeddingModelsStatus
}

/**
 * 用宿主广播来的状态回填缓存。
 *
 * 下载 / 校验都跑在宿主侧，结果以 `embedding_models_status` 事件下发；把它记进来，
 * 设置页与后面重新挂载的组件首屏就是对的，不必等自己再问一次宿主。
 */
export function rememberEmbeddingModelsStatus(status: EmbeddingModelsStatus): void {
  cachedEmbeddingModelsStatus = status
}

let cachedEmbeddingRuntimeStatus: EmbeddingRuntimeStatus | null = null

/** 最近一次读到的编码器运行时状态（同步）。没读到过时返回 null，界面按「不可用」处理。 */
export function readCachedEmbeddingRuntimeStatus(): EmbeddingRuntimeStatus | null {
  return cachedEmbeddingRuntimeStatus
}

/** 编码器运行时状态：只检查随包文件在不在，不会拉起 worker 进程。 */
export async function embeddingRuntimeStatus(): Promise<EmbeddingRuntimeStatus> {
  const status = await GetEmbeddingRuntimeStatus()
  cachedEmbeddingRuntimeStatus = status
  return status
}

export async function embeddingModelsStatus(): Promise<EmbeddingModelsStatus> {
  const status = await GetLocalEmbeddingModels()
  cachedEmbeddingModelsStatus = status
  return status
}

/** 只校验磁盘上的模型文件（sha256 与尺寸），不触发下载。 */
export async function verifyEmbeddingModels() {
  return await VerifyLocalEmbeddingModels()
}

/** 缺哪个下哪个；已装好的不会重复下载。 */
export async function ensureEmbeddingModels(): Promise<EmbeddingModelsStatus> {
  const status = await EnsureLocalEmbeddingModels()
  cachedEmbeddingModelsStatus = status
  return status
}

// ── 索引（全库批处理）────────────────────────────────
//
// 进度快照同样是进程级内存状态：批处理跑在宿主侧的 goroutine 里，与设置页是否挂载
// 无关。留一份最近一次读到的副本，设置页重挂载时就能直接上屏，不必先闪一下「未开始」。

let cachedEmbeddingIndexStatus: EmbeddingIndexStatus | null = null

/** 最近一次读到的向量索引进度（同步）。首屏用它，避免重新挂载时闪「未开始」。 */
export function readCachedEmbeddingIndexStatus(): EmbeddingIndexStatus | null {
  return cachedEmbeddingIndexStatus
}

/**
 * 启动一轮向量批处理。scope 留空即「全库、图像路径、插件默认网格」。
 * 重复调用幂等：已经在跑时只返回当前快照。
 */
export async function startEmbeddingIndex(scope: EmbeddingIndexScope = {}): Promise<EmbeddingIndexStatus> {
  const status = await StartLocalEmbeddingIndex(scope)
  cachedEmbeddingIndexStatus = status
  return status
}

/** 读当前索引进度快照；不触发工作，设置页轮询得起。 */
export async function embeddingIndexStatus(): Promise<EmbeddingIndexStatus> {
  const status = await GetLocalEmbeddingIndexStatus()
  cachedEmbeddingIndexStatus = status
  return status
}

/** 请求停止当前索引；已入库的向量保留，下次接着编。 */
export async function cancelEmbeddingIndex(): Promise<void> {
  await CancelLocalEmbeddingIndex()
}

// ── 编码后端（本地模型 / 模型站）────────────────────
//
// 后端选择只影响「向量从哪来」。已编好的向量按 (asset, model_id, model_version) 分区存放，
// 换后端等于换了一个向量空间——旧空间还在库里，只是不会再被检索选中，所以切换后必须
// 重新建索引。这里不加缓存：后端配置是用户刚刚改过就要看见结果的东西。

/** 读当前选中的编码后端（含模型站表单的完整内容与已归一化的并发）。 */
export async function embeddingBackendConfig(): Promise<EmbeddingBackendConfig> {
  return await GetEmbeddingBackendConfig()
}

/** 保存编码后端并立即生效。正在建索引时会被宿主拒绝。 */
export async function saveEmbeddingBackendConfig(input: EmbeddingBackendConfig): Promise<EmbeddingBackendConfig> {
  return await SaveEmbeddingBackendConfig(input)
}

/**
 * 用表单里尚未保存的值打一次真实请求，确认地址 / Key / 模型名对得上，并取回原生维度。
 * 它不写配置，也不改当前后端。
 */
export async function testEmbeddingRemote(remote: EmbeddingRemoteConfig): Promise<EmbeddingRemoteProbe> {
  return await TestEmbeddingRemote(remote)
}

/**
 * 读本地编码器可选的精度档位（q4 / int8 / fp32），带各自的体积与一句代价说明。
 *
 * 菜单由插件声明（`embedding.getModelVariants`），不在前端硬编码：插件升级多一档时
 * 这里自动多一项；旧插件不认识这个方法时 `variants` 为空、`reason` 给出原因。
 */
export async function localEmbeddingVariants(): Promise<EmbeddingLocalVariantMenu> {
  return await GetLocalEmbeddingVariants()
}

// ── 向量详情（宫格）──────────────────────────────────
//
// 这一屏是纯只读观察：宿主直接查库文件的 asset_embeddings / asset_embedding_status，
// 不编码、不启动插件。scope 留空 = 当前库、自动挑向量最多的空间；指定 libraryId 时
// 宿主会用只读连接打开那个库，所以「切库看」不会把当前库关掉。

/**
 * Wails 的 IPC 走一次 `fetch("/wails/runtime")`：应用正在重启、WebView 刚刷新、或这一轮
 * 请求被吞掉时，回来的可能是 SPA 的 index.html（于是绑定层的 `JSON.parse` 抛
 * `Unexpected token '<'`）或一个空 body（抛 `Unexpected end of JSON input`）。
 *
 * 这类文字对用户没有任何意义，还会把「稍等重试」这种真话埋掉，所以统一压成一句能照做的
 * 提示。真正的业务错误（`error` 字段、Go 侧返回的说明）不经过这里，原样保留。
 */
const TRANSPORT_NOISE = /Unexpected token|Unexpected end of JSON input|is not valid JSON|Failed to fetch|NetworkError|Load failed/i

function friendlyEmbeddingError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (TRANSPORT_NOISE.test(message)) {
    return new Error('宿主这次没有回应（应用可能正在重启，或这一轮查询被中断），稍后重试一次。')
  }
  return error instanceof Error ? error : new Error(message || '未知错误')
}

/**
 * 传输层噪声值得再试一次：重启期间丢掉的请求，隔半秒重发通常就正常了。
 * 业务错误（宿主明确回的 `error`）不重试，重试也不会变。
 */
async function callWithTransportRetry<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error ?? '')
    if (!TRANSPORT_NOISE.test(message)) throw error
    await new Promise(resolve => setTimeout(resolve, 500))
    try {
      return await call()
    } catch (retryError) {
      throw friendlyEmbeddingError(retryError)
    }
  }
}

/** 读某一个本地库的向量生成情况（可选库列表 + 空间状态 + 逐张照片的覆盖格子）。 */
export async function embeddingVectorOverview(scope: EmbeddingVectorScope = {}): Promise<EmbeddingVectorOverview> {
  return await callWithTransportRetry(() => GetEmbeddingVectorOverview(scope))
}

/** 读宫格里某一格的详情。宿主不抛错，读不到的原因在 `error` 字段里。 */
export async function embeddingVectorAsset(
  scope: EmbeddingVectorScope,
  assetId: string,
): Promise<EmbeddingVectorAssetDetail> {
  return await callWithTransportRetry(() => GetEmbeddingVectorAsset(scope, assetId))
}

/** 在系统文件管理器里定位这张照片。路径由宿主按 (库, 照片) 重新解析，不信前端传回的字符串。 */
export async function revealEmbeddingVectorAsset(scope: EmbeddingVectorScope, assetId: string): Promise<void> {
  await callWithTransportRetry(() => RevealEmbeddingVectorAsset(scope, assetId))
}
