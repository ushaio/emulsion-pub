/**
 * photos_context 工具：按照片 id 读真实的拍摄元数据（时间 / GPS / 器材 / 曝光）。
 *
 * 为什么需要它：用户从照片库挑几张照片发起「AI 创作」后，画面内容模型自己看得见
 * （图片随消息进了对话），但拍摄时间、地点、相机这些**事实**画面里没有——没有这个
 * 工具，模型只会编一个像真的。事实必须来自库里的真数据，编造在成文里是硬伤。
 *
 * 与 page-tools.ts 相同的两副面孔：
 *
 * - 内建 Agent：`buildPhotosTools()` 在 `editor-ai-local.ts` 里与文章工具合并注册；
 * - 外部 CLI（Claude Code / Codex / opencode / DSH）：Go 侧 desktop MCP 目录
 *   （`services/desktop_mcp.go`）宣传同名工具，`page-mcp-bridge.ts` 转发到这里执行。
 *
 * 两边的名称、描述与入参 schema 必须一致 —— 改一边必须同步另一边。
 *
 * id 解析顺序：先查本地资源库（`listAssets({ids})`，精确、带完整 EXIF），查不到的
 * 再退到云端照片（`GetAllPhotos()`，站点 / MO 云自适应）。两端都查不到的 id 如实
 * 报告 not found，绝不猜测。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'
import type { LocalAsset } from '@/features/library/local/types'
import { formatLibraryError, localLibraryApi } from '@/features/library/local/api'
import { formatWallClock } from './library-time'
import { GetAllPhotos } from '@/lib/api/desktop-library'
import type { Photo } from '@/types/index'

/** 工具名：与 Go 侧 MCP 目录（`mcp__desktop__photos_context`）一致。 */
export const PHOTOS_CONTEXT_TOOL = 'photos_context'

/** 一次最多查多少张：与 Go 侧 schema 的 maxItems 保持一致。 */
const MAX_PHOTO_IDS = 50

/** 与 Go 侧目录逐字一致的描述（`services/desktop_mcp.go` DesktopMCPPhotosContext）。 */
export const PHOTOS_CONTEXT_DESCRIPTION = [
  'Read the real capture metadata of photos by their ids: date and time taken (with timezone), GPS coordinates when present, camera make/model, lens, exposure (aperture, shutter, ISO, focal length), plus a ready-to-use image URL for each photo.',
  'Ids come from the conversation (the user selected photos before asking for an article).',
  'Call it before writing any photo fact — capture time, place, gear — into a caption, an article or an answer; a fact this tool does not return is a fact you do not have: mark it unknown or ask, never invent it.',
].join(' ')

export const PHOTOS_CONTEXT_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    ids: {
      type: 'array',
      items: { type: 'string' },
      maxItems: MAX_PHOTO_IDS,
      description: 'Photo ids from the conversation, in the order the user cares about.',
    },
  },
  required: ['ids'],
  additionalProperties: false,
}

/**
 * 注入到最后一条用户消息尾部的提示（与 page-tools 的 hint 同一个理由：不进 system，
 * 保住 prefix cache）。只在对话首条消息带照片 id 时才有意义，但注册是无条件的——
 * 多一句提示的代价，比「模型不知道有这个工具」小得多。
 *
 * 后半段是**回复规范**：事实工具的输出是给模型读的，不是给用户抄的。2026-10 实测里
 * 模型把「local library query failed: NO_ACTIVE_LIBRARY」原样写进了回复，用户看到的
 * 是一串内部错误——这里明确要求只用一句人话，且不重复。
 */
export const PHOTOS_CONTEXT_TOOL_HINT = [
  'When this conversation was started from a selection of photos (the first message lists photo ids), call the photos_context tool with those ids before writing anything about when, where or with what the photos were taken.',
  'Ids returned by library_search_assets are the same local asset ids and keep working here even when no library is open: when the user asks about photos by date, keyword or camera, search the library first and pass those ids here.',
  'This tool\'s output is for you, not for the user: keep capture facts to one plain phrase (time of day, camera) and never quote ids, JSON, error codes, error text or tool names. If it says the capture facts are unavailable, say that once in plain words (「这次拿不到拍摄信息」) and do not repeat it later in the conversation.',
].join(' ')

export interface PhotoFact {
  id: string
  source: 'local' | 'cloud'
  capturedAt?: string
  latitude?: number
  longitude?: string | number
  camera?: string
  lens?: string
  exposure?: string
  imageUrl?: string
  label?: string
}

