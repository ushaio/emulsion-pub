import type { PluginManifest, TransferHandle } from './types.js'
import { JsonRpcStdioTransport } from './transport.js'

export interface ImagePreviewFormat {
  extensions: string[]
  format: string
  mimeType: string
}
export interface ImagePreviewRequest {
  input: TransferHandle
  extension: string
  maxPreviewBytes: number
  maxPixels: number
}
/** A contiguous JPEG range in the current input, never a path or a URL. */
export interface ImagePreviewResult {
  mimeType: 'image/jpeg'
  offset: number
  length: number
  width: number
  height: number
}
export interface ImagePreviewContext {
  read(input: TransferHandle, offset: number, length: number): Promise<Uint8Array>
}
/** Uses the existing bidirectional JSON-RPC transport and host.transfer.read. */
export function serveImagePreviewPlugin(definition: {
  manifest: PluginManifest
  formats: ImagePreviewFormat[]
  extract(request: ImagePreviewRequest, context: ImagePreviewContext): ImagePreviewResult | Promise<ImagePreviewResult>
}): JsonRpcStdioTransport {
  const domain = definition.manifest.contributions?.find(c => c.domain === 'image-preview' && c.apiVersion === '1')
  if (!domain?.capabilities.includes('preview') || definition.manifest.permissions?.length) throw new Error('image-preview@1 preview with empty permissions required')
  const transport = new JsonRpcStdioTransport(process.stdin, process.stdout)
  transport.on('plugin.getManifest', () => definition.manifest)
  transport.on('image-preview.getFormats', () => ({ formats: definition.formats }))
  transport.on('image-preview.extract', params => {
    const request = params as ImagePreviewRequest
    return definition.extract(request, {
      async read(input, offset, length) {
        if (input.id !== request.input.id || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length <= 0 || length > 256 * 1024 || offset > input.size || length > input.size - offset) throw new Error('invalid preview read')
        const chunk = await transport.request<{ data: string; offset: number; next: number }>('host.transfer.read', { transferId: input.id, offset, length })
        const data = Buffer.from(chunk.data, 'base64')
        if (chunk.offset !== offset || data.length > length || chunk.next !== offset + data.length) throw new Error('invalid preview transfer response')
        return data
      },
    })
  })
  return transport
}
