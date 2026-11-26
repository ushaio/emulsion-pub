export interface FilePreviewProvider {
  id: string
  name: string
  version: string
  formats: { extensions: string[]; kind: 'text' | 'markdown' }[]
}

export interface FilePreviewResult {
  kind: 'text' | 'markdown'
  content: string
  encoding: string
}

export interface FilePreviewProviders {
  providers: FilePreviewProvider[]
  maxInputBytes: number
  maxContentBytes: number
}

function previewURL(originalUrl: string, kind: string) {
  const url = new URL(originalUrl, window.location.href)
  if (!url.pathname.startsWith('/__local-library/original/')) throw new Error('FILE_PREVIEW_ASSET_UNAVAILABLE')
  url.pathname = url.pathname.replace('/__local-library/original/', `/__local-library/${kind}/`)
  return url
}

async function readResponse<T>(url: URL, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: 'no-store' })
  if (!response.ok) throw new Error(await response.text())
  return response.json() as Promise<T>
}

export const filePreviewApi = {
  providers(originalUrl: string, signal: AbortSignal): Promise<FilePreviewProviders> {
    return readResponse(previewURL(originalUrl, 'file-preview-formats'), signal)
  },
  preview(originalUrl: string, plugin: string, encoding: string, signal: AbortSignal): Promise<FilePreviewResult> {
    const url = previewURL(originalUrl, 'file-preview')
    url.searchParams.set('plugin', plugin)
    url.searchParams.set('encoding', encoding)
    return readResponse(url, signal)
  },
}
