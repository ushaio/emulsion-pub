/**
 * 文章图片资产：拉取时把远端照片字节落到本地 `assets/`（R8），发布时对缺图目标
 * 从本地字节补传（R9）。两者都以 `links.json` 的 `Link` 为真相（经 client-db 桥接）。
 *
 * 跨目标不通用：站点与 MO 云是两套云端照片库，id 不互通，因此每个目标各记一份
 * 「素材条目 → 远端照片 id」映射（`remotePhotoIds`），发布时按目标判定缺图。
 */
import {
  listDraftLinks,
  putDraftAsset,
  setDraftAssetCloudLink,
  type DraftLinkRecord,
  type DraftFileEntry,
} from '@/lib/db/client-db'
import { articleAssetUrl } from '@/lib/db/client-db'
import type { RemotePhoto } from './types'

/** 一条本地已落盘的素材及其各目标云端 id。 */
export interface LocalAsset {
  entryId: string
  fileName: string
  storedName?: string
  previewUrl?: string
  mimeType: string
  cloudPhotoId?: string
}

/** 由 links.json 记录折算成同步层要用的形状。 */
export function linkToLocalAsset(link: DraftLinkRecord): LocalAsset {
  return {
    entryId: link.EntryID,
    fileName: link.FileName || link.LocalName || link.EntryID,
    storedName: link.LocalName || undefined,
    previewUrl: link.PreviewURL || (link.LocalName ? articleAssetUrl(link.DraftKey, link.LocalName) : undefined),
    mimeType: link.MimeType || 'application/octet-stream',
    cloudPhotoId: link.CloudPhotoID || undefined,
  }
}

export async function listLocalAssets(key: string): Promise<LocalAsset[]> {
  return (await listDraftLinks(key)).map(linkToLocalAsset)
}

/** 稳定的素材条目 id：同一远端照片重复拉取时命中同一 `Link`，不重复落盘。 */
export function entryIdForRemotePhoto(photoId: string): string {
  return `remote_${photoId}`
}

function dataUrlToBytes(dataUrl: string): { mime: string; bytes: Uint8Array } | undefined {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return undefined
  const header = dataUrl.slice(0, comma)
  const payload = dataUrl.slice(comma + 1)
  const mime = header.startsWith('data:') ? header.slice(5).split(';')[0] : 'application/octet-stream'
  try {
    const binary = atob(payload)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return { mime, bytes }
  } catch {
    return undefined
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

async function fetchAsDataUrl(url: string): Promise<string> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`下载图片失败（HTTP ${response.status}）`)
  const blob = await response.blob()
  const buffer = new Uint8Array(await blob.arrayBuffer())
  const mime = blob.type || 'application/octet-stream'
  return `data:${mime};base64,${bytesToBase64(buffer)}`
}

/**
 * 把远端照片字节落到本地文章 `assets/`，返回可写入草稿 `files[]` 的条目。
 * 远端 url 解析失败（例如跨目标尚未搬运）时返回 undefined，不阻断整篇拉取。
 */
export async function cacheRemotePhotoLocally(
  key: string,
  photo: RemotePhoto,
  mimeHint = 'application/octet-stream',
): Promise<DraftFileEntry | undefined> {
  const url = photo.url || photo.thumbnailUrl || undefined
  if (!url) return undefined
  const entryId = entryIdForRemotePhoto(photo.id)
  const dataUrl = await fetchAsDataUrl(url)
  const parsed = dataUrlToBytes(dataUrl)
  const fileName = `${photo.id}${extensionForMime(parsed?.mime ?? mimeHint)}`
  const storedName = await putDraftAsset(key, entryId, fileName, dataUrl)
  const entry: DraftFileEntry = {
    id: entryId,
    fileName,
    // cloudPhotoId 记该目标的远端照片 id（R8：同一目标再次发布不重复上传）。
    cloudPhotoId: photo.id,
  }
  if (storedName) {
    entry.storedName = storedName
    entry.previewUrl = articleAssetUrl(key, storedName)
  }
  return entry
}