function formatExposure(asset: LocalAsset): string | undefined {
  const exif = asset.exif
  if (!exif) return undefined
  const parts: string[] = []
  if (exif.focalLengthMm != null) parts.push(`${exif.focalLengthMm}mm`)
  if (exif.aperture != null) parts.push(`f/${exif.aperture}`)
  if (exif.shutterSeconds != null) parts.push(exif.shutterSeconds >= 1 ? `${exif.shutterSeconds}s` : `1/${Math.round(1 / exif.shutterSeconds)}s`)
  if (exif.iso != null) parts.push(`ISO ${exif.iso}`)
  return parts.length > 0 ? parts.join(' ') : undefined
}

export function localFact(asset: LocalAsset): PhotoFact {
  const camera = [asset.exif?.cameraMake, asset.exif?.cameraModel].filter(Boolean).join(' ') || undefined
  const fact: PhotoFact = {
    id: asset.id,
    source: 'local',
    capturedAt: asset.capturedAt,
    camera,
    lens: asset.exif?.lensModel,
    exposure: formatExposure(asset),
    imageUrl: asset.previewUrl || asset.originalUrl || asset.thumbnailUrl,
    label: asset.displayTitle || asset.fileName,
  }
  if (asset.exif?.latitude != null && asset.exif?.longitude != null) {
    fact.latitude = asset.exif.latitude
    fact.longitude = asset.exif.longitude
  }
  return fact
}

function cloudFact(photo: Photo): PhotoFact {
  const camera = [photo.cameraMake, photo.cameraModel].filter(Boolean).join(' ') || undefined
  const fact: PhotoFact = {
    id: photo.id,
    source: 'cloud',
    capturedAt: photo.takenAt ?? undefined,
    camera,
    lens: photo.lensModel,
    imageUrl: photo.url ?? photo.thumbnailUrl ?? undefined,
  }
  const exposure = [photo.focalLength, photo.aperture, photo.shutterSpeed, photo.iso != null ? `ISO ${photo.iso}` : '']
    .filter(Boolean).join(' ')
  if (exposure) fact.exposure = exposure
  // 云端 Photo.gps 是 "lat,lng" 字符串；拆开统一成数字呈现，拆不动就原样给出。
  if (typeof photo.gps === 'string' && photo.gps.trim()) {
    const [lat, lng] = photo.gps.split(',').map(part => Number.parseFloat(part.trim()))
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      fact.latitude = lat
      fact.longitude = lng
    } else {
      fact.longitude = photo.gps
    }
  }
  return fact
}

/** 云端全量照片的会话级缓存：兜底查询一次拉全库太贵，同一批 id 的追问不该再付一遍。 */
let cloudIndexCache: { at: number; byId: Map<string, Photo> } | null = null
const CLOUD_CACHE_TTL_MS = 5 * 60 * 1000

async function lookupCloud(ids: string[]): Promise<Map<string, Photo>> {
  const now = Date.now()
  if (!cloudIndexCache || now - cloudIndexCache.at > CLOUD_CACHE_TTL_MS) {
    // 未连接站点 / MO 云时 GetAllPhotos 会抛错：缓存不成立，由调用方按「查无」处理。
    const photos = await GetAllPhotos()
    const byId = new Map<string, Photo>()
    for (const photo of photos) byId.set(photo.id, photo)
    cloudIndexCache = { at: now, byId }
  }
  const found = new Map<string, Photo>()
  for (const id of ids) {
    const photo = cloudIndexCache.byId.get(id)
    if (photo) found.set(id, photo)
  }
  return found
}

function describeFact(fact: PhotoFact): string {
  const lines = [
    `photo ${fact.id} (${fact.source}):`,
    // 拍摄时间按 EXIF 原样（相机当地墙上时间）给；本地时刻的 addedAt 由检索工具给。
    `- captured: ${fact.capturedAt ? formatWallClock(fact.capturedAt) : 'unknown'} (camera time)`,
  ]
  if (fact.latitude != null && fact.longitude != null) {
    lines.push(`- gps: ${fact.latitude}, ${fact.longitude}`)
  } else if (fact.longitude != null && typeof fact.longitude === 'string') {
    lines.push(`- gps: ${fact.longitude}`)
  } else {
    lines.push('- gps: none')
  }
  lines.push(`- camera: ${fact.camera ?? 'unknown'}`)
  if (fact.lens) lines.push(`- lens: ${fact.lens}`)
  if (fact.exposure) lines.push(`- exposure: ${fact.exposure}`)
  if (fact.imageUrl) lines.push(`- image url: ${fact.imageUrl}`)
  if (fact.label) lines.push(`- label: ${fact.label}`)
  return lines.join('\n')
}

