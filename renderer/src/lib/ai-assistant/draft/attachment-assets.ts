/**
 * 把对话附件写进文章文件夹。
 *
 * 聊天附件的本体只是「输入图」，应用给模型的地址形如
 * `http://127.0.0.1:<port>/ai/input-image/<id>`。它在本机可用，但不能留在文章里：
 * 端口随进程变化、发布后更不可能访问。成文落稿时按这个地址把字节复制进
 * `<文章文件夹>/assets/`，正文里的 src 换成 `/__articles/<key>/<name>`，
 * 同时登记一条素材关联（草稿 `files[]`）—— 之后预览、发布都按文章文件夹走。
 */
import {
  articleAssetUrl,
  putDraftAsset,
  type DraftFileEntry,
} from '@/lib/db/client-db'

/** 只认本机回环 + `/ai/input-image/<id>`，与 Go 侧 ReadImageInput 的判定口径一致。 */
const INPUT_IMAGE_URL_SOURCE = String.raw`https?://(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/ai/input-image/([A-Za-z0-9_-]+)`

export type InputImageRef = {
  /** 持久化输入图的 id（`AiInputImage.id`）。 */
  id: string
  /** 正文里出现过的该图地址（端口可能不同，按 id 归并）。 */
  urls: string[]
}

/** 找出正文里引用的对话附件，按图片 id 去重。 */
export function findInputImageRefs(markdown: string): InputImageRef[] {
  const pattern = new RegExp(INPUT_IMAGE_URL_SOURCE, 'g')
  const byId = new Map<string, Set<string>>()
  for (const match of markdown.matchAll(pattern)) {
    const id = match[1]
    const urls = byId.get(id) ?? new Set<string>()
    urls.add(match[0])
    byId.set(id, urls)
  }
  return [...byId].map(([id, urls]) => ({ id, urls: [...urls] }))
}

/** 把正文里指向某张输入图的所有地址换成文章内地址（同一张图可能出现多次）。 */
export function replaceInputImageUrls(markdown: string, id: string, replacement: string): string {
  const pattern = new RegExp(
    String.raw`https?://(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/ai/input-image/${escapeRegExp(id)}(?![A-Za-z0-9_-])`,
    'g',
  )
  return markdown.replace(pattern, replacement)
}

/**
 * 本地化成文里的对话附件：字节写进文章文件夹，正文换成文章内地址。
 *
 * 返回要随草稿保存的 `files[]` 条目——没有它，文章文件夹的孤儿清扫会把刚写下的
 * 字节当作没人引用而删掉，发布时也无从补传。
 */
export async function localizeDraftAttachments(
  key: string,
  markdown: string,
): Promise<{ markdown: string; files: DraftFileEntry[] }> {
  const refs = findInputImageRefs(markdown)
  if (refs.length === 0) return { markdown, files: [] }

  let next = markdown
  const files: DraftFileEntry[] = []
  for (const ref of refs) {
    const response = await fetch(ref.urls[0])
    if (!response.ok) throw new Error(`无法读取对话附件（HTTP ${response.status}）`)
    const blob = await response.blob()
    if (blob.size === 0) throw new Error('对话附件内容为空，无法保存到文章文件夹')
    const entryId = `ai_input_${ref.id}`
    // 文件名不带扩展名：Go 侧按 MIME 补齐，预览路由才能给出正确的 Content-Type。
    const storedName = await putDraftAsset(key, entryId, 'ai-photo', await blobToDataUrl(blob))
    if (!storedName) throw new Error('当前环境无法把对话附件写入文章文件夹')
    const localUrl = articleAssetUrl(key, storedName)
    next = replaceInputImageUrls(next, ref.id, localUrl)
    files.push({
      id: entryId,
      fileName: storedName,
      storedName,
      previewUrl: localUrl,
    })
  }
  return { markdown: next, files }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('读取对话附件失败'))
    }
    reader.onerror = () => reject(reader.error ?? new Error('读取对话附件失败'))
    reader.readAsDataURL(blob)
  })
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
