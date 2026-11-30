export interface FilePreviewProvider {
  id: string
  name: string
  version: string
  entry: string
  formats: { extensions: string[] }[]
}

export interface FilePreviewProviders {
  providers: FilePreviewProvider[]
}

function previewURL(originalUrl: string, kind: string) {
  const url = new URL(originalUrl, window.location.href)
  if (!url.pathname.startsWith('/__local-library/original/')) throw new Error('FILE_PREVIEW_ASSET_UNAVAILABLE')
  url.pathname = url.pathname.replace('/__local-library/original/', `/__local-library/${kind}/`)
  return url
}

async function readResponse<T>(url: URL, signal: AbortSignal, body?: unknown): Promise<T> {
  const response = await fetch(url, { signal, cache: 'no-store', method: body === undefined ? 'GET' : 'POST', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
  if (!response.ok) throw new Error(await response.text())
  return response.json() as Promise<T>
}

export const filePreviewApi = {
  providers(originalUrl: string, signal: AbortSignal): Promise<FilePreviewProviders> {
    return readResponse(previewURL(originalUrl, 'file-preview-formats'), signal)
  },
  invoke(originalUrl: string, provider: FilePreviewProvider, method: string, params: unknown, signal: AbortSignal): Promise<unknown> {
    const url = previewURL(originalUrl, 'file-preview')
    url.searchParams.set('plugin', provider.id)
    return readResponse(url, signal, { pluginVersion: provider.version, method, params })
  },
}