/**
 * 工具执行体：两副面孔共用。输出是给模型读的纯文本事实单；一个 id 都没查到时
 * 返回明确的 not found，让模型去问用户而不是开始编。
 *
 * 本地查询分两步：先按当前打开的库（`ListLocalAssets`，与界面同一份索引），失败或没查到
 * 再按 id 跨所有已登记的资源库找（`FindLocalLibraryAssetsByIDs`）。后者是 2026-10 实测里
 * 缺的那条路：用户从 library_search_assets 拿到 id 后并没有把库打开，于是
 * `NO_ACTIVE_LIBRARY` 让 photos_context 整条失败，模型只好回头说「没有激活的资源库，
 * 拿不到光圈快门」——现在库开着与否都不再影响按 id 查事实。
 */
export async function executePhotosContext(args: unknown): Promise<string> {
  const value = args && typeof args === 'object' ? args as Record<string, unknown> : {}
  const rawIds = Array.isArray(value.ids) ? value.ids : []
  const ids = [...new Set(rawIds.map(id => typeof id === 'string' ? id.trim() : '').filter(Boolean))].slice(0, MAX_PHOTO_IDS)
  if (ids.length === 0) return '没有查到任何照片：ids 为空。请带上对话里出现的照片 id 再调用。'

  const facts = new Map<string, PhotoFact>()
  // 查询失败与「查无」必须分开报告：混在一起时模型会自己编一个解释（2026-10-25
  // 反馈里那句「素材面板还没落盘到本地」就是这么来的），把真实原因如实带回去。
  const reasons: string[] = []
  try {
    const page = await localLibraryApi.listAssets({ ids, photosOnly: false })
    for (const asset of page.items) facts.set(asset.id, localFact(asset))
  } catch (error) {
    // 没有打开的资源库不是终点：下面还有跨库按 id 查，这里只记一句。
    reasons.push(`当前打开的资源库查不了（${errorMessage(error)}）`)
  }

  const missingLocally = ids.filter(id => !facts.has(id))
  if (missingLocally.length > 0) {
    try {
      const across = await localLibraryApi.findAssetsByIds(missingLocally)
      for (const hit of across.items) facts.set(hit.asset.id, localFact(hit.asset))
    } catch (error) {
      reasons.push(`按 id 在已登记的资源库里查找失败（${errorMessage(error)}）`)
    }
  }

  let cloudError = ''
  const stillMissing = ids.filter(id => !facts.has(id))
  if (stillMissing.length > 0) {
    try {
      const cloud = await lookupCloud(stillMissing)
      for (const [id, photo] of cloud) facts.set(id, cloudFact(photo))
    } catch (error) {
      cloudError = errorMessage(error)
    }
  }

  const found = ids.filter(id => facts.has(id)).map(id => describeFact(facts.get(id)!))
  const notFound = ids.filter(id => !facts.has(id))
  const parts: string[] = []
  if (found.length > 0) parts.push(found.join('\n\n'))
  if (notFound.length > 0) {
    parts.push(`not found (no such photo in the local libraries or the connected cloud): ${notFound.join(', ')}`)
  }
  if (facts.size === 0) {
    // 一个都没查到：把原因写清楚，但**不要**让模型把内部错误原文倒给用户。
    const why = [...reasons, cloudError ? `云端照片不可用（${cloudError}）` : '云端没有这次要查的 id'].join('；')
    return `没有查到这些照片的拍摄信息（${why}）。用一句人话向用户说明这次拿不到拍摄信息就好，不要提错误码、工具名或错误原文；不要猜测照片是否存在、也不要猜为什么。`
  }
  if (notFound.length > 0) {
    const why = reasons.concat(cloudError ? [`云端照片不可用（${cloudError}）`] : []).join('；')
    parts.push(`note: ${notFound.length} id(s) 没有查到${why ? `（${why}）` : ''}。用一句人话说明哪些没查到就好，不要提错误码、工具名或错误原文。`)
  }
  return parts.join('\n\n')
}

/** 从错误里取一句人话：宿主的 AppError 是 JSON，直接用原文会带出 code。 */
function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : error
  return formatLibraryError(raw)
}

/** 给内建模型装工具；与文章工具一样无条件注册（只读，误调一次只是白查一次）。 */
export function buildPhotosTools(): Record<string, EditorAiRuntimeTool> {
  return {
    [PHOTOS_CONTEXT_TOOL]: {
      description: PHOTOS_CONTEXT_DESCRIPTION,
      inputSchema: PHOTOS_CONTEXT_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executePhotosContext(value),
    },
  }
}
