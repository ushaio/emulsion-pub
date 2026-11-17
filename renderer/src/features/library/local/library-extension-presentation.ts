import type { LibraryExtension, LibraryExtensionGroup, LibraryExtensionLocales, LibraryExtensionTask } from './library-extension-types'

// Exact tag, then progressively less-specific tags, then the default string.
// Only explicitly allowed text fields are copied: never IDs, parameters or HTML.
function localize<T extends { locales?: LibraryExtensionLocales }>(source: T, language: string, fields: readonly (keyof T)[]): T {
  const result = { ...source }
  let tag = language.toLowerCase()
  const candidates: Record<string, string>[] = []
  while (tag) {
    const key = Object.keys(source.locales ?? {}).find(key => key.toLowerCase() === tag)
    if (key) candidates.push(source.locales![key])
    const dash = tag.lastIndexOf('-')
    tag = dash < 0 ? '' : tag.slice(0, dash)
  }
  for (const field of fields) {
    const value = candidates.map(text => text[String(field)]).find(value => typeof value === 'string')
    if (value !== undefined) Object.assign(result, { [field]: value })
  }
  return result
}

/** Pass raw API data and preference language (zh/en); render returned strings as text. */
export function localizeLibraryExtension(extension: LibraryExtension, language: string): LibraryExtension {
  return {
    ...localize(extension, language, ['name', 'description']),
    commands: extension.commands.map(command => ({
      ...localize(command, language, ['title', 'description']),
      parameters: command.parameters.map(parameter => localize(parameter, language, ['label'])),
      presentation: command.presentation ? localize(command.presentation, language, ['help', 'resultHint', 'emptyMessage']) : undefined,
    })),
  }
}

export function localizeLibraryExtensionGroup(group: LibraryExtensionGroup, language: string): LibraryExtensionGroup {
  return {
    ...localize(group, language, ['title', 'description']),
    metrics: group.metrics?.map(metric => localize(metric, language, ['label', 'value'])),
  }
}

export function localizeLibraryExtensionTask(task: LibraryExtensionTask, language: string): LibraryExtensionTask {
  return localize(task, language, ['message'])
}
