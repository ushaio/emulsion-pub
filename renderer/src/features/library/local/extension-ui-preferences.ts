import { extensionParameters } from './library-extension-types'
import type { LibraryExtensionCommand } from './library-extension-types'

const storageKey = 'mo-gallery.library-extension-preferences.v1'
const maxEntries = 64
const maxBytes = 128 * 1024
interface Preference {
  libraryId: string
  pluginId: string
  commandId: string
  schema: string
  values: Record<string, unknown>
}

// Descriptions and translated labels do not affect parameter compatibility.
function schemaKey(command: LibraryExtensionCommand) {
  return JSON.stringify(command.parameters.map(({ key, type, minimum, maximum, default: value }) => [key, type, minimum, maximum, value]))
}
function read(): Preference[] {
  try {
    const raw = localStorage.getItem(storageKey)
    if (!raw || raw.length > maxBytes) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.slice(0, maxEntries).filter((item): item is Preference =>
      item && typeof item === 'object' &&
      ['libraryId', 'pluginId', 'commandId', 'schema'].every((key) => typeof item[key] === 'string' && item[key].length <= 8192) &&
      item.values && typeof item.values === 'object' && !Array.isArray(item.values))
  } catch { return [] }
}
export function lastExtensionChoice(libraryId: string) {
  return read().find((item) => item.libraryId === libraryId)
}
export function extensionPreferenceValues(libraryId: string, pluginId: string, command: LibraryExtensionCommand) {
  const defaults = Object.fromEntries(command.parameters.map((parameter) => [parameter.key, parameter.default]))
  const entry = read().find((item) => item.libraryId === libraryId && item.pluginId === pluginId && item.commandId === command.id)
  return entry?.schema === schemaKey(command) ? extensionParameters(command.parameters, entry.values) ?? defaults : defaults
}
export function rememberExtensionChoice(libraryId: string, pluginId: string, command: LibraryExtensionCommand, values: Record<string, unknown>) {
  // Remember the operation even if its defaults need user correction.
  const validated = extensionParameters(command.parameters, values) ?? {}
  // Never store task records, asset metadata or thumbnail URLs.
  const entry: Preference = { libraryId, pluginId, commandId: command.id, schema: schemaKey(command), values: validated }
  if (JSON.stringify(entry).length > 8192) return
  try {
    const entries = [entry, ...read().filter((item) => !(item.libraryId === libraryId && item.pluginId === pluginId && item.commandId === command.id))].slice(0, maxEntries)
    while (JSON.stringify(entries).length > maxBytes) entries.pop()
    localStorage.setItem(storageKey, JSON.stringify(entries))
  } catch { /* Storage can be disabled or full; preferences never block an operation. */ }
}
