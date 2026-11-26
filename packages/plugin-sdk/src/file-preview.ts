import type { PluginManifest, TransferHandle } from './types.js'
import { JsonRpcStdioTransport } from './transport.js'

export interface FilePreviewFormat {
  extensions: string[]
  kind: 'text' | 'markdown'
}

export interface FilePreviewRequest {
  input: TransferHandle
  extension: string
  encoding: string
  maxContentBytes: number
}

export interface FilePreviewResult {
  kind: 'text' | 'markdown'
  content: string
  encoding: string
}

export interface FilePreviewContext {
  read(offset: number, length: number): Promise<Uint8Array>
}

export function serveFilePreviewPlugin(definition: {
  manifest: PluginManifest
  formats: FilePreviewFormat[]
  preview(request: FilePreviewRequest, context: FilePreviewContext): FilePreviewResult | Promise<FilePreviewResult>
}): JsonRpcStdioTransport {
  const domain = definition.manifest.contributions?.find(c => c.domain === 'file-preview' && c.apiVersion === '1')
  if (!domain || domain.capabilities.length !== 1 || domain.capabilities[0] !== 'preview' || definition.manifest.permissions?.length) throw new Error('file-preview@1 preview with empty permissions required')
  const transport = new JsonRpcStdioTransport(process.stdin, process.stdout)
  transport.on('plugin.getManifest', () => definition.manifest)
  transport.on('file-preview.getFormats', () => ({ formats: definition.formats }))
  transport.on('file-preview.preview', params => {
    const request = params as FilePreviewRequest
    return definition.preview(request, {
      async read(offset, length) {
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length <= 0 || length > 256 * 1024 || offset > request.input.size || length > request.input.size - offset) throw new Error('invalid preview read')
        const chunk = await transport.request<{ data: string; offset: number; next: number }>('host.transfer.read', { transferId: request.input.id, offset, length })
        const data = Buffer.from(chunk.data, 'base64')
        if (chunk.offset !== offset || data.length !== length || chunk.next !== offset + data.length) throw new Error('invalid preview transfer response')
        return data
      },
    })
  })
  return transport
}