function extensionForMime(mime: string): string {
  const normalized = mime.toLowerCase()
  if (normalized.includes('png')) return '.png'
  if (normalized.includes('webp')) return '.webp'
  if (normalized.includes('avif')) return '.avif'
  if (normalized.includes('gif')) return '.gif'
  return '.jpg'
}

/** 读取本地素材字节为 File（供上传）。 */
export async function readLocalAssetFile(asset: LocalAsset, key: string): Promise<File> {
  const url = asset.previewUrl || (asset.storedName ? articleAssetUrl(key, asset.storedName) : '')
  if (!url) throw new Error(`素材「${asset.fileName}」没有本地字节`)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`读取本地素材失败（HTTP ${response.status}）`)
  const blob = await response.blob()
  return new File([blob], asset.fileName, { type: asset.mimeType || blob.type || 'application/octet-stream' })
}

/**
 * 发布到某目标时，从本地字节上传该目标缺失的图片并回填该目标的 `cloudPhotoId`。
 * 已有该目标 id 的素材跳过，不重复上传（R9）。
 *
 * 缺图判定只看调用方传入的该目标 `remotePhotoIds`（跨目标 id 不互通，故不能用
 * `Link.CloudPhotoID` 的单值直接判定）。
 *
 * 同时返回每个条目上传后的远端地址：正文里的 `/__articles/...` 必须换成它才能发布
 * （本地素材先落文章文件夹、发布时才上传，见 rewriteLocalAssetUrls）。
 */
export async function uploadMissingPhotos(
  key: string,
  assets: LocalAsset[],
  remotePhotoIds: Record<string, string>,
  upload: (file: File, asset: LocalAsset) => Promise<UploadedPhoto>,
  onProgress?: (done: number, total: number) => void,
): Promise<UploadedPhotos> {
  const photoIds: Record<string, string> = { ...remotePhotoIds }
  const urls: Record<string, string> = {}
  let done = 0
  for (const asset of assets) {
    // 该目标映射里已有这条素材 ⇒ 跳过，不重复上传。
    if (photoIds[asset.entryId]) {
      done += 1
      onProgress?.(done, assets.length)
      continue
    }
    const file = await readLocalAssetFile(asset, key)
    const uploaded = await upload(file, asset)
    photoIds[asset.entryId] = uploaded.photoId
    if (uploaded.url) urls[asset.entryId] = uploaded.url
    // 文章侧/索引侧同步一份云关联，供既有编辑器链路复用。
    await setDraftAssetCloudLink(key, asset.entryId, uploaded.photoId)
    done += 1
    onProgress?.(done, assets.length)
  }
  return { photoIds, urls }
}

/** 一次上传得到的远端身份：照片 id 与可直接用于正文的地址。 */
export interface UploadedPhoto {
  photoId: string
  url?: string
}

export interface UploadedPhotos {
  photoIds: Record<string, string>
  urls: Record<string, string>
}

/**
 * 把正文里指向本地素材的地址换成上传后的远端地址（milkdown 与 tiptap 正文共用）。
 *
 * 正文里的本地地址是 `/__articles/<key>/<storedName>`（写入时按 URL 组件转义）。
 * 只替换能在本次上传里拿到远端地址的条目；没上传的（例如目标上已有、这里跳过的）
 * 保持原样 —— 发布前它们已经由 cloudPhotoId 映射存在。
 */
export function rewriteLocalAssetUrls(
  content: string | null | undefined,
  key: string,
  assets: readonly LocalAsset[],
  remoteUrls: Record<string, string>,
): string | null | undefined {
  if (!content) return content
  let next = content
  for (const asset of assets) {
    const remote = remoteUrls[asset.entryId]
    if (!remote || !asset.storedName) continue
    // 转义与未转义两种写法都可能出现（正文可能被别的工具改过）。
    const variants = new Set([
      articleAssetUrl(key, asset.storedName),
      `/__articles/${key}/${asset.storedName}`,
      `/__articles/${encodeURIComponent(key)}/${asset.storedName}`,
    ])
    for (const local of variants) next = next.split(local).join(remote)
  }
  return next
}

export { bytesToBase64, dataUrlToBytes }
