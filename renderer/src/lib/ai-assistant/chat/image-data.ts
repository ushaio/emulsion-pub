/**
 * 图片 → 可交给 AI 的 data URL。
 *
 * 桌面端的本地素材只挂在 Wails 资源链上（`/__articles/…`、`/__local-library/…`，见
 * `services/asset_mux.go`），AI 服务端口读不到它们；所以凡是要把本地字节送进模型的地方，
 * 都得先在渲染层读成 data URL。
 *
 * 缩放口径与本地资源库的「描述」一致：长边 1024、JPEG 0.85 —— 够模型看清内容，
 * 又不至于把请求体撑爆。
 */

/** 送进模型前把图片缩到这条边以内。 */
export const ASSISTANT_IMAGE_MAX_EDGE = 1024

/** blob → 等比缩放 → JPEG data URL。 */
export function downscaleToDataUrl(blob: Blob, maxEdge = ASSISTANT_IMAGE_MAX_EDGE): Promise<string> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob)
    const image = new Image()
    image.onload = () => {
      try {
        const longest = Math.max(image.naturalWidth, image.naturalHeight)
        const scale = longest > maxEdge ? maxEdge / longest : 1
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
        const context = canvas.getContext('2d')
        if (!context) throw new Error('无法创建画布上下文')
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        resolve(canvas.toDataURL('image/jpeg', 0.85))
      } catch (error) {
        reject(error instanceof Error ? error : new Error('图片转码失败'))
      } finally {
        URL.revokeObjectURL(objectUrl)
      }
    }
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('图片解码失败'))
    }
    image.src = objectUrl
  })
}

/** 读同源资产 URL → 缩放 → data URL。 */
export async function fetchImageAsDataUrl(
  url: string,
  signal?: AbortSignal,
  maxEdge = ASSISTANT_IMAGE_MAX_EDGE,
): Promise<string> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`读取图片失败（${response.status}）`)
  const blob = await response.blob()
  return await downscaleToDataUrl(blob, maxEdge)
}

/** 用户选的本地文件 → 缩放 → data URL。 */
export function fileToDataUrl(file: File, maxEdge = ASSISTANT_IMAGE_MAX_EDGE): Promise<string> {
  return downscaleToDataUrl(file, maxEdge)
}
