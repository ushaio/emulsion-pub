export type LibraryExtensionLocales = Record<string, Record<string, string>>
export interface LibraryExtensionPresentation {
  help?: string
  resultHint?: string
  emptyMessage?: string
  locales?: LibraryExtensionLocales
}
export interface LibraryExtensionParameter {
  locales?: LibraryExtensionLocales
  key: string
  label: string
  type: 'integer' | 'number' | 'boolean' | 'string'
  default: unknown
  minimum?: number
  maximum?: number
}
export interface LibraryExtensionCommand {
  locales?: LibraryExtensionLocales
  presentation?: LibraryExtensionPresentation
  extension?: { name?: string; description?: string; locales?: LibraryExtensionLocales }
  autoRunAfterScan?: boolean
  id: string
  title: string
  description: string
  parameters: LibraryExtensionParameter[]
  resultType: 'asset-groups'
}
export interface LibraryExtension {
  locales?: LibraryExtensionLocales
  pluginId: string
  enabled: boolean
  name: string
  description: string
  commands: LibraryExtensionCommand[]
}
export interface LibraryExtensionTask {
  parameters?: Record<string, unknown>
  createdAt?: string
  restored?: boolean
  saved?: boolean
  persistenceError?: string
  locales?: LibraryExtensionLocales
  id: string
  pluginId: string
  commandId: string
  libraryId: string
  sessionId: string
  state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  current: number
  total: number
  message?: string
  error?: string
}
export interface LibraryExtensionAsset {
  id: string
  fileName: string
  relativePath: string
  byteSize: number
  width: number
  height: number
  thumbnailUrl: string
}
export interface LibraryExtensionGroup {
  locales?: LibraryExtensionLocales
  id: string
  title?: string
  description?: string
  assets: LibraryExtensionAsset[]
  metrics?: { label: string; value: string; locales?: LibraryExtensionLocales }[]
}
export interface LibraryExtensionResultPage {
  groups: LibraryExtensionGroup[]
  total: number
  offset: number
  hasMore: boolean
}

/** Only the host's four primitive parameter types can be submitted. */
export function extensionParameters(schema: LibraryExtensionParameter[], values: Record<string, unknown>): Record<string, unknown> | null {
  const entries: [string, unknown][] = []
  const keys = new Set<string>()
  for (const parameter of schema) {
    if (!parameter.key || keys.has(parameter.key)) return null
    keys.add(parameter.key)
    let value = values[parameter.key]
    if (parameter.type === 'integer' || parameter.type === 'number') {
      if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null
      value = Number(value)
      if (!Number.isFinite(value) || (parameter.type === 'integer' && !Number.isSafeInteger(value))) return null
      if (parameter.minimum !== undefined && (!Number.isFinite(parameter.minimum) || (value as number) < parameter.minimum)) return null
      if (parameter.maximum !== undefined && (!Number.isFinite(parameter.maximum) || (value as number) > parameter.maximum)) return null
    } else if (parameter.type === 'boolean') {
      if (typeof value !== 'boolean') return null
    } else if (parameter.type === 'string') {
      if (typeof value !== 'string') return null
    } else return null
    entries.push([parameter.key, value])
  }
  return Object.fromEntries(entries)
}
