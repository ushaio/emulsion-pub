// 编辑器内单图 AI 改图的 desktop 实现。
//
// 与 web 端是**两条独立的链路**，不要互相照抄：
//  - web 走服务端 HTTP（`/admin/editor-ai/edit-image`），密钥在 .env；
//  - desktop 走 Go 侧的本地端点（`/ai/edit-image`），密钥留在 Go 里不进前端。
//
// Go 那边专门为这件事开了一条**不落会话**的路：`/ai/generate` 强制要有
// conversationId 并往里面写 user + assistant 两条消息，用它改图会让 AI 对话列表
// 里堆满用户从没开过的对话。`/ai/edit-image` 只做「生成 → 存成相册 Photo → 返回地址」，
// 拿到的就是媒体卡能直接用的东西。
//
// 参考图的处理复用局部重绘那套（`readRepaintReference`）：编辑器里的图片地址可能是
// 相对路径、需要鉴权的本地库地址或远程 CDN，直接丢给 Go 去 fetch 未必读得到；先在前端
// 读成 data URL 最稳，也顺带把尺寸收进上游能接受的范围。

import { ensureAiPort } from '@/lib/ai-assistant/chat/utils'
import { readRepaintReference } from '@/lib/photo-repaint/client'
import type { ImageEditOptions } from '@mo-gallery/milkdown'

/** Go 侧 `/ai/edit-image` 的响应。字段与 EditorImageEditResult 一一对应。 */
interface DesktopImageEditResponse {
  photoId: string
  url: string
  thumbnailUrl?: string
  width: number
  height: number
}

/**
 * 「这张图」的参考源。
 *
 * 编辑器只知道 `src`（可能带 photoId 但那是站点 id，本地库未必认），所以这里优先用
 * `src` 的绝对地址去前端 fetch —— 本地库 / MO云 的地址由 Wails 中间件提供且自带鉴权，
 * 前端取得到，交给 Go 反而不一定。
 */
async function buildReferenceDataUrl(src: string): Promise<string> {
  const reference = await readRepaintReference({ originalUrl: src, mimeType: '', byteSize: 0 })
  return reference.dataUrl
}

/**
 * 建一份可传给共享编辑器的改图能力。
 *
 * 只在**已连接站点**时提供（`enabled`）：改图产物会落进站点相册，没登录就没有相册可落，
 * 与其让用户等十几秒再报错，不如根本不出现这个按钮。
 *
 * `resolveUrl` 是宿主自己的地址解析（相册里的图可能只存了相对路径，真实地址要靠
 * CDN / API base 拼出来）。参考图必须先解析成 fetch 得动的绝对地址 —— 编辑器给的
 * `src` 是文档里那一串，未必能直接取。
 */
export function createDesktopImageEdit(
  enabled: boolean,
  language: 'zh' | 'en',
  resolveUrl?: (src: string) => string,
): ImageEditOptions | undefined {
  if (!enabled) return undefined
  const zh = language === 'zh'
  return {
    run: async ({ prompt, reference, size, model }) => {
      const port = await ensureAiPort()
      if (!port) throw new Error(zh ? '本地 AI 服务未启动，请检查 AI 配置。' : 'Local AI service is not running. Check your AI settings.')

      const source = reference?.src ? (resolveUrl?.(reference.src) ?? reference.src) : ''
      const images = source ? [await buildReferenceDataUrl(source)] : []

      let response: Response
      try {
        response = await fetch(`http://127.0.0.1:${port}/ai/edit-image`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            ...(size ? { imageSize: size } : {}),
            ...(model ? { imageModel: model } : {}),
            ...(images.length ? { images } : {}),
          }),
        })
      } catch (cause) {
        throw new Error(cause instanceof Error ? cause.message : (zh ? '改图请求失败' : 'Image edit request failed'))
      }

      if (!response.ok) {
        const detail = (await response.text().catch(() => '')).trim()
        // Go 侧把「未配置图像模型 / 模型源不可用」标成 503，直接把它的话转给用户最省事
        // —— 那句提示已经是中文且指向设置，不需要前端再翻译一遍。
        throw new Error(detail || (zh ? `改图失败（${response.status}）` : `Image edit failed (${response.status})`))
      }

      const result = await response.json() as DesktopImageEditResponse
      if (!result?.url) throw new Error(zh ? '生成成功但图片地址不可用。' : 'Generated, but the image URL is unavailable.')
      return {
        url: result.url,
        ...(result.photoId ? { photoId: result.photoId } : {}),
        ...(result.width && result.height ? { width: result.width, height: result.height } : {}),
      }
    },
  }
}
