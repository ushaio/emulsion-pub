import { loadOfficialSession } from './cloud-session'
import { OFFICIAL_CLIENT_HEADERS } from './client-source'
import { notifyCloudAuthFailure } from '@/lib/cache/cloud-data-invalidation'
import type { Photo } from '@/types/index'

/** MO 云元数据直连官网；图片通过会话隔离的 Wails 资产通道鉴权读取。 */

export interface CloudImageItem {
  id: string
  fileName: string
  contentType: string
  size: number
  createdAt: string
  url: string
  externalAccess: boolean
  publicUrl: string | null
  requiresAuth: true
  /**
   * 存储源直链（对象存储公开域名 + 对象键）。官网系统设置里打开「云照片直链」开关
   * （`CLOUD_DIRECT_URL_ENABLED`）且该桶配了公开域名时才有值，缺省为 null/缺失。
   * 有值时它就是对象本身的可公开地址，`url` 会直接用它而不再经过本机 Go 代理。
   */
  directUrl?: string | null
  /**
   * 缩略图地址（官网上传时生成的 800px AVIF）。**旧版官网没有这个字段**，改造前的
   * 存量图与外部占位图同样为 null —— 一律回落 `url`（原图）。
   * 网格出图只该用它：原图是 4096px 的 AVIF，滚动时一屏几十张同时解码就是「不跟手」。
   */
  thumbnailUrl?: string | null
  /**
   * 非空表示 `thumbnailUrl` 是存储源直链（与 `directUrl` 同一开关、同一口径）：
   * 直接交给 <img>，浏览器可长期缓存；null 表示 `thumbnailUrl` 是官网本站地址，
   * 桌面端要改写成会话隔离的本地代理地址才能取。
   */
  directThumbnailUrl?: string | null
  /** 站点元数据（CloudPhotoSite）；旧版官网无该字段时为 null。 */
  site?: CloudSiteMeta | null
  /** Desktop-only scope; never accepted as an official API credential. */
  cloudScope: string
}

/**
 * 照片站点元数据（CloudPhotoSite）：资源库整理与个人站展示共用的维度。
 * tags 为去重后的标签数组；published 与 externalAccess 正交。
 */
export interface CloudSiteMeta {
  title: string | null
  tags: string[]
  featured: boolean
  published: boolean
  /** 用户评分 0–5（0 = 未评分），与本地资源库对齐。旧版官网无该键。 */
  rating?: number
  /** 颜色标记（'' | red | orange | yellow | green | blue | purple）。旧版官网无该键。 */
  colorLabel?: string
  width: number | null
  height: number | null
  takenAt: string | null
  cameraMake: string | null
  cameraModel: string | null
  /**
   * 镜头与拍摄参数（官网 `CloudPhotoSite` 的 EXIF 列）：旧版官网没有这些键，一律可选。
   * `focalLength` 是数值 mm（自部署 `Photo.focalLength` 存的是 `50 mm` 描述串，
   * 映射成 Photo 时再补单位）；`aperture` / `shutterSpeed` 两侧都是 EXIF 原始描述串。
   */
  lensMake?: string | null
  lensModel?: string | null
  iso?: number | null
  focalLength?: number | null
  aperture?: string | null
  shutterSpeed?: string | null
  software?: string | null
  /** 拍摄原图方向 1–8；浏览器侧压缩会把方向烘进像素，这值只作展示。 */
  orientation?: number | null
  /** GPS 原始 JSON 串 `{ latitude, longitude, altitude, dateStamp }`。 */
  gps?: string | null
  dominantColors: string[]
}

export interface CloudSiteTagCount {
  tag: string
  count: number
}

export interface CloudSitePhotoPage {
  items: CloudImageItem[]
  total: number
  page: number
  pageSize: number
  /** 存量图中尚未提取站点元数据的数量；经 backfillCloudPhotoSites 分批清零。 */
  backfillPending: number
}

export interface CloudUsage {
  usedBytes: number
  quotaBytes: number
  /** 专属配额的截止日期（YYYY-MM-DD）；旧版本官网的 usage 不含该字段。 */
  quotaExpiresAt?: string | null
  /** 云上传是否已被管理员冻结；旧版本官网的 usage 不含该字段。 */
  frozen?: boolean
}

export interface CloudImagePage {
  items: CloudImageItem[]
  total: number
  page: number
  pageSize: number
  usage: CloudUsage
}

export interface CloudUploadResult {
  image: CloudImageItem
  usage: CloudUsage
}

/**
 * 配额摘要（含手动领取信息）。官网 /api/cloud/quota 与领取接口返回同一结构，
 * 侧栏的「MO云空间容量」组件据此决定是展示进度还是给出领取入口。
 */
export type CloudActivityAction =
  | { type: 'claim-quota'; quotaBytes: number; expiresAt: string | null }
  | { type: 'open-cloud-library' }
  | { type: 'open-official-site'; path: '/pricing' | '/download' | '/docs' }
  | { type: 'none' }

export interface CloudActivity {
  id: string
  kind: string
  priority: number
  title: string
  description: string
  startsAt: string | null
  endsAt: string | null
  dismissible: boolean
  action: CloudActivityAction
  updatedAt: string
}

export interface CloudQuotaSummary {
  usedBytes: number
  quotaBytes: number
  /** 专属配额的截止日期（YYYY-MM-DD）；null 表示长期有效或未配置截止日期。 */
  quotaExpiresAt: string | null
  /** 云上传是否已被管理员冻结。 */
  frozen: boolean
  /** 尚未领取新用户配额（账号初始 0 空间）：区分「没领过」与「领过但已到期」。 */
  quotaUnclaimed: boolean
  /** 当前是否可以领取新用户配额（尚未领取、领取规则有效且账号未被冻结）。 */
  claimable: boolean
  /** 领取后可获得的字节数；不可领取时为 null。 */
  claimQuotaBytes: number | null
  /** 领取后的截止日期；空串表示长期有效，不可领取时为 null。 */
  claimExpiresAt: string | null
}

/** 单次请求允许的图片数量上限（官网默认 20MB/张，这里只做前端预检的好心提示）。 */
export const CLOUD_MAX_FILE_BYTES = 20 * 1024 * 1024

/** MO云 接口错误：保留官网返回的 code，便于 UI 区分配额、体积、登录失效。 */
export class OfficialCloudError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status: number) {
    super(message)
    this.name = 'OfficialCloudError'
    this.code = code
    this.status = status
  }
}

/** 未登录官方账号（或会话已失效）时统一用这个 code，调用方据此引导登录。 */
export const CLOUD_LOGIN_REQUIRED = 'LOGIN_REQUIRED'

export function isCloudLoginRequired(error: unknown): boolean {
  return error instanceof OfficialCloudError
    ? error.code === CLOUD_LOGIN_REQUIRED || error.status === 401
    : false
}

