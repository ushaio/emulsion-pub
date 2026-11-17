import {ListLibraryExtensions, StartLibraryExtensionTask, GetLibraryExtensionTask, ListLibraryExtensionResults, CancelLibraryExtensionTask, ListLibraryExtensionTasks, SetLibraryExtensionEnabled, TrashLibraryExtensionAssets} from '@/../bindings/mo-gallery-desktop/app'
import type { LibraryExtension, LibraryExtensionTask, LibraryExtensionResultPage } from './library-extension-types'
import type { AssetOperationResult } from './types'
import { definedRecord } from '@/lib/desktop/wails-contracts'
import type { LibraryLocales, LibraryPresentation } from '@/../bindings/mo-gallery-desktop/storage_plugins/models'

function locales(source: LibraryLocales | undefined) {
  return source ? Object.fromEntries(Object.entries(definedRecord(source)).map(([locale, messages]) => [locale, definedRecord(messages)])) : undefined
}

function presentation(source: LibraryPresentation | null | undefined) {
  return source ? { ...source, locales: locales(source.locales) } : undefined
}

// Wails represents Go string enums as string. Narrow only after checking them;
// never fabricate a missing binding or guess alternate response field names.
function task(source: Awaited<ReturnType<typeof GetLibraryExtensionTask>>): LibraryExtensionTask {
  if (!source?.id) throw new Error('LIBRARY_EXTENSION_TASK_UNAVAILABLE: missing task')
  const state = source.state
  if (state !== 'queued' && state !== 'running' && state !== 'completed' && state !== 'failed' && state !== 'cancelled') throw new Error('LIBRARY_EXTENSION_TASK_UNAVAILABLE: unknown state')
  return { ...source, state, locales: locales(source.locales) }
}
export const libraryExtensionApi = {
  async list(): Promise<LibraryExtension[]> {
    return ((await ListLibraryExtensions()) ?? []).map((plugin) => ({
      ...plugin,
      locales: locales(plugin.locales),
      commands: (plugin.commands ?? []).map((command) => {
        if (command.resultType !== 'asset-groups') throw new Error('LIBRARY_EXTENSION_UNSUPPORTED_RESULT_TYPE')
        return {
          ...command, resultType: 'asset-groups',
          locales: locales(command.locales),
          presentation: presentation(command.presentation),
          extension: command.extension ? { ...command.extension, locales: locales(command.extension.locales) } : undefined,
          parameters: (command.parameters ?? []).map((parameter) => {
            const type = parameter.type
            if (type !== 'integer' && type !== 'number' && type !== 'boolean' && type !== 'string') throw new Error('LIBRARY_EXTENSION_UNSUPPORTED_PARAMETER_TYPE')
            return { ...parameter, type, locales: locales(parameter.locales), minimum: parameter.minimum ?? undefined, maximum: parameter.maximum ?? undefined }
          }),
        }
      }),
    }))
  },
  tasks: async (): Promise<LibraryExtensionTask[]> => ((await ListLibraryExtensionTasks()) ?? []).map(task),
  setEnabled: (pluginId: string, enabled: boolean): Promise<void> => SetLibraryExtensionEnabled(pluginId, enabled),
  trash: (taskId: string, ids: string[]): Promise<AssetOperationResult[]> => TrashLibraryExtensionAssets(taskId, ids),
  start: async (pluginId: string, commandId: string, parameters: Record<string, unknown>): Promise<LibraryExtensionTask> => task(await StartLibraryExtensionTask(pluginId, commandId, parameters)),
  task: async (id: string): Promise<LibraryExtensionTask> => task(await GetLibraryExtensionTask(id)),
  async results(id: string, offset: number, limit: number): Promise<LibraryExtensionResultPage> {
    const result = await ListLibraryExtensionResults(id, offset, limit)
    return {
      ...result,
      groups: result.groups.map(group => ({
        ...group, locales: locales(group.locales),
        metrics: group.metrics?.map(metric => ({ ...metric, locales: locales(metric.locales) })),
      })),
    }
  },
  cancel: (id: string): Promise<void> => CancelLibraryExtensionTask(id),
}
