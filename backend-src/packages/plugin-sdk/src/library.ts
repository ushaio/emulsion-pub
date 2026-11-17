import type { PluginManifest } from './types.js'
import { JsonRpcStdioTransport } from './transport.js'

export type LibraryJSON = null | boolean | number | string | LibraryJSON[] | { [key: string]: LibraryJSON }
/** At most 8 language tags, 16 KiB text per map; rendered as plain text only. */
export type LibraryLocales = Record<string, Record<string, string>>
export interface LibraryPresentation {
  help?: string
  resultHint?: string
  emptyMessage?: string
  locales?: LibraryLocales
}
export interface LibraryMetadata {
  name?: string
  description?: string
  locales?: LibraryLocales
}
export interface LibraryParameter {
  locales?: LibraryLocales
  key: string
  label: string
  type: 'integer' | 'number' | 'boolean' | 'string'
  default: LibraryJSON
  minimum?: number
  maximum?: number
}
export interface LibraryCommand {
  locales?: LibraryLocales
  presentation?: LibraryPresentation
  /** Only the first command's metadata supplies the library contribution descriptor. */
  extension?: LibraryMetadata
  id: string
  title: string
  description: string
  parameters: LibraryParameter[]
  resultType: 'asset-groups'
  autoRunAfterScan?: boolean
}
export interface LibraryImage {
  id: string
  sourceVersion: string
  /** Base64 1024 bytes: 32x32 area-filtered grayscale. No original path. */
  pixels?: string
  /** Plugin-owned opaque value, invalidated by sourceVersion and package version. */
  cache?: LibraryJSON
}
export interface LibraryResultGroup {
  locales?: LibraryLocales
  id: string
  title?: string
  description?: string
  assetIds: string[]
  metrics?: { label: string; value: string; locales?: LibraryLocales }[]
}
export type LibraryRunRequest =
  | { phase: 'start'; commandId: string; parameters?: Record<string, LibraryJSON> }
  | { phase: 'batch'; images: LibraryImage[] }
  | { phase: 'finish' }
  | { phase: 'results'; offset: number; limit: number }
export interface LibraryRunResponse {
  total: number
  cache?: Record<string, LibraryJSON>
  groups?: LibraryResultGroup[]
}
/** Dedicated library process; no storage context, credentials, transfers or deletes. */
export function serveLibraryPlugin(definition: {
  manifest: PluginManifest
  commands: LibraryCommand[]
  run(request: LibraryRunRequest): LibraryRunResponse | Promise<LibraryRunResponse>
}): JsonRpcStdioTransport {
  const domain = definition.manifest.contributions?.find(c => c.domain === 'library' && c.apiVersion === '1')
  if (!domain || !domain.capabilities.includes('library.getCommands') || !domain.capabilities.includes('library.run')) throw new Error('library@1 capabilities required')
  const transport = new JsonRpcStdioTransport(process.stdin, process.stdout, { maxLineBytes: 256 * 1024 })
  transport.on('plugin.getManifest', () => definition.manifest)
  transport.on('library.getCommands', () => definition.commands)
  transport.on('library.run', params => definition.run(params as LibraryRunRequest))
  return transport
}
