import { MAX_ATTACHED_IMAGES } from './constants'

/** URL normalization only: this does not guarantee model access to an asset. */
export const HANDOFF_IMAGE_LIMIT = MAX_ATTACHED_IMAGES
export interface WorkbenchPhotoRef { url: string; thumbnailUrl?: string | null }
export interface WorkbenchHandoffImages { urls: string[]; skipped: number }

export function normalizeHandoffImage(path: string, siteUrl = ''): string | null {
  try {
    const candidate = path.trim()
    if (!candidate) return null
    const parsed = new URL(candidate, siteUrl.trim() || undefined)
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null
    return parsed.toString()
  } catch { return null }
}

export function toWorkbenchHandoffImages(
  photos: WorkbenchPhotoRef[], siteUrl: string, limit = HANDOFF_IMAGE_LIMIT,
): WorkbenchHandoffImages {
  const urls: string[] = []
  const max = Number.isFinite(limit) ? Math.min(MAX_ATTACHED_IMAGES, Math.max(0, Math.floor(limit))) : MAX_ATTACHED_IMAGES
  for (const photo of photos) {
    const url = normalizeHandoffImage(photo.url, siteUrl) || normalizeHandoffImage(photo.thumbnailUrl ?? '', siteUrl)
    if (url && urls.length < max) urls.push(url)
  }
  return { urls, skipped: photos.length - urls.length }
}

export const HANDOFF_PARAMS = ['q', 'image', 'images', 'agent', 'model', 'send', 'mode', 'newConversation', 'handoffId'] as const

export function buildWorkbenchHandoffUrl({ prompt, images = [], agent = '', model = '', autoSend = true }: {
  prompt: string; images?: string[]; agent?: string; model?: string; autoSend?: boolean
}): string {
  const params = new URLSearchParams({
    q: prompt, mode: 'chat', newConversation: '1', handoffId: crypto.randomUUID(),
  })
  if (autoSend) params.set('send', '1')
  if (agent) params.set('agent', agent)
  if (model) params.set('model', model)
  for (const url of toWorkbenchHandoffImages(images.map(url => ({ url })), '').urls) params.append('image', url)
  return `/ai-assistant?${params}`
}

export function readHandoffImages(params: URLSearchParams): string[] {
  const urls = params.has('image') ? params.getAll('image') : (params.get('images') ?? '').split(',')
  return toWorkbenchHandoffImages(urls.map(url => ({ url })), '').urls
}
