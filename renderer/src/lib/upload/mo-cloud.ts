/**
 * MO云 直传链路：上传页在 MO 云 模式下的「链路」实现。
 *
 * 为什么与自部署链路分开：自部署的上传字节由 Go 从磁盘读（`PrepareUpload` 只回
 * 元数据，`services/upload.go` 的 worker 再读盘上传到站点/插件），而 MO 云 的字节
 * 必须留在前端——官网只认 Bearer 会话（token 在 Go 与内存里，不进 localStorage），
 * 直传走 `POST /api/cloud/images`。两朵云共用的只有界面、设置与持久化偏好
 * （`pages/UploadPage` + `store/preferences` 的 useUploadSettings）。
 *
 * 上传前管线结构照搬自部署 `services/upload.go` 的 UploadFile（决策 D5）：
 * 压缩（Canvas/WASM 重编码顺带丢弃全部 EXIF）→ GPS 剥离 → 对**最终上传负载**取
 * SHA-256 → 官网 hash-precheck 秒传 → 既有 XHR 直传。上传完成后按上传页的目标
 * 设置写回官网（站点元数据 / 相册成员 / 故事成员），与自部署「上传即整理」对齐。
 *
 * 并发与任务生命周期由调用方负责：`contexts/UploadQueueContext` 把每个文件当作一个
 * 队列任务（与自部署任务同列，因此共用右上角上传队列弹窗、重试与跨页面继续）。
 */

import { calculateFileHash } from './file-hash'
import { compressImage, extractExifToJson, stripGpsFromExifJson } from './compress'
import { stripGpsData } from './privacy-strip'
import {
  addCloudAlbumPhotos,
  getCloudArticle,
  isCloudLoginRequired,
  precheckCloudImageUpload,
  updateCloudArticle,
  updateCloudSitePhoto,
  uploadCloudImage,
} from '@/lib/official/cloud'

export type MoUploadStatus = 'processing' | 'uploading' | 'success' | 'error'

/** 上传页在 MO 云 下仍然可用的整理目标（站点不存在的项由页面自己隐藏）。 */
export interface MoUploadTargets {
  /** 站点标题；留空则沿用官网按文件名生成的默认值。 */
  title?: string
  tags?: string[]
  albumIds?: string[]
  storyId?: string
  /** 站点内是否展示（对齐自部署的「在画廊中显示」）。 */
  published?: boolean
  compressEnabled: boolean
  compressionFormat: 'webp' | 'avif'
  stripGPS: boolean
}

/** 单件上传的阶段回写：上传页/队列据此更新任务状态与进度。 */
export interface MoUploadPatch {
  status: MoUploadStatus
  /** 0–1 的直传进度（展示方负责换算成百分比）。 */
  progress?: number
  /** true = 秒传命中（官网已有同哈希图片，未传输字节）。 */
  deduped?: boolean
  /** 官网 CloudImage id。 */
  photoId?: string
}

export interface MoPhotoUploadResult {
  photoId: string
  deduped: boolean
}

/**
 * 把照片挂到 MO 云故事上。
 *
 * 官网的 `PUT /api/site/articles/:id/photos` 只按「已经是成员的 id」整组重排
 * （新 id 会被丢弃），所以这里读回现有 photoIds 再整体 PATCH（PATCH 要求带 title）。
 */
async function appendPhotoToCloudStory(storyId: string, imageId: string) {
  const article = await getCloudArticle(storyId)
  if (!article) throw new Error('故事不存在或已被删除')
  const photoIds = Array.isArray(article.photoIds) ? article.photoIds : []
  if (photoIds.includes(imageId)) return
  await updateCloudArticle(storyId, 'story', {
    title: article.title,
    photoIds: [...photoIds, imageId],
  })
}

/** 上传成功后把页面上的目标设置写回官网；任一步失败都不该把已成功的上传判为失败。 */
async function applyMoUploadTargets(imageId: string, targets: MoUploadTargets) {
  const patch: { title?: string; tags?: string[]; published?: boolean } = {}
  if (targets.title) patch.title = targets.title
  if (targets.tags && targets.tags.length > 0) patch.tags = targets.tags
  if (targets.published !== undefined) patch.published = targets.published
  if (Object.keys(patch).length > 0) await updateCloudSitePhoto(imageId, patch)
  for (const albumId of targets.albumIds ?? []) {
    await addCloudAlbumPhotos(albumId, [imageId])
  }
  if (targets.storyId) await appendPhotoToCloudStory(targets.storyId, imageId)
}

/**
 * 直传一张照片（失败抛错，由调用方决定任务状态；会话失效可用 isCloudLoginRequired 判定）。
 * `onPhase` 依次收到：processing（压缩/哈希/预检）→ uploading（带 0–1 进度）→ success。
 */
export async function uploadMoCloudPhoto(
  file: File,
  targets: MoUploadTargets,
  onPhase: (patch: MoUploadPatch) => void,
): Promise<MoPhotoUploadResult> {
  onPhase({ status: 'processing', progress: 0 })

  let payload = file
  // 压缩前先把**原图**的 EXIF 读出来：Canvas/WASM 重编码会把 EXIF 整段丢掉，而官网
  // 要靠它落拍摄参数（相机/镜头/光圈/快门/ISO/焦距/软件/方向）、地点信息与基本信息，
  // 对齐自部署上传的口径（multipart `exif_json`）。不压缩时不必多读一遍——那种情况下
  // 官网自己就能从上传字节里读到完整的 EXIF。
  let exif = targets.compressEnabled ? await extractExifToJson(file) : null
  if (targets.compressEnabled) {
    payload = await compressImage(payload, {
      mode: 'compress',
      format: targets.compressionFormat,
    })
  }
  if (targets.stripGPS) {
    payload = await stripGpsData(payload)
    // 字节里的 GPS 剥掉了，`exif_json` 里那份也必须跟着去掉：否则官网会把地点从
    // 客户端 JSON 原样写回库里，用户勾的「移除位置」等于没生效。
    if (exif) exif = stripGpsFromExifJson(exif)
  }
  const sha256 = await calculateFileHash(payload)

  let imageId = ''
  let deduped = false
  try {
    const precheck = await precheckCloudImageUpload({ sha256, size: payload.size })
    if (precheck.dedup) {
      deduped = true
      imageId = precheck.image.id
    }
  } catch (precheckError: unknown) {
    // 官网未部署该接口（旧版本 404）或预检本身失败时静默回退普通直传；
    // 唯一例外是登录失效——后续直传必然也失败，直接抛给调用方。
    if (isCloudLoginRequired(precheckError)) throw precheckError
  }

  if (!deduped) {
    const result = await uploadCloudImage(
      payload,
      (progress) => onPhase({ status: 'uploading', progress }),
      {
        // 空对象（读不到任何 EXIF 标签）不发，避免把一段 "{}" 当成「客户端已提供
        // EXIF」而让官网跳过从字节里读取。
        exifJson: exif && Object.keys(exif).length > 0 ? JSON.stringify(exif) : undefined,
        stripGps: targets.stripGPS,
      },
    )
    imageId = result.image.id
  }

  onPhase({ status: 'success', progress: 1, deduped, photoId: imageId })

  // 整理目标单独处理：秒传命中的既有图片同样需要挂到新选的相册/故事上，
  // 而整理失败不该把上传判成失败。
  await applyMoUploadTargets(imageId, targets).catch((error: unknown) => {
    console.warn('MO云 上传后写回整理目标失败:', error)
  })

  return { photoId: imageId, deduped }
}