/**
 * 「真实 401 / 会话变更」统一从这里抛出：置位失效闩锁并作废全部云端数据。
 *
 * 只用于「服务端已明确判定本次会话不可用」的端点：本地无会话（!token || !base
 * || !scope）的前置检查不走这里——那是「本来就没登录」，不是新信息，
 * 失效由 OfficialAuthContext 负责。
 */
function loginRequiredError(code: string, message: string): OfficialCloudError {
  notifyCloudAuthFailure()
  return new OfficialCloudError(code, message, 401)
}

interface CloudResponse<T> {
  success?: boolean
  data?: T
  code?: string
  error?: string
}

async function request<T>(path: string, init: RequestInit = {}, map?: (data: T, scope: string) => T, expectedScope?: string): Promise<T> {
  const session = await loadOfficialSession()
  const base = session?.base_url?.replace(/\/+$/, '')
  const token = session?.token
  const scope = session?.cloud_scope ?? ''
  if (expectedScope && expectedScope !== scope) throw loginRequiredError('SESSION_CHANGED', '官方账号已变更，请刷新资源库')
  if (!token || !base || !scope) {
    throw new OfficialCloudError(CLOUD_LOGIN_REQUIRED, 'MO云 需要先登录官方账号', 401)
  }
  let response: Response
  try {
    response = await fetch(`${base}${path}`, {
      ...init,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers: { ...OFFICIAL_CLIENT_HEADERS, ...(init.headers ?? {}), Authorization: `Bearer ${token}` },
    })
  } catch {
    throw new OfficialCloudError('NETWORK_ERROR', '无法连接 MO云 服务器', 0)
  }
  const body = (await response.json().catch(() => ({}))) as CloudResponse<T>
  if (response.status === 401) {
    throw loginRequiredError(CLOUD_LOGIN_REQUIRED, '官方登录已过期，请重新登录')
  }
  if (!response.ok || body.success === false || body.data === undefined) {
    throw new OfficialCloudError(
      body.code ?? 'REQUEST_FAILED',
      body.error ?? `MO云 请求失败（${response.status}）`,
      response.status,
    )
  }
  const current = await loadOfficialSession()
  if (current?.cloud_scope !== scope) {
    throw loginRequiredError('SESSION_CHANGED', '官方账号已变更，请刷新资源库')
  }
  return map ? map(body.data, scope) : body.data
}

function authenticatedCloudImage(image: CloudImageItem, scope: string): CloudImageItem {
  if (image.requiresAuth !== true || typeof image.externalAccess !== 'boolean') {
    throw new OfficialCloudError('UPGRADE_REQUIRED', '请先升级官网的 MO云 文件服务', 409)
  }
  const path = '/__mo-cloud/' + encodeURIComponent(scope) + '/' + encodeURIComponent(image.id) + '/content'
  const proxyUrl = new URL(path, window.location.href).toString()
  // 官网开了云照片直链时，包络里会额外带 directUrl（对象存储的公开地址、长期有效）：
  // 直接拿它当 <img> 的 src，不再让本机 Go 代理去官网转发字节。缺省（旧官网 / 开关关闭 /
  // 桶没配公开域名）保持原行为——本地会话隔离代理。requiresAuth 仍是官网版本闸门，不动它。
  const directUrl = typeof image.directUrl === 'string' && image.directUrl.length > 0 ? image.directUrl : null
  // 缩略图同理：直链模式下官网给的是对象存储公开地址，直接交给 <img>；否则改写成
  // 本地会话隔离代理（Go 侧只放行 /content 与 /thumbnail 两种下游路径）。
  // 官网没给 thumbnailUrl（旧官网 / 改造前的存量图 / 外部占位图）时留 null，
  // mapCloudImageToPhoto 会回落原图——与改造前逐字一致。
  const directThumbnailUrl = typeof image.directThumbnailUrl === 'string' && image.directThumbnailUrl.length > 0
    ? image.directThumbnailUrl
    : null
  const thumbProxyUrl = new URL('/__mo-cloud/' + encodeURIComponent(scope) + '/' + encodeURIComponent(image.id) + '/thumbnail', window.location.href).toString()
  const thumbnailUrl = directThumbnailUrl
    ?? (typeof image.thumbnailUrl === 'string' && image.thumbnailUrl.length > 0 ? thumbProxyUrl : null)
  return {
    ...image,
    cloudScope: scope,
    url: directUrl ?? proxyUrl,
    thumbnailUrl,
    directThumbnailUrl,
    publicUrl: image.externalAccess ? image.publicUrl : null,
  }
}

export function getCloudImage(id: string, expectedScope: string): Promise<CloudImageItem> {
  return request<CloudImageItem>('/api/cloud/images/' + encodeURIComponent(id), {}, authenticatedCloudImage, expectedScope)
}

export function setCloudImageAccess(id: string, externalAccess: boolean, expectedScope: string): Promise<CloudImageItem> {
  return request<CloudImageItem>('/api/cloud/images/' + encodeURIComponent(id) + '/access', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ externalAccess }),
  }, authenticatedCloudImage, expectedScope)
}

/** 云相册图片列表（官网按上传时间倒序分页）。 */
export function listCloudImages(params: { page?: number; pageSize?: number } = {}): Promise<CloudImagePage> {
  const page = Math.max(1, Math.floor(params.page ?? 1))
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize ?? 24)))
  return request<CloudImagePage>('/api/cloud/images?page=' + page + '&pageSize=' + pageSize, {}, (data, scope) => ({ ...data, items: data.items.map(image => authenticatedCloudImage(image, scope)) }))
}

/**
 * 上传时随字节一起提交的元数据。
 *
 * 为什么要在客户端读 EXIF：浏览器侧压缩（Canvas 解码 + WASM 重编码）会把 EXIF
 * 整段丢掉，官网从字节里就再也读不到拍摄参数/地点。自部署上传早就是这个契约
 * （multipart `exif_json`），MO云 也照此对齐。
 */
export interface CloudUploadExtras {
  /** 压缩前从**原图**读到的 EXIF（JSON 串，形状同官网 `parseExifJson` 的入参）。 */
  exifJson?: string
  /** 用户勾了「移除位置」：官网据此把服务端读到的 GPS 也一并丢掉。 */
  stripGps?: boolean
}

/**
 * 上传一张图片到云相册。用 XHR 而不是 fetch：需要上传进度，
 * 而 fetch 至今没有上传侧进度事件。
 */
