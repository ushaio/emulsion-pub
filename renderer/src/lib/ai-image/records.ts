/**
 * AI 生图 / 改图任务的本地台账。
 *
 * 为什么不跟设计项目一样走 Go（对比 lib/design-canvas/project.ts 的 hasNativeStorage 分支）：
 * 设计项目是编辑器反复读写的业务数据，任务记录只是「这次生成跑到哪了」的展示台账，随窗口
 * 存活即可，因此只用 webview 自带的 IndexedDB —— 免得为一份台账再加一组 Wails 绑定与 Go 存储。
 *
 * 记录里可能带 data URL：自部署生图的产物、以及重试要用的两张输入图快照（长边 ≤ 1536，见
 * AiImageJobImage）。体积与设计画布的资产同一量级，IndexedDB 存得下；结果图本体仍由
 * editor-ai / 官网保存，这里只存引用。
 */

import type { RepaintImageSize } from '@/lib/photo-repaint/core'
import type { RepaintChannel } from '@/lib/photo-repaint/client'

const DB_NAME = 'mo-gallery-ai-images'
const DB_VERSION = 1
const JOBS_STORE = 'jobs'

export type AiImageJobKind = 'generate' | 'repaint'

/**
 * `saved` 是「只保存参数、还没生成」的草稿记录：由生图页的「保存」按钮创建（见
 * store/ai-image-jobs.ts 的 `save`），没有运行实例、没有结果图，靠 `request` 快照
 * 回显参数继续生成。它不参与 hydrate 的「running 无实例 → 中断」改写（那条只认 running）。
 */
export type AiImageJobStatus = 'saved' | 'running' | 'done' | 'failed' | 'cancelled'

/**
 * 提交时一张输入图的快照：详情里回看用，也是重试时唯一的图片来源。
 * 同一个任务最多两张，角色由 `AiImageJobRequest.target` / `.reference` 决定：
 * **目标图**是被按照提示词修改的那张底图，**参考图**只提供风格 / 构图。
 */
export interface AiImageJobImage {
  /** 原图来自哪条通道：本地资源库，还是 MO云 云图库。 */
  channel: RepaintChannel
  /** 展示名（文件名 / 云图标题），详情里给原图作说明。 */
  label: string
  /** 已解析的预览地址：本地是资源库缩略图地址，云是云图地址。 */
  previewUrl: string
  /** 本地通道：真正发给 provider 的那份 data URL（长边 ≤ 1536），查看与重试都直接用它。 */
  dataUrl?: string
  /** MO云 通道：官网凭这个 id 自己去取图片字节。 */
  cloudImageId?: string
}

/**
 * 「重跑这一条」所需的完整配方。
 *
 * 与记录上那些展示字段（title / prompt / subtitle）刻意并存：展示字段服务于「回看」，
 * 这份快照服务于「重试」，两者写入时机相同但消费方不同 —— 记录上的 prompt 是给人读的
 * 最终提示词，快照则要连同通道、尺寸、模型、两张输入图、蒙版一起原样重放。
 */
export interface AiImageJobRequest {
  /** 提交时的最终提示词（已应用补充参数与风格）。 */
  prompt: string
  /**
   * 生成方式：文生图 / 图生图 / 局部重绘。
   * 文生图 = 提示词 + 可选目标图；图生图 = 目标图 + 参考图；局部重绘 = 目标图 + 蒙版。
   */
  mode: 'text' | 'image' | 'repaint'
  /** 提交时的生成通道；两张输入图与模型都绑在通道上，通道变了不能照原样重跑。 */
  channel: RepaintChannel
  imageSize: RepaintImageSize
  /** 本地通道提交的模型（`provider:model`）；MO云 的模型由站点配置，留空。 */
  model?: string
  /** 本地通道那次会话的标题（MO云 忽略）。 */
  conversationTitle?: string
  /** 目标图：要被按照提示词修改的那张底图。文生图里可选，图生图 / 局部重绘必填。 */
  target?: AiImageJobImage
  /** 参考图（只提供风格 / 构图）；只有图生图有。 */
  reference?: AiImageJobImage
  /** 局部重绘的蒙版（PNG data URL，透明区域才是要重绘的部分）。 */
  maskDataUrl?: string
}

export interface AiImageRecord {
  id: string
  /** 生图（AI 生图页）还是改图（资源库改图面板）。 */
  kind: AiImageJobKind
  /** 卡片标题：skill 名 / 资源文件名 / 提示词摘要。 */
  title: string
  /** 真正发给模型的提示词（含补充参数与风格段），详情里回看用。 */
  prompt: string
  /** 「图生图 · MO云 · 方形 1024×1024」这类一行摘要。 */
  subtitle: string
  status: AiImageJobStatus
  /** 生成中的进度文案（本地 editor-ai 的 status 帧），结束后清空。 */
  stage: string
  /** 失败原因；成功后为空。 */
  error: string
  /** 结果地址：MO云 是云图 URL，自部署是 GetAiImageDataURL 给出的 data URL。 */
  imageUrl: string
  /**
   * 重跑这条记录所需的参数快照（含两张输入图）。写入时一并落库。
   *
   * 可选：早于本次改动的记录没有这一项，读回来照样能用（只是没有原图可看、也没法重试），
   * 因此 IndexedDB 不需要升版本。
   */
  request?: AiImageJobRequest
  createdAt: number
  updatedAt: number
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(JOBS_STORE)) {
        request.result.createObjectStore(JOBS_STORE, { keyPath: 'id' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function withStore<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await openDatabase()
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(JOBS_STORE, mode)
    const request = action(transaction.objectStore(JOBS_STORE))
    let result: T
    request.onsuccess = () => { result = request.result }
    request.onerror = () => { database.close(); reject(request.error) }
    transaction.onerror = () => { database.close(); reject(transaction.error) }
    transaction.onabort = () => { database.close(); reject(transaction.error) }
    transaction.oncomplete = () => { database.close(); resolve(result) }
  })
}

/** 台账不可用（无 IndexedDB 的环境）时按空处理：不能因为一份展示台账把生成流程拖死。 */
function hasStorage(): boolean {
  return typeof indexedDB !== 'undefined'
}

export async function listAiImageRecords(): Promise<AiImageRecord[]> {
  if (!hasStorage()) return []
  const records = await withStore<AiImageRecord[]>('readonly', (store) => store.getAll())
  return records.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function putAiImageRecord(record: AiImageRecord): Promise<void> {
  if (!hasStorage()) return
  await withStore('readwrite', (store) => store.put(record))
}

export async function deleteAiImageRecord(id: string): Promise<void> {
  if (!hasStorage()) return
  await withStore('readwrite', (store) => store.delete(id))
}
