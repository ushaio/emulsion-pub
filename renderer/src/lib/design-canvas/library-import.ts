import { GetZineImageDataURL } from '@/../bindings/mo-gallery-desktop/app'

import { resolveAssetUrl } from '@/lib/api/core'
import type { LocalAsset } from '@/features/library/local/types'
import type { Photo } from '@/types/index'

/**
 * 把资源库里的图片取成「字节」再交给 store.importFiles，复用既有的
 * 「落盘 blob → 登记素材 → 放上画板」流程，而不是为图库另开一条落地路径。
 *
 * 远端字节不能简单 fetch 了事：云端原图在 CDN 域（跨源，可能带鉴权），
 * 本地图库走 desktop 的资源 mux。这里沿着 zine 导出/渲染已经验证过的顺序兜底：
 * 直连 → 主进程 `/__zine/image` 代理 → Wails `GetZineImageDataURL`。
 */

const PROXY_PREFIX = '/__zine/image?src='

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/heic': 'heic',
  'image/svg+xml': 'svg',
}

export interface LibraryImageOptions {
  name?: string
  /** 已知的 MIME（本地资源库会带），仅在文件头识别不出来时使用。 */
  mimeHint?: string
}

function isHttpSource(value: string): boolean {
  return /^https?:\/\//i.test(value)
}

/**
 * 代理回包有时是 application/octet-stream，而 importFiles 会按 `file.type` 过滤掉
 * 非 image/* 的文件 —— 所以必须靠文件头把真实类型捞回来，否则表现为「选了半天没反应」。
 */
function detectMime(bytes: Uint8Array): string | null {
  const at = (offset: number, signature: number[]) => signature.every((value, index) => bytes[offset + index] === value)
  if (at(0, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (at(0, [0x89, 0x50, 0x4e, 0x47])) return 'image/png'
  if (at(0, [0x47, 0x49, 0x46])) return 'image/gif'
  if (at(0, [0x42, 0x4d])) return 'image/bmp'
  if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp'
  if (at(4, [0x66, 0x74, 0x79, 0x70])) {
    const brand = String.fromCharCode(...bytes.subarray(8, 12))
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
    if (brand.startsWith('hei') || brand === 'mif1' || brand === 'msf1') return 'image/heic'
  }
  return null
}

async function resolveImageMime(blob: Blob, hint?: string): Promise<string> {
  if (blob.type.startsWith('image/')) return blob.type
  const header = new Uint8Array(await blob.slice(0, 16).arrayBuffer())
  const detected = detectMime(header)
  if (detected) return detected
  const hinted = (hint ?? '').trim().toLowerCase()
  if (hinted.startsWith('image/')) return hinted
  throw new Error('LIBRARY_IMAGE_UNKNOWN_TYPE')
}

function fileNameFor(name: string | undefined, mimeType: string): string {
  const extension = IMAGE_EXTENSIONS[mimeType] ?? 'jpg'
  const trimmed = (name ?? '').trim()
  if (!trimmed) return `library-image.${extension}`
  return /\.[a-z0-9]{2,5}$/i.test(trimmed) ? trimmed : `${trimmed}.${extension}`
}

async function readBlob(response: Response): Promise<Blob | null> {
  if (!response.ok) return null
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
  // 鉴权失效/代理打错路由时，回的是登录页或错误页，别把它当成图片存进项目。
  if (contentType.includes('text/html')) return null
  const blob = await response.blob()
  return blob.size > 0 ? blob : null
}

async function tryFetch(url: string): Promise<Blob | null> {
  try {
    return await readBlob(await fetch(url))
  } catch {
    return null
  }
}

async function loadImageBlob(source: string): Promise<Blob | null> {
  const direct = await tryFetch(source)
  if (direct) return direct
  if (isHttpSource(source)) {
    const proxied = await tryFetch(PROXY_PREFIX + encodeURIComponent(source))
    if (proxied) return proxied
  }
  try {
    // 最后一条路是主进程代取（返回 data URL）；纯浏览器里跑 vite 时没有这层桥。
    const dataUrl = await GetZineImageDataURL(source)
    if (dataUrl && dataUrl.startsWith('data:')) return await tryFetch(dataUrl)
  } catch {
    // 忽略：交给调用方按「加载失败」处理。
  }
  return null
}

/** 取回一张库图片并包成 File；失败抛错，由调用方决定怎么提示。 */
export async function loadLibraryImageFile(source: string, options: LibraryImageOptions = {}): Promise<File> {
  if (!source) throw new Error('LIBRARY_IMAGE_EMPTY_SOURCE')
  const blob = await loadImageBlob(source)
  if (!blob) throw new Error('LIBRARY_IMAGE_LOAD_FAILED')
  const mimeType = await resolveImageMime(blob, options.mimeHint)
  const bytes = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType })
  return new File([bytes], fileNameFor(options.name, mimeType), { type: mimeType })
}

/** 云端资源库选中项：优先原图，没有原图才退回缩略图。 */
export function photoToFile(photo: Photo): Promise<File> {
  const source = photo.url ? resolveAssetUrl(photo.url) : photo.thumbnailUrl ? resolveAssetUrl(photo.thumbnailUrl) : ''
  return loadLibraryImageFile(source, { name: photo.title ?? undefined })
}

/** 本地资源库选中项：originalUrl 是资源 mux 的直出地址，mimeType 可直接当提示。 */
export function localAssetToFile(asset: LocalAsset): Promise<File> {
  return loadLibraryImageFile(asset.originalUrl || asset.previewUrl || asset.thumbnailUrl, {
    name: asset.displayTitle || asset.fileName,
    mimeHint: asset.mimeType,
  })
}