export async function uploadCloudImage(
  file: File,
  onProgress?: (ratio: number) => void,
  extras?: CloudUploadExtras,
): Promise<CloudUploadResult> {
  const session = await loadOfficialSession()
  const base = session?.base_url?.replace(/\/+$/, '')
  const token = session?.token
  const scope = session?.cloud_scope ?? ''
  if (!token || !base || !scope) {
    throw new OfficialCloudError(CLOUD_LOGIN_REQUIRED, 'MO云 需要先登录官方账号', 401)
  }
  const form = new FormData()
  form.append('file', file, file.name)
  if (extras?.exifJson) form.append('exif_json', extras.exifJson)
  if (extras?.stripGps) form.append('strip_gps', 'true')

  return new Promise<CloudUploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${base}/api/cloud/images`)
    xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total)
    }
    xhr.onerror = () => reject(new OfficialCloudError('NETWORK_ERROR', '无法连接 MO云 服务器', 0))
    xhr.onabort = () => reject(new OfficialCloudError('ABORTED', '上传已取消', 0))
    xhr.onload = async () => {
      const body = (() => {
        try {
          return JSON.parse(xhr.responseText) as CloudResponse<CloudUploadResult>
        } catch {
          return {} as CloudResponse<CloudUploadResult>
        }
      })()
      if (xhr.status === 401) {
        reject(loginRequiredError(CLOUD_LOGIN_REQUIRED, '官方登录已过期，请重新登录'))
        return
      }
      if (xhr.status >= 200 && xhr.status < 300 && body.success !== false && body.data) {
        try {
          const current = await loadOfficialSession()
          if (current?.cloud_scope !== scope) throw loginRequiredError('SESSION_CHANGED', '官方账号已变更，请刷新资源库')
          resolve({ ...body.data, image: authenticatedCloudImage(body.data.image, scope) })
        } catch (error) { reject(error) }
        return
      }
      reject(
        new OfficialCloudError(
          body.code ?? 'UPLOAD_FAILED',
          body.error ?? `上传失败（${xhr.status}）`,
          xhr.status,
        ),
      )
    }
    xhr.send(form)
  })
}

/** 删除一张云相册图片（官网只有 owner 能删）。 */
export function deleteCloudImage(id: string, expectedScope?: string): Promise<{ usage: CloudUsage }> {
  return request<{ usage: CloudUsage }>(`/api/cloud/images/${id}`, { method: 'DELETE' }, undefined, expectedScope)
}

/**
 * 秒传预检结果（契约 §3.3）。dedup=true 时官网直接复用同用户同哈希的
 * R2 对象并返回既有图片，客户端不必再传字节；usage 是否随行官网说了算，
 * 缺席时调用方以「上传结束后的配额刷新」兜底。
 */
export type CloudPrecheckResult =
  | { dedup: true; image: CloudImageItem; usage?: CloudUsage }
  | { dedup: false }

/**
 * 上传前秒传预检（POST /api/cloud/images/hash-precheck）。
 *
 * sha256 必须是**最终上传负载**（压缩/剥离处理后的字节）的哈希：官网按
 * 接收到的对象字节落库 CloudImage.sha256，两侧口径一致秒传才命中。
 * 官网未部署该接口（旧版本，404）时本函数抛错，由调用方回退普通直传——
 * 旧官网 + 新客户端的组合行为与旧客户端完全相同（契约 §3.3）。
 */
export function precheckCloudImageUpload(payload: { sha256: string; size: number }): Promise<CloudPrecheckResult> {
  return request<CloudPrecheckResult>('/api/cloud/images/hash-precheck', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }, (data, scope) => {
    const row = data as unknown as { dedup?: unknown; image?: CloudImageItem; usage?: CloudUsage }
    if (row.dedup === true && row.image) {
      const hit: CloudPrecheckResult = { dedup: true, image: authenticatedCloudImage(row.image, scope) }
      if (row.usage) (hit as { usage?: CloudUsage }).usage = row.usage
      return hit
    }
    return { dedup: false }
  })
}

/** Revalidate owner metadata and return the current session's authenticated asset URL. */
export async function refreshCloudImageUrl(id: string): Promise<{ url: string; expiresIn: number }> {
  const image = await request<CloudImageItem>('/api/cloud/images/' + encodeURIComponent(id), {}, authenticatedCloudImage)
  return { url: image.url, expiresIn: 0 }
}

/**
 * 读取配额摘要（用量 + 是否还能领取）。侧栏常驻组件用它取数：
 * 只为拿配额去拉一页图片，会连带读取用不到的图片元数据。
 *
 * 但 /quota 是后加的接口，尚未升级的官网会对它返回 404。此时退回资源库与上传面板
 * 同一套取数方式 —— `/api/cloud/images` 响应里的 usage（服务端按 CloudImage 行的
 * size 求和，与图库看到的是同一份口径），只取 1 张以减少元数据读取。
 * 代价是这条路径拿不到「手动领取」那部分信息，领取入口等官网升级后自动恢复。
 */
export async function getCloudQuota(): Promise<CloudQuotaSummary> {
  try {
    return await request<CloudQuotaSummary>('/api/cloud/quota')
  } catch (error: unknown) {
    if (!isQuotaEndpointMissing(error)) throw error
    const page = await listCloudImages({ page: 1, pageSize: 1 })
    return quotaSummaryFromUsage(page.usage)
  }
}

export function getCloudActivities(): Promise<{ items: CloudActivity[] }> {
  return request<{ items: CloudActivity[] }>('/api/cloud/activities')
}

/**
 * 上报「用户看过了这条公告」（action=VIEW）。
 *
 * 刻意与列表读取分开：GET /api/cloud/activities 是纯读接口，VIEW 只在详情弹窗
 * 真正打开时才记。调用方应 fire-and-forget——统计上报不该影响弹窗的打开速度，
 * 失败也不必提示用户（错过的只是一条阅读统计）。
 */
export function reportCloudActivityViewed(id: string): Promise<{ ok: true }> {
  return request<{ ok: true }>('/api/cloud/activities/' + encodeURIComponent(id) + '/view', {
    method: 'POST',
  })
}

function isQuotaEndpointMissing(error: unknown): boolean {
  return error instanceof OfficialCloudError && error.status === 404
}

/**
 * 从图片列表的 usage 拼出配额摘要：字段是 /api/cloud/quota 的真子集。
 * 领取相关信息一律按「不可领取」给出 —— 该路径不知道领取规则，界面只做说明、不给按钮。
 */
function quotaSummaryFromUsage(usage: CloudUsage): CloudQuotaSummary {
  const quotaBytes = Number.isFinite(usage.quotaBytes) ? usage.quotaBytes : 0
  return {
    usedBytes: Number.isFinite(usage.usedBytes) ? usage.usedBytes : 0,
    quotaBytes,
    quotaExpiresAt: usage.quotaExpiresAt ?? null,
    frozen: usage.frozen === true,
    // 这条路径区分不了「没领过」与「管理员把额度调成了 0」，只在额度确实为 0 时按未领取提示。
    quotaUnclaimed: quotaBytes <= 0,
    claimable: false,
    claimQuotaBytes: null,
    claimExpiresAt: null,
  }
}

/**
 * 手动领取新用户配额。与官网的自动领取同一套规则（额度 + 截止日期），
 * 但不受「自动领取」开关影响 —— 关掉自动发放正是用户需要自己来领的场景。
 * 已有配额、规则已截止或账号被冻结时官网会返回 409/403，错误文案直接透出。
 */
export function claimCloudQuota(): Promise<CloudQuotaSummary> {
  return request<CloudQuotaSummary>('/api/cloud/quota/claim', { method: 'POST' })
}

/** 导出给资源库适配层：把官网序列化的云图片改写为会话隔离的资产地址。 */
export function authenticateCloudImageItem(image: CloudImageItem, scope: string): CloudImageItem {
  return authenticatedCloudImage(image, scope)
}

/** 会话资产通道地址（桌面本地，勿写入任何文章内容/站点数据）。 */
export function cloudAssetUrl(imageId: string, scope: string): string {
  const path = '/__mo-cloud/' + encodeURIComponent(scope) + '/' + encodeURIComponent(imageId) + '/content'
  return new URL(path, window.location.href).toString()
}

/** 云图片 → 资源库 Photo 模型（MO云 的唯一映射，供列表/相册/胶卷/文章封面共用）。 */
export function mapCloudImageToPhoto(item: CloudImageItem): Photo {
  const site = item.site ?? null
  return {
    id: item.id,
    title: site?.title || item.fileName,
    url: item.url,
    // 网格/封面墙只该拉缩略图：原图是 4096px 的 AVIF，滚动时几十张同时解码会明显掉帧。
    // 官网没给缩略图（旧官网 / 存量图 / 外部占位图）时回落原图，行为与改造前一致。
    thumbnailUrl: item.thumbnailUrl ?? item.url,
    originFlag: 'mo-cloud',
    storageProvider: 'mo-cloud',
    cloudExternalAccess: item.externalAccess,
    cloudPublicUrl: item.publicUrl,
    cloudScope: item.cloudScope,
    width: site?.width ?? 1,
    height: site?.height ?? 1,
    size: item.size,
    isFeatured: site?.featured ?? false,
    // showFlag 语义对齐：站点内是否展示 = CloudPhotoSite.published
    showFlag: site?.published ?? true,
    rating: site?.rating ?? 0,
    colorLabel: site?.colorLabel ?? '',
    createdAt: item.createdAt,
    takenAt: site?.takenAt ?? undefined,
    cameraMake: site?.cameraMake ?? undefined,
    cameraModel: site?.cameraModel ?? undefined,
    lensModel: site?.lensModel ?? undefined,
    // 官网存数值 mm；自部署 Photo.focalLength 存 EXIF 描述串（`50 mm`）。补上单位，
    // 让两个来源在同一张信息栏里显示成同一种形态。
    focalLength: typeof site?.focalLength === 'number' ? `${site.focalLength} mm` : undefined,
    aperture: site?.aperture ?? undefined,
    shutterSpeed: site?.shutterSpeed ?? undefined,
    iso: typeof site?.iso === 'number' ? site.iso : undefined,
    orientation: typeof site?.orientation === 'number' ? site.orientation : undefined,
    software: site?.software ?? undefined,
    gps: site?.gps ?? undefined,
    dominantColors: site?.dominantColors ?? [],
    tags: site?.tags.join(',') ?? '',
    photoType: 'digital',
  }
}

export interface CloudAlbumDto {
  id: string
  name: string
  description: string | null
  location: string | null
  coverUrl: string | null
  coverPhotoId: string | null
  isPublished: boolean
  sortOrder: number
  photoCount: number
  createdAt: string
  updatedAt: string
  photos?: Photo[]
}

export interface CloudFilmRollDto {
  id: string
  name: string
  brand: string
  format: string
  iso: number
  frameCount: number
  notes: string | null
  shootDate: string | null
  endDate: string | null
  photoCount: number
  photoIds: string[]
  createdAt: string
  updatedAt: string
  photos?: Photo[]
}

export type CloudArticleKind = 'blog' | 'story'

export interface CloudArticleDto {
  id: string
  kind: CloudArticleKind
  title: string
  editorType: string
  contentEditorTypes: string[]
  tiptapContent: string
  tiptapContentJson: unknown
  milkContent: string | null
  category?: string
  tags?: string
  coverPhotoId?: string | null
  coverCrop?: unknown
  storyDate?: string | null
  photoIds?: string[]
  isPublished: boolean
  createdAt: string
  updatedAt: string
}

function mapCloudAlbum(album: Record<string, unknown>, scope: string): CloudAlbumDto {
  const coverPhotoId = (album.coverPhotoId as string | null) ?? null
  const photos = Array.isArray(album.photos)
    ? album.photos.map((item) => mapCloudImageToPhoto(authenticatedCloudImage(item as CloudImageItem, scope)))
    : undefined
  return {
    ...(album as unknown as CloudAlbumDto),
    coverUrl: coverPhotoId ? cloudAssetUrl(coverPhotoId, scope) : null,
    ...(photos ? { photos } : {}),
  }
}

function mapCloudRoll(roll: Record<string, unknown>, scope: string): CloudFilmRollDto {
  const photos = Array.isArray(roll.photos)
    ? roll.photos.map((item) => mapCloudImageToPhoto(authenticatedCloudImage(item as CloudImageItem, scope)))
    : undefined
  return {
    ...(roll as unknown as CloudFilmRollDto),
    ...(photos ? { photos } : {}),
  }
}

export function listCloudAlbums(): Promise<CloudAlbumDto[]> {
  return request<CloudAlbumDto[]>('/api/site/albums', {}, (data, scope) =>
    data.map((album) => mapCloudAlbum(album as unknown as Record<string, unknown>, scope)),
  )
}

export async function getCloudAlbum(id: string): Promise<(CloudAlbumDto & { photos: Photo[] }) | null> {
  try {
    return await request<CloudAlbumDto & { photos: Photo[] }>('/api/site/albums/' + encodeURIComponent(id), {}, (data, scope) =>
      mapCloudAlbum(data as unknown as Record<string, unknown>, scope) as CloudAlbumDto & { photos: Photo[] },
    )
  } catch (error) {
    if (error instanceof OfficialCloudError && error.status === 404) return null
    throw error
  }
}

export function createCloudAlbum(params: { name: string; description?: string | null; location?: string | null; isPublished?: boolean; sortOrder?: number }): Promise<CloudAlbumDto> {
  return request<CloudAlbumDto>('/api/site/albums', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
  }, (data, scope) => mapCloudAlbum(data as unknown as Record<string, unknown>, scope))
}

export function updateCloudAlbum(id: string, patch: { name?: string | null; description?: string | null; location?: string | null; isPublished?: boolean | null; sortOrder?: number | null }): Promise<CloudAlbumDto> {
  return request<CloudAlbumDto>('/api/site/albums/' + encodeURIComponent(id), {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  }, (data, scope) => mapCloudAlbum(data as unknown as Record<string, unknown>, scope))
}

export async function deleteCloudAlbum(id: string): Promise<void> {
  await request<null>('/api/site/albums/' + encodeURIComponent(id), { method: 'DELETE' })
}

export function addCloudAlbumPhotos(id: string, photoIds: string[]): Promise<CloudAlbumDto & { photos: Photo[] }> {
  return request<CloudAlbumDto & { photos: Photo[] }>('/api/site/albums/' + encodeURIComponent(id) + '/photos', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photoIds }),
  }, (data, scope) => mapCloudAlbum(data as unknown as Record<string, unknown>, scope) as CloudAlbumDto & { photos: Photo[] })
}

export function removeCloudAlbumPhoto(id: string, photoId: string): Promise<CloudAlbumDto & { photos: Photo[] }> {
  return request<CloudAlbumDto & { photos: Photo[] }>('/api/site/albums/' + encodeURIComponent(id) + '/photos/' + encodeURIComponent(photoId), {
    method: 'DELETE',
  }, (data, scope) => mapCloudAlbum(data as unknown as Record<string, unknown>, scope) as CloudAlbumDto & { photos: Photo[] })
}

export function setCloudAlbumCover(id: string, photoId: string): Promise<CloudAlbumDto> {
  return request<CloudAlbumDto>('/api/site/albums/' + encodeURIComponent(id) + '/cover', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photoId }),
  }, (data, scope) => mapCloudAlbum(data as unknown as Record<string, unknown>, scope))
}

export function listCloudFilmRolls(): Promise<CloudFilmRollDto[]> {
  return request<CloudFilmRollDto[]>('/api/site/film-rolls', {}, (data, scope) =>
    data.map((roll) => mapCloudRoll(roll as unknown as Record<string, unknown>, scope)),
  )
}

export async function getCloudFilmRoll(id: string): Promise<(CloudFilmRollDto & { photos: Photo[] }) | null> {
  try {
    return await request<CloudFilmRollDto & { photos: Photo[] }>('/api/site/film-rolls/' + encodeURIComponent(id), {}, (data, scope) =>
      mapCloudRoll(data as unknown as Record<string, unknown>, scope) as CloudFilmRollDto & { photos: Photo[] },
    )
  } catch (error) {
    if (error instanceof OfficialCloudError && error.status === 404) return null
    throw error
  }
}

export function createCloudFilmRoll(params: { name: string; brand?: string; format?: string; iso?: number; notes?: string | null; shootDate?: string | null }): Promise<CloudFilmRollDto> {
  return request<CloudFilmRollDto>('/api/site/film-rolls', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
  }, (data, scope) => mapCloudRoll(data as unknown as Record<string, unknown>, scope))
}

export function updateCloudFilmRoll(id: string, patch: { name?: string | null; brand?: string | null; format?: string | null; iso?: number | null; notes?: string | null; shootDate?: string | null }): Promise<CloudFilmRollDto> {
  return request<CloudFilmRollDto>('/api/site/film-rolls/' + encodeURIComponent(id), {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  }, (data, scope) => mapCloudRoll(data as unknown as Record<string, unknown>, scope))
}

export async function deleteCloudFilmRoll(id: string): Promise<void> {
  await request<null>('/api/site/film-rolls/' + encodeURIComponent(id), { method: 'DELETE' })
}

export function addCloudFilmRollPhotos(id: string, photoIds: string[]): Promise<CloudFilmRollDto & { photos: Photo[] }> {
  return request<CloudFilmRollDto & { photos: Photo[] }>('/api/site/film-rolls/' + encodeURIComponent(id) + '/photos', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photoIds }),
  }, (data, scope) => mapCloudRoll(data as unknown as Record<string, unknown>, scope) as CloudFilmRollDto & { photos: Photo[] })
}

export function removeCloudFilmRollPhoto(id: string, photoId: string): Promise<CloudFilmRollDto & { photos: Photo[] }> {
  return request<CloudFilmRollDto & { photos: Photo[] }>('/api/site/film-rolls/' + encodeURIComponent(id) + '/photos/' + encodeURIComponent(photoId), {
    method: 'DELETE',
  }, (data, scope) => mapCloudRoll(data as unknown as Record<string, unknown>, scope) as CloudFilmRollDto & { photos: Photo[] })
}

export function setCloudFilmRollOrder(id: string, photoIds: string[]): Promise<CloudFilmRollDto> {
  return request<CloudFilmRollDto>('/api/site/film-rolls/' + encodeURIComponent(id) + '/order', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photoIds }),
  }, (data, scope) => mapCloudRoll(data as unknown as Record<string, unknown>, scope))
}

export async function listCloudArticles(kind: CloudArticleKind): Promise<CloudArticleDto[]> {
  const rows = await request<CloudArticleDto[]>('/api/site/articles?kind=' + kind)
  return rows.map(normalizeCloudArticleDto)
}

/**
 * 官网 serializeArticle → BlogDto/StoryDto 消费形状：官网没有
 * contentEditorTypes 字段（由 editorType 推导），photoIds 兜底为数组。
 * 不补齐的话 BlogTab 的 normalizeBlog 会在 undefined.map 上抛 TypeError，
 * 表现成「保存失败」。
 */
function normalizeCloudArticleDto(row: CloudArticleDto): CloudArticleDto {
  const editorType = row.editorType === 'tiptap' ? 'tiptap' : 'milkdown'
  return {
    ...row,
    editorType,
    contentEditorTypes: Array.isArray(row.contentEditorTypes) && row.contentEditorTypes.length > 0
      ? row.contentEditorTypes
      : [editorType],
    photoIds: Array.isArray(row.photoIds) ? row.photoIds : [],
  }
}

export async function getCloudArticle(id: string): Promise<CloudArticleDto | null> {
  try {
    const row = await request<CloudArticleDto>('/api/site/articles/' + encodeURIComponent(id))
    return normalizeCloudArticleDto(row)
  } catch (error) {
    if (error instanceof OfficialCloudError && error.status === 404) return null
    throw error
  }
}

export async function createCloudArticle(kind: CloudArticleKind, body: Record<string, unknown>): Promise<CloudArticleDto> {
  const row = await request<CloudArticleDto>('/api/site/articles', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, ...body }),
  })
  return normalizeCloudArticleDto(row)
}

export async function updateCloudArticle(id: string, kind: CloudArticleKind, body: Record<string, unknown>): Promise<CloudArticleDto> {
  const row = await request<CloudArticleDto>('/api/site/articles/' + encodeURIComponent(id), {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, ...body }),
  })
  return normalizeCloudArticleDto(row)
}

export async function deleteCloudArticle(id: string): Promise<void> {
  await request<null>('/api/site/articles/' + encodeURIComponent(id), { method: 'DELETE' })
}

/** 文章/故事编辑所需的全部照片（分页拉全量）。 */
export async function listAllCloudPhotos(): Promise<Photo[]> {
  const out: Photo[] = []
  let page = 1
  for (;;) {
    const pageData = await listCloudSitePhotos({ page, pageSize: 50 })
    out.push(...pageData.items.map(mapCloudImageToPhoto))
    if (pageData.items.length === 0 || out.length >= pageData.total) break
    page += 1
  }
  return out
}


/**
 * 用户个人站点信息（/user/{username} 的站点级维护）。
 * 官网持久化在 UserSiteSetting 表；官网尚未部署 /api/site（旧版本）时
 * 由调用方回退到本地保存，语义与配额接口缺失时的降级一致。
 */
export interface OfficialSiteSettings {
  /** 站点级可见性：个人主页是否对外可见。与单条内容发布状态、文件外部访问正交。 */
  published: boolean
  /** 站点标题；null 表示前台回落为 @用户名。 */
  siteTitle: string | null
  /**
   * M3 扩展字段（官网 UserSiteSetting 扩列）：官网版本较旧、尚未返回这些
   * 字段时为 undefined（缺席即未支持，设置页据此隐藏对应编辑项）。
   */
  socialLinks?: OfficialSocialLink[] | null
  footerText?: string | null
  /** 访客评论总开关（决策 D2：仅官网注册用户可评论）。 */
  commentsEnabled?: boolean
  /** 新评论是否需要人工审核。 */
  commentsModeration?: boolean
  /**
   * —— 关于页内容（/user/<username>/about，站点关于页迁移扩列）：——
   * 官网版本较旧、尚未返回这些字段时为 undefined（缺席即未支持，
   * 设置页据此隐藏对应编辑项）。
   */
  aboutImage?: string | null
  aboutTitle?: string | null
  aboutSubtitle?: string | null
  aboutQuote?: string | null
  /** 简介正文；段落以空行分隔，访客关于页逐段渲染。 */
  aboutBio?: string | null
  contactEmail?: string | null
}

export function getOfficialSiteSettings(): Promise<OfficialSiteSettings> {
  return request<OfficialSiteSettings>('/api/site/settings')
}

export function updateOfficialSiteSettings(patch: {
  published?: boolean
  siteTitle?: string | null
  socialLinks?: OfficialSocialLink[] | null
  footerText?: string | null
  commentsEnabled?: boolean
  commentsModeration?: boolean
  aboutImage?: string | null
  aboutTitle?: string | null
  aboutSubtitle?: string | null
  aboutQuote?: string | null
  aboutBio?: string | null
  contactEmail?: string | null
}): Promise<OfficialSiteSettings> {
  return request<OfficialSiteSettings>('/api/site/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

// ── 站点管理（owner 侧）：概览 / 评论审核 / 友链 ──
// 契约见 mo-cloud-parity-plan.md §3.2：全部走 requireDirectCloudSession 的本人接口，
// request() 的会话校验（scope 绑定）与之等效。官网未部署对应路由时同样返回 404，
// 调用方按「官网版本较旧」降级（概览卡片回落配额接口、管理页给出提示）。

/** 社交链接（UserSiteSetting.socialLinks 的条目形状，对齐 web 端 SocialLink）。 */
export interface OfficialSocialLink {
  title: string
  url: string
  icon?: string
}

export type CloudCommentStatus = 'pending' | 'approved' | 'rejected'

/**
 * 待审评论（官网 CloudComment 序列化）。字段名对齐迁移② 的列名并做兼容归一：
 * 官网可能以 photoSiteId/authorName（Prisma 列名）或 photoId/author（自部署
 * CommentDTO 命名）输出，status 可能是大写枚举（PENDING/APPROVED/REJECTED）。
 */
export interface CloudCommentItem {
  id: string
  /** 所属照片（CloudPhotoSite）的 id。 */
  photoId: string
  /** 照片标题（便于审核定位）；官网未返回时为 null。 */
  photoTitle: string | null
  /** 评论者展示名（决策 D2：仅官网注册用户可评论，匿名访客只读）。 */
  author: string
  /** 评论者的官网用户 id；未返回时为 null。 */
  authorUserId: string | null
  content: string
  status: CloudCommentStatus
  ip: string | null
  createdAt: string
}

export interface CloudCommentPage {
  items: CloudCommentItem[]
  total: number
  page: number
  pageSize: number
}

function normalizeCloudCommentStatus(value: unknown): CloudCommentStatus {
  const text = String(value ?? '').toLowerCase()
  return text === 'approved' ? 'approved' : text === 'rejected' ? 'rejected' : 'pending'
}

function mapCloudComment(row: Record<string, unknown>): CloudCommentItem {
  return {
    id: String(row.id ?? ''),
    photoId: String(row.photoId ?? row.photoSiteId ?? ''),
    photoTitle: typeof row.photoTitle === 'string' ? row.photoTitle : null,
    author: String(row.author ?? row.authorName ?? ''),
    authorUserId: typeof row.authorUserId === 'string' ? row.authorUserId : null,
    content: String(row.content ?? ''),
    status: normalizeCloudCommentStatus(row.status),
    ip: typeof row.ip === 'string' ? row.ip : null,
    createdAt: String(row.createdAt ?? ''),
  }
}

/** 待审评论列表（官网按时间倒序分页；status 缺省返回全部）。 */
export function listCloudComments(params: { status?: CloudCommentStatus | ''; photoId?: string; page?: number; pageSize?: number } = {}): Promise<CloudCommentPage> {
  const page = Math.max(1, Math.floor(params.page ?? 1))
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize ?? 20)))
  const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
  if (params.status) query.set('status', params.status)
  if (params.photoId?.trim()) query.set('photoId', params.photoId.trim())
  return request<CloudCommentPage>('/api/site/comments?' + query.toString(), {}, (data) => ({
    ...data,
    items: (Array.isArray(data.items) ? data.items : []).map((item) => mapCloudComment(item as unknown as Record<string, unknown>)),
  }))
}

/** 审核一条评论（通过/拒绝）。 */
export function updateCloudCommentStatus(id: string, status: CloudCommentStatus): Promise<void> {
  return request<null>('/api/site/comments/' + encodeURIComponent(id), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  }).then(() => undefined)
}

/** 删除一条评论（owner 只能删自己站点下的评论）。 */
export async function deleteCloudComment(id: string): Promise<void> {
  await request<null>('/api/site/comments/' + encodeURIComponent(id), { method: 'DELETE' })
}

/**
 * 友链（官网 CloudFriendLink 序列化）。官网列名是 avatarUrl（迁移②），
 * 自部署 FriendDTO 用 avatar —— 分派层负责折算，这里只认 avatarUrl，
 * 读取时对 avatar 旧名做兼容。
 */
export interface CloudFriendLink {
  id: string
  name: string
  url: string
  description: string | null
  avatarUrl: string | null
  featured: boolean
  isActive: boolean
  sortOrder: number
  createdAt: string
  updatedAt: string
}

function mapCloudFriend(row: Record<string, unknown>): CloudFriendLink {
  return {
    id: String(row.id ?? ''),
    name: String(row.name ?? ''),
    url: String(row.url ?? ''),
    description: typeof row.description === 'string' ? row.description : null,
    avatarUrl: typeof row.avatarUrl === 'string' ? row.avatarUrl : typeof row.avatar === 'string' ? row.avatar : null,
    featured: row.featured === true,
    isActive: row.isActive !== false,
    sortOrder: Number(row.sortOrder) || 0,
    createdAt: String(row.createdAt ?? ''),
    updatedAt: String(row.updatedAt ?? ''),
  }
}

export function listCloudFriends(): Promise<CloudFriendLink[]> {
  return request<CloudFriendLink[]>('/api/site/friends', {}, (data) =>
    (Array.isArray(data) ? data : []).map((row) => mapCloudFriend(row as unknown as Record<string, unknown>)),
  )
}

export function createCloudFriend(params: {
  name: string
  url: string
  description?: string | null
  avatarUrl?: string | null
  featured?: boolean
  isActive?: boolean
  sortOrder?: number
}): Promise<CloudFriendLink> {
  return request<CloudFriendLink>('/api/site/friends', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
  }, (data) => mapCloudFriend(data as unknown as Record<string, unknown>))
}

export function updateCloudFriend(id: string, patch: {
  name?: string
  url?: string
  description?: string | null
  avatarUrl?: string | null
  featured?: boolean
  isActive?: boolean
  sortOrder?: number
}): Promise<CloudFriendLink> {
  return request<CloudFriendLink>('/api/site/friends/' + encodeURIComponent(id), {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  }, (data) => mapCloudFriend(data as unknown as Record<string, unknown>))
}

export async function deleteCloudFriend(id: string): Promise<void> {
  await request<null>('/api/site/friends/' + encodeURIComponent(id), { method: 'DELETE' })
}

/**
 * 友链排序。官网契约（§3.2）只有单条 PATCH，没有自部署的 /reorder 批量端点，
 * 因此按目标顺序逐条提交 sortOrder；某条失败即抛错，由调用方整体回滚重拉。
 */
export async function reorderCloudFriends(items: Array<{ id: string; sortOrder: number }>): Promise<void> {
  for (const item of items) {
    await updateCloudFriend(item.id, { sortOrder: item.sortOrder })
  }
}

/**
 * MO 站点概览聚合（GET /api/site/overview）。字段命名对齐自部署
 * services/overview.go 的 OverviewDTO 计数；官网未返回的字段为 undefined，
 * 概览卡片按能力渲染，不把缺席当 0 展示。
 */
export interface CloudOverviewRecentPhoto {
  id: string
  title: string
  url: string
  thumbnailUrl: string | null
  createdAt: string
}

export interface CloudOverviewRecentArticle {
  id: string
  title: string
  createdAt: string
  isPublished: boolean
}

export interface CloudOverview {
  photoCount?: number
  featuredCount?: number
  hiddenCount?: number
  photosThisMonth?: number
  albumCount?: number
  publishedAlbums?: number
  draftAlbums?: number
  filmRollCount?: number
  storyCount?: number
  publishedStories?: number
  draftStories?: number
  blogCount?: number
  publishedBlogs?: number
  draftBlogs?: number
  friendCount?: number
  commentCount?: number
  pendingComments?: number
  totalSize?: number
  /** 当年年份与逐日照片数（首页活动图数据源）。 */
  photoActivityYear?: number
  dailyPhotos?: Array<{ date: string; count: number }>
  /** 最近内容（官网已按 owner 会话输出 content 路径，这里折成本地代理地址）。 */
  recentPhotos?: CloudOverviewRecentPhoto[]
  recentStories?: CloudOverviewRecentArticle[]
  recentBlogs?: CloudOverviewRecentArticle[]
}

function optionalCount(value: unknown): number | undefined {
  const num = Number(value)
  return Number.isFinite(num) ? num : undefined
}

export function getCloudOverview(year?: number): Promise<CloudOverview> {
  const query = Number.isInteger(year) ? `?year=${year}` : ''
  return request<CloudOverview>(`/api/site/overview${query}`, {}, (data, scope) => {
    const row = data as unknown as Record<string, unknown>
    const out: CloudOverview = {}
    for (const key of Object.keys(row) as Array<keyof CloudOverview>) {
      const value = (row as Record<string, unknown>)[key]
      if (key === 'dailyPhotos' && Array.isArray(value)) {
        out.dailyPhotos = value as Array<{ date: string; count: number }>
        continue
      }
      if (key === 'recentPhotos' && Array.isArray(value)) {
        out.recentPhotos = (value as Array<Record<string, unknown>>).map(item => {
          const base = {
            id: String(item.id),
            title: String(item.title ?? ''),
            thumbnailUrl: typeof item.thumbnailUrl === 'string' ? item.thumbnailUrl : null,
            createdAt: String(item.createdAt ?? ''),
          }
          if (item.requiresAuth === true) {
            // 官网开了云照片直链时包络里会带 directUrl（对象存储公开地址）：直接用它，
            // 省掉本机代理转发；没有直链时仍走会话代理（页面 <img> 带不了 Bearer）。
            const direct = typeof item.directUrl === 'string' && item.directUrl.length > 0 ? item.directUrl : null
            if (direct) return { ...base, url: direct }
            const path = '/__mo-cloud/' + encodeURIComponent(scope) + '/' + encodeURIComponent(base.id) + '/content'
            return { ...base, url: new URL(path, window.location.href).toString() }
          }
          return { ...base, url: String(item.url ?? '') }
        })
        continue
      }
      if ((key === 'recentStories' || key === 'recentBlogs') && Array.isArray(value)) {
        const articles = (value as Array<Record<string, unknown>>).map(item => ({
          id: String(item.id),
          title: String(item.title ?? ''),
          createdAt: String(item.createdAt ?? ''),
          isPublished: item.isPublished === true,
        }))
        if (key === 'recentStories') out.recentStories = articles
        else out.recentBlogs = articles
        continue
      }
      const count = optionalCount(value)
      if (count !== undefined) (out as Record<string, unknown>)[key] = count
    }
    return out
  })
}

/**
 * 本人照片列表（含站点元数据与筛选），与自部署 GetPhotos 能力对齐：
 * tags 多枚取交集、featured 精选、search 文件名/标题包含。
 * 官网版本较旧（无 /api/site）时返回 404，调用方回退 listCloudImages。
 */
export function listCloudSitePhotos(params: { palette?: import('@mo-gallery/image-pipeline/colors').PaletteFilter; page?: number; pageSize?: number; tags?: string[]; featured?: boolean; search?: string; colorLabels?: string[]; ratingMin?: number; ratingMax?: number } = {}): Promise<CloudSitePhotoPage> {
  const page = Math.max(1, Math.floor(params.page ?? 1))
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize ?? 24)))
  const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
  if (params.tags?.length) query.set('tags', params.tags.join(','))
  if (params.featured === true) query.set('featured', 'true')
  if (params.search?.trim()) query.set('search', params.search.trim())
  if (params.colorLabels?.length) query.set('colorLabels', params.colorLabels.join(','))
  if (params.palette) {
    query.set('paletteColor', params.palette.color)
    query.set('paletteTolerance', String(params.palette.tolerance))
  }
  if (params.ratingMin != null) query.set('ratingMin', String(params.ratingMin))
  if (params.ratingMax != null) query.set('ratingMax', String(params.ratingMax))
  return request<CloudSitePhotoPage>('/api/site/photos?' + query.toString(), {}, (data, scope) => ({
    ...data,
    items: data.items.map((item) => authenticatedCloudImage(item, scope)),
  }))
}

export function updateCloudSitePhoto(id: string, patch: { title?: string | null; tags?: string[]; featured?: boolean; published?: boolean; rating?: number; colorLabel?: string }): Promise<CloudSiteMeta> {
  return request<CloudSiteMeta>('/api/site/photos/' + encodeURIComponent(id), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

/** 为存量云图片分批提取站点元数据；remaining 未清零前可继续调用。 */
export function backfillCloudPhotoSites(limit = 20): Promise<{ processed: number; remaining: number }> {
  return request<{ processed: number; remaining: number }>('/api/site/photos/backfill', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ limit }),
  })
}

/** 标签聚合（含计数，按使用次数倒序）。 */
export function listCloudSiteTags(): Promise<CloudSiteTagCount[]> {
  return request<CloudSiteTagCount[]>('/api/site/photos/tags')
}

// ── AI 生图（决策 D7：MO云 模式的服务端生图能力由官网提供）──

/**
 * AI 生图结果，与上传端点同包络（契约 §3.3）：官网调管理员配置的 provider
 * 服务端生成，产物直接落 R2 存为当前用户的 CloudImage 并计入配额。
 * usage 随行返回；官方版本较旧时可能缺席，调用方以配额刷新兜底。
 */
export interface CloudAiImageGeneration {
  image: CloudImageItem
  usage?: CloudUsage
}

/**
 * MO云 AI 生图（POST /api/ai/image-generations，auth+direct）。
 * 桌面端不再依赖自部署 web 的 /admin/editor-ai 生图通道。
 * `size`（如 1024x1024）官网会按 /^\d{3,4}x\d{3,4}$/ 校验后透传给 provider，
 * 旧版本站点忽略该字段，因此按需携带不会破坏旧站兼容；图生图（img2img，参考图
 * 必须是本人已有的一张云图）走 editCloudImage（/api/ai/image-edits）。
 * 官网未部署该端点（旧版本）时返回 404，由调用方给出可理解的提示。
 */
export function generateCloudImage(params: { prompt: string, size?: string }): Promise<CloudAiImageGeneration> {
  return request<CloudAiImageGeneration>('/api/ai/image-generations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  }, (data, scope) => {
    const row = data as unknown as { image?: CloudImageItem; usage?: CloudUsage }
    if (!row.image) throw new OfficialCloudError('REQUEST_FAILED', '官网未返回生图结果', 502)
    return { image: authenticatedCloudImage(row.image, scope), usage: row.usage }
  })
}

/** 字节数的人类可读写法（配额条与文件大小共用）。 */
export function formatCloudBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const value = bytes / 1024 ** exponent
  return `${value >= 10 || exponent === 0 ? Math.round(value) : value.toFixed(1)} ${units[exponent]}`
}

// ── AI 改图（决策 D7 的延伸：改图同样由官网提供，桌面端不直连 provider）──

/**
 * 一条派生关系（官网 `serializeDerivation`）：改图历史里 `image` 是产物，
 * 反查来源时 `image` 是源图。字段名与官网控制台账本逐字一致。
 */
export interface CloudImageDerivation {
  id: string
  kind: string
  provider: string
  model: string
  prompt: string
  imageSize: string
  createdAt: string
  image: CloudImageItem
}

interface CloudImageDerivationWire extends Omit<CloudImageDerivation, 'image'> {
  image: CloudImageItem
}

function authenticatedDerivation(row: CloudImageDerivationWire, scope: string): CloudImageDerivation {
  return { ...row, image: authenticatedCloudImage(row.image, scope) }
}

/**
 * AI 改图（POST /api/ai/image-edits，auth+direct）：以**本人已有的云图**为输入。
 * 图片只传 id —— 官网自己从对象存储取字节后转发给 provider，因此这里不涉及大图
 * 上传，也不受请求体大小限制。产物由官网直接落成一张新的 CloudImage（计入配额）
 * 并写一条派生关系；两张输入图都不被修改。
 *
 * 两张图的角色（与「图生图」一致）：`sourceImageId` 是**目标图** —— 要被按照 prompt
 * 修改的那张底图；`referenceImageId` 是可选的**参考图** —— 只提供风格 / 构图。
 *
 * 官网未部署该端点（旧版本）时返回 404，由调用方给出「等待官网升级」的可读提示。
 * 上游不支持图像编辑时官网返回 502 + `AI_PROVIDER_UNSUPPORTED`，错误文案已可照做。
 * 旧版官网不认 `referenceImageId`，此时退化为只按目标图改图（不会报错）。
 */
export function editCloudImage(params: { sourceImageId: string, referenceImageId?: string, prompt: string, size?: string }): Promise<CloudAiImageGeneration> {
  return request<CloudAiImageGeneration>('/api/ai/image-edits', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  }, (data, scope) => {
    const row = data as unknown as { image?: CloudImageItem, usage?: CloudUsage }
    if (!row.image) throw new OfficialCloudError('REQUEST_FAILED', '官网未返回改图结果', 502)
    return { image: authenticatedCloudImage(row.image, scope), usage: row.usage }
  })
}

/** 某张云图的全部改图（按时间倒序，官网上限 100 条）。 */
export function listCloudImageDerivations(sourceImageId: string): Promise<CloudImageDerivation[]> {
  return request<CloudImageDerivation[]>('/api/ai/image-derivations?sourceImageId=' + encodeURIComponent(sourceImageId), {}, (data, scope) => {
    const row = data as unknown as { items?: CloudImageDerivationWire[] }
    return (row.items ?? []).map((item) => authenticatedDerivation(item, scope))
  })
}

/** 某张云图来自哪张（没有派生关系时为 null）。 */
export function getCloudImageDerivationSource(imageId: string): Promise<CloudImageDerivation | null> {
  return request<CloudImageDerivation | null>('/api/ai/image-derivations?imageId=' + encodeURIComponent(imageId), {}, (data, scope) => {
    const row = data as unknown as { source?: CloudImageDerivationWire | null }
    return row.source ? authenticatedDerivation(row.source, scope) : null
  })
}
