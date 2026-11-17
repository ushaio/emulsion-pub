import type { LocalAsset } from '@/features/library/local/types'
import { isVideoAsset } from '@/features/library/local/types'
import { localLibraryApi } from '@/features/library/local/api'
import { LIBRARY_THUMBNAIL_SHORT_EDGE } from '@/components/ui/library/zoom'

// Video posters are normally rendered by the Go side through the bundled
// ffmpeg (see local_library/poster.go): video decode must stay out of the
// WebView, whose renderer process crashes on mass HEVC/4K decoding. This
// canvas capture is the fallback for installs without a usable ffmpeg, and it
// only ever handles files the WebView can decode safely — small H.264.

/** The subset of an asset needed to capture and upload a poster frame. */
export type PosterTarget = Pick<LocalAsset, 'id' | 'originalUrl' | 'previewStatus' | 'category' | 'format' | 'modifiedAtNs' | 'byteSize'>

/**
 * 抓帧尺寸必须与 Go 侧的缩略图策略一致（`local_library/derivative.go` 的
 * `thumbnailShortEdge` / `thumbnailLongEdgeCap`）：**按短边**给像素，长边只做兜底。
 *
 * 只按长边封顶会让 16:9 视频的短边只剩 288px，而网格瓦片在 2x 屏上要 352 设备像素
 * ⇒ 放大后发虚。更重要的是，`adoptDerivativeFile` 会按同一份策略校验文件几何，
 * 尺寸对不上时缓存文件每个请求都会被判废、反复重取，而索引里早就写着 ready。
 *
 * 短边值取自网格缩放模块（`LIBRARY_THUMBNAIL_SHORT_EDGE = tile 上限 × DPR`），
 * 这样前端只有一处定义它。
 */
const POSTER_SHORT_EDGE = LIBRARY_THUMBNAIL_SHORT_EDGE
const POSTER_LONG_EDGE_CAP = 2048
const POSTER_JPEG_QUALITY = 0.86

/** 与 Go 的 `derivativeTargetSize` 同构：短边缩到目标，长边再套上限，绝不放大。 */
function posterTargetSize(width: number, height: number): { width: number; height: number } {
  let scale = 1
  const shortEdge = Math.min(width, height)
  if (shortEdge > POSTER_SHORT_EDGE) scale = POSTER_SHORT_EDGE / shortEdge
  let targetWidth = Math.max(1, Math.round(width * scale))
  let targetHeight = Math.max(1, Math.round(height * scale))
  const longEdge = Math.max(targetWidth, targetHeight)
  if (longEdge > POSTER_LONG_EDGE_CAP) {
    const clamp = POSTER_LONG_EDGE_CAP / longEdge
    targetWidth = Math.max(1, Math.round(targetWidth * clamp))
    targetHeight = Math.max(1, Math.round(targetHeight * clamp))
  }
  return { width: targetWidth, height: targetHeight }
}
// The WebView must not decode huge drone footage just for a thumbnail; those
// files get their poster from ffmpeg or not at all.
const POSTER_FRONTEND_MAX_BYTES = 500 * 1024 * 1024
// Decoding several large videos at once starves the WebView media pipeline;
// a small queue keeps grid warm-up polite.
const POSTER_CAPTURE_CONCURRENCY = 2

// Resolved once per session: when the backend has ffmpeg it owns all poster
// generation, and the frontend never decodes video for thumbnails again.
let frontendCaptureAllowed: Promise<boolean> | null = null
function shouldCaptureInFrontend(): Promise<boolean> {
  if (!frontendCaptureAllowed) {
    frontendCaptureAllowed = localLibraryApi.detectFFmpeg()
      .then((path) => !path)
      // A failed probe must not disable the fallback.
      .catch(() => true)
  }
  return frontendCaptureAllowed
}

let activeCaptures = 0
const captureQueue: Array<() => void> = []

async function acquireCaptureSlot(): Promise<() => void> {
  if (activeCaptures < POSTER_CAPTURE_CONCURRENCY) {
    activeCaptures += 1
    return releaseCaptureSlot
  }
  await new Promise<void>((resolve) => captureQueue.push(resolve))
  activeCaptures += 1
  return releaseCaptureSlot
}

function releaseCaptureSlot() {
  activeCaptures = Math.max(0, activeCaptures - 1)
  const next = captureQueue.shift()
  if (next) next()
}

// One attempt per (asset, content version): a failed capture is not retried
// until the file changes, so a broken video cannot loop forever in the grid.
const attemptedPosterKeys = new Set<string>()

/**
 * The POST target for a frontend-captured poster frame.
 *
 * Asset URLs carry `?library=<libraryId>`: reading a thumbnail is library-scoped,
 * while writing a poster still requires that library to be open, so this only
 * happens while the library is being browsed. Without the parameter there is no
 * target to post to, so the capture is skipped.
 */
function posterUploadURL(asset: PosterTarget): string {
  const libraryId = new URLSearchParams(asset.originalUrl.split('?')[1] || '').get('library')
  if (!libraryId) return ''
  return `/__local-library/poster/${asset.id}?library=${encodeURIComponent(libraryId)}`
}

function capturePosterFrame(video: HTMLVideoElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    const width = video.videoWidth
    const height = video.videoHeight
    if (!width || !height) {
      resolve(null)
      return
    }
    const { width: targetWidth, height: targetHeight } = posterTargetSize(width, height)
    const canvas = document.createElement('canvas')
    canvas.width = targetWidth
    canvas.height = targetHeight
    const context = canvas.getContext('2d')
    if (!context) {
      resolve(null)
      return
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', POSTER_JPEG_QUALITY)
  })
}

/**
 * Captures one frame of a video asset and uploads it as the grid thumbnail.
 * Returns true when the backend accepted the poster (the grid refreshes via
 * the asset_preview_updated event). Safe to call repeatedly: each asset
 * content version is captured at most once per session.
 */
export async function captureAndUploadVideoPoster(asset: PosterTarget): Promise<boolean> {
  if (!isVideoAsset(asset) || asset.previewStatus !== 'pending' || !asset.originalUrl) return false
  // ffmpeg on the backend renders every poster; oversized files are left for
  // it rather than risk the renderer on them.
  if (asset.byteSize > POSTER_FRONTEND_MAX_BYTES) return false
  if (!(await shouldCaptureInFrontend())) return false
  const key = `${asset.id}:${asset.modifiedAtNs}:${asset.byteSize}`
  if (attemptedPosterKeys.has(key)) return false
  attemptedPosterKeys.add(key)

  const release = await acquireCaptureSlot()
  const video = document.createElement('video')
  video.muted = true
  // metadata is enough: the seek below pulls the exact range it needs, while
  // auto would eagerly buffer and decode the whole file.
  video.preload = 'metadata'
  video.src = asset.originalUrl
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('poster capture timed out')), 15000)
      video.onloadedmetadata = () => { window.clearTimeout(timer); resolve() }
      video.onerror = () => { window.clearTimeout(timer); reject(new Error('poster source failed to load')) }
    })
    const seekTarget = Number.isFinite(video.duration) && video.duration > 0
      ? Math.min(1, video.duration / 3)
      : 0
    if (seekTarget > 0) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 5000)
        video.onseeked = () => { window.clearTimeout(timer); resolve() }
        video.currentTime = seekTarget
      })
    }
    const blob = await capturePosterFrame(video)
    if (!blob) return false
    const response = await fetch(posterUploadURL(asset), { method: 'POST', body: blob })
    return response.ok
  } catch {
    return false
  } finally {
    video.removeAttribute('src')
    video.load()
    release()
  }
}
