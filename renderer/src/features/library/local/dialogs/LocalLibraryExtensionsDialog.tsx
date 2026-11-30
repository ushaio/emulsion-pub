import { selectLibraryItem, type LibrarySelectionIntent } from '@/lib/library/selection'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ListChecks, Loader2, Puzzle, X } from 'lucide-react'
import { formatBytes } from '@/lib/utils'
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { Switch } from '@/components/ui/switch'
import { parseLocalLibraryError } from '@/features/library/local/api'
import { libraryExtensionApi as api } from '@/features/library/local/library-extension-api'
import { extensionParameters } from '@/features/library/local/library-extension-types'
import type { LibraryExtension, LibraryExtensionCommand, LibraryExtensionGroup, LibraryExtensionTask } from '@/features/library/local/library-extension-types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import { extensionPreferenceValues, lastExtensionChoice, rememberExtensionChoice } from '@/features/library/local/extension-ui-preferences'
import { ExtensionParameters, ExtensionResults, extensionStatusTone, extensionTaskStatus } from './LocalLibraryExtensionContent'
import { usePreferences } from '@/store/preferences'
import { localizeLibraryExtension, localizeLibraryExtensionGroup, localizeLibraryExtensionTask } from '@/features/library/local/library-extension-presentation'

interface Props {
  copy: LocalLibraryCopy
  libraryId: string
  sessionId: string
  open: boolean
  onClose: () => void
  onChanged: () => void
}
const running = (task?: LibraryExtensionTask) => task?.state === 'queued' || task?.state === 'running'

/** A returned group is authoritative; retain order, not stale asset records. */
function mergeResultGroups(previous: LibraryExtensionGroup[], incoming: LibraryExtensionGroup[], removed: Set<string>) {
  const result = new Map(previous.map((group) => [group.id, group]))
  for (const group of incoming) {
    const fresh = new Map(group.assets.filter((asset) => !removed.has(asset.id)).map((asset) => [asset.id, asset]))
    const ordered = (result.get(group.id)?.assets ?? []).flatMap((asset) => {
      const next = fresh.get(asset.id)
      fresh.delete(asset.id)
      return next ? [next] : []
    })
    result.set(group.id, { ...group, assets: [...ordered, ...fresh.values()] })
  }
  return [...result.values()].map((group) => ({ ...group, assets: group.assets.filter((asset) => !removed.has(asset.id)) }))
}

/** Kept mounted by the workbench when closed, and keyed by library/session. */
export function LocalLibraryExtensionsDialog({ copy, libraryId, sessionId, open, onClose, onChanged }: Props) {
  const language = usePreferences((state) => state.language)
  const [extensions, setExtensions] = useState<LibraryExtension[]>([])
  const [loading, setLoading] = useState(false)
  const [listed, setListed] = useState(false)
  const [choice, setChoice] = useState<{ plugin: LibraryExtension; command: LibraryExtensionCommand }>()
  const [values, setValues] = useState<Record<string, unknown>>({})
  const [task, setTask] = useState<LibraryExtensionTask>()
  const [tasks, setTasks] = useState<LibraryExtensionTask[]>([])
  const [taskId, setTaskId] = useState('')
  const [groups, setGroups] = useState<LibraryExtensionGroup[]>([])
  const [offset, setOffset] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [pageBusy, setPageBusy] = useState(false)
  const [action, setAction] = useState<'start' | 'cancel' | 'trash' | 'enable' | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const selectionAnchor = useRef<string | null>(null)
  useEffect(() => { selectionAnchor.current = null }, [taskId])
  useEffect(() => { if (selected.size === 0) selectionAnchor.current = null }, [selected])
  const [removed, setRemoved] = useState<Set<string>>(new Set())
  const [failedImages, setFailedImages] = useState<Set<string>>(new Set())
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [failure, setFailure] = useState<'list' | 'poll' | 'more' | 'trash' | null>(null)
  const [failedIds, setFailedIds] = useState<string[]>([])
  const [discovering, setDiscovering] = useState(false)
  const loadedTask = useRef('')
  const discoveryVersion = useRef(0)
  const descriptorVersion = useRef(0)
  const alive = useRef(false)
  const generation = useRef(0)
  const actionLock = useRef(false)
  const pageLock = useRef(false)
  const resultRequest = useRef(0)
  const pollQueue = useRef<Promise<void>>(Promise.resolve())
  // 异步链路上仍需知道「现在是不是被确认层挡住 / 正在移入回收站」，所以这几个状态照样留在 ref 里；
  // 焦点陷阱、Esc 与点击遮罩已交给 Dialog / AlertDialog，不再自绘。
  const closeState = useRef({ onClose, blocked: false })
  closeState.current = { onClose, blocked: confirm || action === 'trash' }
  const changed = useRef(onChanged)
  changed.current = onChanged
  const valid = useMemo(() => choice ? extensionParameters(choice.command.parameters, values) : null, [choice, values])
  const busy = Boolean(action) || running(task) || pageBusy || discovering || loading || failure === 'poll' || failure === 'list'
  const switchBlocked = Boolean(action) || confirm || loading

  const resetTask = () => {
    generation.current++; discoveryVersion.current++
    setTaskId(''); setTask(undefined); setGroups([]); setSelected(new Set()); setHasMore(false)
    setRemoved(new Set()); setOffset(0)
    setPageBusy(false); setDiscovering(false); pageLock.current = false; loadedTask.current = ''; setFailedIds([]); setFailure(null)
  }
  const taskError = (cause: unknown, operation: 'poll' | 'more' | 'trash') => {
    const parsed = parseLocalLibraryError(cause)
    const unavailable = [parsed.code, parsed.message, String(cause)].some((text) => text.includes('LIBRARY_EXTENSION_TASK_UNAVAILABLE'))
    if (unavailable) { resetTask(); setError(copy.extensionUnknown) }
    else { setError(parsed.message); setFailure(operation) }
  }
  useEffect(() => { alive.current = true; return () => { alive.current = false; generation.current++ } }, [])
  useEffect(() => {
    if (!open) return
    let disposed = false
    const request = ++descriptorVersion.current
    setLoading(true); setListed(false)
    void api.list().then((items) => { if (!disposed && request === descriptorVersion.current) { setExtensions(items ?? []); setListed(true) } })
      .catch((cause) => { if (!disposed && request === descriptorVersion.current) { setError(parseLocalLibraryError(cause).message); setFailure('list') } })
      .finally(() => { if (!disposed && request === descriptorVersion.current) setLoading(false) })
    return () => { disposed = true }
  }, [open, retry])

  useEffect(() => {
    if (!listed || actionLock.current || closeState.current.blocked) return
    const remembered = lastExtensionChoice(libraryId)
    const preferred = choice ? { pluginId: choice.plugin.pluginId, commandId: choice.command.id } : remembered
    const plugin = extensions.find((item) => item.enabled && item.pluginId === preferred?.pluginId && item.commands.some((command) => command.id === preferred.commandId))
      ?? extensions.find((item) => item.enabled && item.commands.length)
    const command = plugin?.commands.find((item) => item.id === preferred?.commandId) ?? plugin?.commands[0]
    if (!plugin || !command) { resetTask(); setChoice(undefined); return }
    if (choice?.plugin.pluginId === plugin.pluginId && choice.command.id === command.id) {
      if (JSON.stringify(choice.command.parameters) !== JSON.stringify(command.parameters)) {
        setValues(extensionPreferenceValues(libraryId, plugin.pluginId, command))
      }
      setChoice({ plugin, command })
    } else choose(plugin, command)
  }, [extensions, listed, libraryId])

  useEffect(() => {
    if (!choice || !valid) return
    rememberExtensionChoice(libraryId, choice.plugin.pluginId, choice.command, valid)
  }, [libraryId, choice, valid])

  useEffect(() => {
    if (!open || !choice?.plugin.enabled) return
    const request = ++discoveryVersion.current
    const version = generation.current
    let disposed = false
    setDiscovering(true)
    void api.tasks().then((tasks) => {
      if (disposed || request !== discoveryVersion.current || version !== generation.current || actionLock.current || closeState.current.blocked) return
      // Host returns newest first; IDs are opaque and must not be sorted lexically.
      const matching = tasks.filter((item) => item.libraryId === libraryId && item.sessionId === sessionId && item.pluginId === choice.plugin.pluginId && item.commandId === choice.command.id)
      setTasks(matching)
      const next = matching.find((item) => item.id === taskId) ?? matching[0]
      if (next && next.id !== taskId) {
        generation.current++; setPageBusy(false); pageLock.current = false
        setTask(next); setTaskId(next.id); setGroups([]); setSelected(new Set()); setFailedIds([]); loadedTask.current = ''
        setRemoved(new Set()); setOffset(0); setHasMore(false)
      }
    }).catch((cause) => {
      if (!disposed && request === discoveryVersion.current && version === generation.current) taskError(cause, 'poll')
    }).finally(() => { if (!disposed && request === discoveryVersion.current) setDiscovering(false) })
    return () => { disposed = true; setDiscovering(false) }
  }, [open, choice?.plugin.pluginId, choice?.command.id, retry, libraryId, sessionId])

  useEffect(() => {
    if (!open || !taskId) return
    // Reopening refreshes host-filtered membership (files may have changed elsewhere).
    loadedTask.current = ''
    resultRequest.current++
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const version = generation.current
    const current = () => !disposed && alive.current && version === generation.current
    const run = async () => {
      setPageBusy(true)
      try {
        const next = await api.task(taskId)
        if (!current()) return
        if (!next || next.id !== taskId || next.libraryId !== libraryId || next.sessionId !== sessionId || next.pluginId !== choice?.plugin.pluginId || next.commandId !== choice?.command.id || !['queued', 'running', 'completed', 'failed', 'cancelled'].includes(next.state)) {
          taskError(new Error('LIBRARY_EXTENSION_TASK_UNAVAILABLE'), 'poll'); return
        }
        setTask(next)
        setTasks((old) => old.some((item) => item.id === next.id) ? old.map((item) => item.id === next.id ? next : item) : [next, ...old])
        if (next.error?.includes('LIBRARY_EXTENSION_TASK_UNAVAILABLE')) { taskError(new Error(next.error), 'poll'); return }
        if (next.error) setError(next.error)
        if (running(next)) timer = setTimeout(() => void poll(), 1000)
        else if (next.state === 'completed' && loadedTask.current !== taskId) {
          setPageBusy(true); pageLock.current = true
          let nextOffset = 0
          let nextHasMore = false
          const freshGroups: LibraryExtensionGroup[] = []
          do {
            const page = await api.results(taskId, nextOffset, 20)
            if (!current()) return
            freshGroups.push(...(page.groups ?? []))
            const end = page.offset + (page.groups?.length ?? 0)
            nextHasMore = page.hasMore && end > nextOffset
            nextOffset = end
          } while (nextHasMore && freshGroups.length < Math.max(20, groups.length))
          const returnedIds = new Set(freshGroups.map((group) => group.id))
          const refreshed = mergeResultGroups(groups.filter((group) => returnedIds.has(group.id)), freshGroups, removed)
          setGroups(refreshed); setOffset(nextOffset); setHasMore(nextHasMore)
          loadedTask.current = taskId
          retainSelection(refreshed)
          if (failure === 'poll' && !next.error) { setFailure(null); setError('') }
        }
      } catch (cause) {
        if (current()) {
          taskError(cause, 'poll')
        }
      }
      finally { if (current()) { setPageBusy(false); pageLock.current = false } }
    }
    const poll = () => {
      const pending = pollQueue.current.then(async () => { if (current()) await run() })
      pollQueue.current = pending.catch(() => {})
    }
    void poll()
    return () => { disposed = true; clearTimeout(timer); pageLock.current = false; resultRequest.current++ }
  }, [open, taskId, retry, libraryId, sessionId])

  const choose = (plugin: LibraryExtension, command: LibraryExtensionCommand) => {
    if (confirm || actionLock.current || !plugin.enabled) return
    resetTask(); setTasks([])
    if (choice && valid) rememberExtensionChoice(libraryId, choice.plugin.pluginId, choice.command, valid)
    const restored = extensionPreferenceValues(libraryId, plugin.pluginId, command)
    setChoice({ plugin, command }); setValues(restored)
    rememberExtensionChoice(libraryId, plugin.pluginId, command, restored)
    setTaskId(''); setTask(undefined); setGroups([]); setSelected(new Set()); setHasMore(false); setError(''); setFailedImages(new Set())
    setRemoved(new Set()); setOffset(0)
    loadedTask.current = ''; setFailure(null); setFailedIds([])
  }
  const selectTask = (id: string) => {
    if (switchBlocked || actionLock.current) return
    const next = tasks.find((item) => item.id === id)
    if (!next || id === taskId || next.libraryId !== libraryId || next.sessionId !== sessionId || next.pluginId !== choice?.plugin.pluginId || next.commandId !== choice?.command.id) return
    resetTask(); setError(''); setFailedImages(new Set())
    setTask(next); setTaskId(next.id)
  }
  const start = async () => {
    if (!choice?.plugin.enabled || choice.command.resultType !== 'asset-groups' || !valid || busy || actionLock.current || confirm) return
    actionLock.current = true; setAction('start'); setError(''); setGroups([]); setSelected(new Set()); setHasMore(false)
    const version = ++generation.current
    setTaskId(''); setTask(undefined)
    setRemoved(new Set()); setOffset(0)
    discoveryVersion.current++; loadedTask.current = ''; setFailure(null); setFailedIds([])
    try {
      const next = await api.start(choice.plugin.pluginId, choice.command.id, valid)
      if (!alive.current || version !== generation.current) return
      if (!next?.id || next.libraryId !== libraryId || next.sessionId !== sessionId || next.pluginId !== choice.plugin.pluginId || next.commandId !== choice.command.id) throw new Error('LIBRARY_EXTENSION_TASK_UNAVAILABLE')
      setTask(next); setTaskId(next.id)
      setTasks((old) => [next, ...old.filter((item) => item.id !== next.id)])
    } catch (cause) { if (alive.current && version === generation.current) taskError(cause, 'poll') }
    finally { if (alive.current) { actionLock.current = false; setAction(null) } }
  }
  const cancel = async () => {
    if (!taskId || actionLock.current) return
    actionLock.current = true; setAction('cancel'); setError('')
    const version = generation.current
    try { await api.cancel(taskId) }
    catch (cause) { if (alive.current && version === generation.current) taskError(cause, 'poll') }
    finally { if (alive.current) { actionLock.current = false; setAction(null) } }
  }
  const more = async () => {
    if (!taskId || !hasMore || pageLock.current || busy || confirm) return
    pageLock.current = true; setPageBusy(true); setError('')
    const version = generation.current
    const request = ++resultRequest.current
    try {
      const page = await api.results(taskId, offset, 20)
      if (!alive.current || version !== generation.current || request !== resultRequest.current) return
      const merged = mergeResultGroups(groups, page.groups ?? [], removed)
      setGroups(merged); retainSelection(merged)
      setOffset(page.offset + (page.groups?.length ?? 0)); setHasMore(page.hasMore && Boolean(page.groups?.length))
    } catch (cause) { if (alive.current && version === generation.current && request === resultRequest.current) taskError(cause, 'more') }
    finally { if (alive.current && version === generation.current && request === resultRequest.current) { pageLock.current = false; setPageBusy(false) } }
  }
  const retainSelection = (nextGroups: LibraryExtensionGroup[]) => {
    const available = new Set(nextGroups.flatMap((group) => group.assets.map((asset) => asset.id)))
    setSelected((old) => {
      const next = new Set([...old].filter((id) => available.has(id)))
      for (const group of nextGroups) {
        if (group.assets.length && group.assets.every((asset) => next.has(asset.id))) next.delete(group.assets[group.assets.length - 1].id)
      }
      return next
    })
    setFailedIds((old) => old.filter((id) => available.has(id)))
  }
  const visibleGroups = groups.map((group) => ({ ...group, assets: group.assets.filter((asset) => !removed.has(asset.id)) }))
  const assets = new Map(visibleGroups.flatMap((group) => group.assets.map((asset) => [asset.id, asset] as const)))
  const bytes = [...selected].reduce((sum, id) => sum + (assets.get(id)?.byteSize ?? 0), 0)
  const wouldEmptyGroup = (ids: Set<string>) => visibleGroups.some((group) => group.assets.length > 0 && group.assets.every((asset) => ids.has(asset.id)))
  const selectResult = (id: string, intent?: LibrarySelectionIntent) => {
    if (busy || confirm) return
    const orderedIds = visibleGroups.flatMap((group) => group.assets.map((asset) => asset.id))
    const result = selectLibraryItem(orderedIds, [...selected], selectionAnchor.current, id, intent)
    const next = new Set(result.selectedIds)
    if (next.size > 256) { setError(copy.extensionSelectionLimit); setFailure(null); return }
    if (wouldEmptyGroup(next)) return
    selectionAnchor.current = result.anchorId
    setSelected(next)
  }
  /** 组内全选 / 撤销全选。「每组至少保留一项」意味着全选也不能真的全勾上，所以留下这一组最后一张。 */
  const toggleGroup = (group: LibraryExtensionGroup, select: boolean) => {
    if (busy || confirm) return
    const ids = group.assets.map((asset) => asset.id).filter((id) => assets.has(id))
    if (!ids.length) return
    const next = new Set(selected)
    if (!select) { for (const id of ids) next.delete(id) }
    else { for (const id of ids.slice(0, -1)) next.add(id) }
    if (next.size > 256) { setError(copy.extensionSelectionLimit); setFailure(null); return }
    setSelected(next)
  }
  const trash = async () => {
    if (!taskId || task?.state !== 'completed' || choice?.command.resultType !== 'asset-groups' || !confirm || !selected.size || selected.size > 256 || busy || actionLock.current || wouldEmptyGroup(selected)) return
    const ids = [...selected].filter((id) => assets.has(id) && !removed.has(id))
    if (!ids.length) return
    const version = generation.current
    actionLock.current = true; setAction('trash'); setError('')
    try {
      const results = await api.trash(taskId, ids)
      if (!alive.current || version !== generation.current) return
      const moved = new Set((results ?? []).filter((result) => result.status === 'trashed' && ids.includes(result.assetId)).map((result) => result.assetId))
      const failed = ids.filter((id) => !moved.has(id))
      setRemoved((old) => new Set([...old, ...moved])); setSelected(new Set(failed)); setFailedIds(failed)
      // Successful operations change the host's filtered pagination offsets.
      // Keep loaded groups and failures, but rescan subsequent pages from zero.
      if (moved.size) { setOffset(0); setHasMore(true) }
      if (failed.length) { setError(copy.extensionPartial); setFailure('trash') }
      else setFailure(null)
      if (moved.size) changed.current()
    } catch (cause) { if (alive.current && version === generation.current) { setFailedIds(ids); taskError(cause, 'trash') } }
    finally { if (alive.current) { actionLock.current = false; setAction(null); setConfirm(false) } }
  }
  const enable = async (plugin: LibraryExtension) => {
    if (actionLock.current || confirm || pageBusy) return
    actionLock.current = true; setAction('enable'); setError(''); setFailure(null)
    const version = generation.current
    const descriptorRequest = ++descriptorVersion.current
    discoveryVersion.current++
    try {
      if (plugin.enabled && task?.pluginId === plugin.pluginId && running(task)) await api.cancel(task.id)
      if (!alive.current || version !== generation.current) return
      await api.setEnabled(plugin.pluginId, !plugin.enabled)
      if (!alive.current || version !== generation.current) return
      if (plugin.enabled && choice?.plugin.pluginId === plugin.pluginId) { resetTask(); setChoice(undefined) }
      const items = await api.list()
      if (!alive.current || descriptorRequest !== descriptorVersion.current) return
      setExtensions(items); setListed(true)
      setChoice((old) => {
        if (!old) return old
        const updated = items.find((item) => item.pluginId === old.plugin.pluginId)
        const command = updated?.commands.find((item) => item.id === old.command.id)
        return updated?.enabled && command ? { plugin: updated, command } : undefined
      })
    } catch (cause) {
      if (alive.current) {
        const parsed = parseLocalLibraryError(cause)
        if ([parsed.code, parsed.message, String(cause)].some((text) => text.includes('LIBRARY_EXTENSION_TASK_UNAVAILABLE'))) taskError(cause, 'poll')
        else { setError(parsed.message); setFailure('list') }
      }
    }
    finally { if (alive.current) { actionLock.current = false; setAction(null); setDiscovering(false); setLoading(false) } }
  }
  const retryAction = () => {
    if (failure === 'trash') {
      const ids = failedIds.filter((id) => assets.has(id) && !removed.has(id))
      if (wouldEmptyGroup(new Set(ids))) { setError(copy.extensionKeepOne); return }
      setSelected(new Set(ids)); if (ids.length) setConfirm(true)
    } else if (failure === 'more') void more()
    else { setError(''); setFailure(null); setRetry((old) => old + 1) }
  }
  if (!open) return null
  // Localized copies are render-only. Effects and preferences always use raw descriptors.
  const displayExtensions = extensions.map((plugin) => localizeLibraryExtension(plugin, language))
  const displayCommand = choice && localizeLibraryExtension(choice.plugin, language).commands.find((command) => command.id === choice.command.id)
  const displayGroups = visibleGroups.map((group) => localizeLibraryExtensionGroup(group, language))
  const displayTask = task && localizeLibraryExtensionTask(task, language)
  const formatCreatedAt = (value?: string) => {
    if (!value) return ''
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US')
  }
  const status = extensionTaskStatus(task, copy)
  const canTrash = task?.state === 'completed' && loadedTask.current === taskId && choice?.command.resultType === 'asset-groups' && [...assets.keys()].some((id) => !wouldEmptyGroup(new Set([id])))
  const confirmationText = copy.extensionConfirm.replace('{count}', String(selected.size)).replace('{bytes}', formatBytes(bytes))
  return (
    // 遮罩改用 Dialog 自带的那层：不再自绘 backdrop-filter，也不自己处理点击遮罩与 Esc。
    <Dialog open onOpenChange={(next) => { if (!next && !(confirm || action === 'trash')) onClose() }}>
      {/* 外观仍由实色底涂成与主资源库页同源的背景，且不留 shadow-2xl —— 50px 的阴影模糊要单独栅格化一遍，
          在遮罩之下它根本读不出来。层级沿用原来的 z-[150]。 */}
      <DialogContent showCloseButton={false}
        className="z-[150] flex h-[min(88dvh,900px)] w-full sm:max-w-6xl flex-col gap-0 overflow-hidden p-0 font-sans text-xs text-foreground">
        <DialogHeader className="flex shrink-0 flex-row items-center gap-2.5 px-5 py-2.5">
          <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-md bg-secondary"><Puzzle size={14} /></span>
          <div className="min-w-0 flex-1">
            <DialogTitle id="library-extensions-title" className="truncate leading-tight">{copy.extensions}</DialogTitle>
            {/* 副标题写清「现在操作的是哪个扩展的哪个命令」：面板里同时有插件列表、参数、任务记录与结果，
                没有这一行就得从左栏高亮里自己推断。 */}
            <DialogDescription className="truncate leading-tight text-muted-foreground">
              {choice ? `${choice.plugin.name} · ${displayCommand?.title ?? ''}` : copy.extensionChoose}
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon-sm" disabled={confirm || action === 'trash'} aria-label={copy.extensionClose} onClick={onClose}><X /></Button>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row" inert={confirm}>
          {/* 侧栏：一个扩展一张卡，启用是行内开关（而不是一个 14px 勾选框配文字），命令是一行行可点的条目。
              窄窗口退回成一条横带；只有这一列自身滚动，不在里面再套滚动容器。 */}
          <ScrollArea className="max-h-[38%] w-full shrink-0 border-b bg-muted/20 sm:max-h-none sm:w-[248px] sm:border-b-0 sm:border-r" contentClassName="flex flex-col gap-1.5 p-2" as="aside">
            {loading && <p role="status" className="text-muted-foreground">{copy.extensionLoading}</p>}
            {displayExtensions.map((plugin) => <section key={plugin.pluginId} className="rounded-lg border bg-card p-2">
              <div className="flex items-center gap-2">
                <p className="min-w-0 flex-1 truncate text-[11px] font-medium" title={plugin.name}>{plugin.name}</p>
                <Switch size="sm" checked={plugin.enabled} aria-label={`${copy.extensionEnabled} · ${plugin.name}`}
                  title={copy.extensionEnabled} disabled={Boolean(action) || pageBusy || discovering || loading}
                  onCheckedChange={() => void enable(plugin)} />
              </div>
              {plugin.description && <details className="text-muted-foreground">
                <summary className="cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-ring">{copy.extensionDetails}</summary>
                <p className="mt-2 break-words leading-5">{plugin.description}</p>
              </details>}
              <div className="mt-1.5 space-y-0.5">
                {plugin.commands.map((command) => {
                  const active = choice?.plugin.pluginId === plugin.pluginId && choice.command.id === command.id
                  return <Button type="button" key={command.id} variant={active ? 'secondary' : 'ghost'} size="xs"
                    disabled={switchBlocked || !plugin.enabled}
                    aria-current={active || undefined}
                    onClick={() => {
                      const rawPlugin = extensions.find((item) => item.pluginId === plugin.pluginId)
                      const rawCommand = rawPlugin?.commands.find((item) => item.id === command.id)
                      if (rawPlugin && rawCommand && (choice?.plugin.pluginId !== plugin.pluginId || choice.command.id !== command.id)) choose(rawPlugin, rawCommand)
                    }}
                    className={`w-full justify-start gap-1.5 text-left text-[11px] font-normal ${active ? 'text-primary' : ''}`}>
                    <span aria-hidden className={`size-1 shrink-0 rounded-full ${active ? 'bg-primary' : 'bg-muted-foreground/40'}`} />
                    <span className="min-w-0 truncate" title={command.title}>{command.title}</span>
                  </Button>
                })}
              </div>
            </section>)}
          </ScrollArea>
          <ScrollArea className="min-w-0 flex-1 text-xs leading-5" contentClassName="flex flex-col gap-3 p-4 sm:p-5" as="main">
            {error && <div role="alert" className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-destructive">
              <p className="flex items-start gap-2 break-words"><AlertTriangle size={13} className="mt-0.5 shrink-0" /><span>{error}</span></p>
              {failure === 'poll' && <p className="text-[11px] leading-4">{copy.extensionAbandonHint}</p>}
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" disabled={Boolean(action) || pageBusy || discovering} onClick={retryAction}>{copy.retry}</Button>
                {failure === 'poll' && <Button type="button" variant="outline" size="sm" disabled={Boolean(action) || pageBusy}
                  onClick={() => { resetTask(); setError(copy.extensionAbandonHint) }}>{copy.extensionAbandon}</Button>}
              </div>
            </div>}
            {!choice ? <div className="flex flex-1 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed p-8 text-center text-muted-foreground">
              <ListChecks size={22} aria-hidden />
              <p className="max-w-md text-[11px] leading-5">{loading ? copy.extensionLoading : listed && !extensions.length ? copy.extensionEmpty : extensions.length && !extensions.some((plugin) => plugin.enabled) ? copy.extensionDisabled : copy.extensionChoose}</p>
            </div> : <>
              {/* 命令卡：标题 + 状态徽标 + 主操作在同一行。原来状态埋在最下面第四块，
                  用户看不出「现在到底能不能点开始」，得把四块文字都读完。 */}
              <section className="space-y-3 rounded-xl border bg-card p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="min-w-0 break-words font-sans text-[13px] font-semibold">{displayCommand?.title}</h3>
                      <span className={`shrink-0 rounded-full border px-1.5 py-px text-[10px] leading-4 ${extensionStatusTone(task?.state)}`}>{discovering ? copy.extensionLoading : status}</span>
                    </div>
                    {displayCommand?.description && <details className="text-[11px] text-muted-foreground">
                      <summary className="cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-ring">{copy.extensionDetails}</summary>
                      <p className="mt-1 break-words leading-4">{displayCommand.description}</p>
                    </details>}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <Button type="button" size="sm"
                      disabled={busy || !valid || choice.command.resultType !== 'asset-groups'} onClick={() => void start()}>
                      {task || tasks.length ? copy.extensionRerun : copy.extensionStart}
                    </Button>
                    {running(task) && <Button type="button" variant="outline" size="sm" disabled={Boolean(action)} onClick={() => void cancel()}>{copy.extensionCancel}</Button>}
                  </div>
                </div>
                {displayCommand && <ExtensionParameters command={displayCommand} values={values} disabled={Boolean(action)} copy={copy}
                  onChange={(key, value) => setValues((old) => ({ ...old, [key]: value }))} />}
                {displayCommand?.presentation?.help && <details className="text-[11px] text-muted-foreground">
                  <summary className="cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-ring">{copy.extensionHelp}</summary>
                  <p className="mt-1 whitespace-pre-wrap break-words leading-4">{displayCommand.presentation.help}</p>
                </details>}
                {!valid && <p className="text-[11px] text-destructive">{copy.extensionInvalid}</p>}
                {choice.command.resultType !== 'asset-groups' && <p className="text-[11px] text-muted-foreground">{copy.extensionUnsupported}</p>}
              </section>
              {/* 任务记录：横向一排 chip，当前那个高亮。原来是原生 <select>，把「选哪个任务」这个主要交互塞进
                  一行下拉里，状态与时间只能靠选项文字读；chip 能让状态直接变成颜色点。 */}
              {tasks.length > 0 && <ScrollArea className="" contentClassName="flex items-center gap-1.5 pb-0.5" orientation="horizontal">
                <span className="shrink-0 pr-0.5 text-[10px] text-muted-foreground">{copy.extensionTasks}</span>
                {tasks.map((item, index) => {
                  const active = item.id === taskId
                  const dot = item.state === 'failed' ? 'bg-destructive' : item.state === 'completed' ? 'bg-emerald-500' : item.state === 'cancelled' ? 'bg-muted-foreground/50' : 'bg-primary'
                  return <Button type="button" key={item.id} variant="outline" size="xs"
                    disabled={switchBlocked || discovering} onClick={() => selectTask(item.id)}
                    aria-pressed={active}
                    title={`${extensionTaskStatus(item, copy)} · ${formatCreatedAt(item.createdAt) || item.id.slice(-8)}`}
                    className={`shrink-0 gap-1 rounded-full px-2 text-[10px] leading-4 ${active ? 'border-primary bg-primary/10 font-medium text-primary' : 'text-muted-foreground'}`}>
                    <span aria-hidden className={`size-1.5 rounded-full ${dot}`} />
                    {copy.extensionTaskNumber.replace('{number}', String(tasks.length - index))}
                  </Button>
                })}
              </ScrollArea>}
              {/* 状态面板：一行徽标 + 计数 + 进度条；创建时间、「快照不会自动更新」、「关闭窗口不会取消任务」
                  这些读一次就够的说明折进「查看说明」。原来五段文字平铺，把真正在变的进度淹没了。 */}
              {(task || discovering) && <div role="status" className="space-y-2 rounded-xl border bg-muted/30 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={`rounded-full border px-1.5 py-px text-[10px] leading-4 ${extensionStatusTone(task?.state)}`}>{discovering ? copy.extensionLoading : status}</span>
                  {task && task.total > 0 && <span className="text-[10px] tabular-nums text-muted-foreground">{task.current} / {task.total}</span>}
                </div>
                {running(task) && task && task.total > 0 && <Progress aria-label={status} className="h-1" value={Math.max(0, Math.min(task.current, task.total))} max={task.total} />}
                {displayTask?.message && <p className="break-words text-[11px] leading-4 text-muted-foreground">{displayTask.message}</p>}
                {(task?.saved || task?.restored) && <p className="text-[11px] font-medium">{task.restored ? copy.extensionRestored : copy.extensionSaved}</p>}
                <details className="text-[10px] text-muted-foreground">
                  <summary className="cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-ring">{copy.extensionDetails}</summary>
                  <div className="mt-1 space-y-1 leading-4">
                    {task?.createdAt && formatCreatedAt(task.createdAt) && <p>{copy.extensionCreatedAt} · {formatCreatedAt(task.createdAt)}</p>}
                    {task?.state === 'completed' && <p>{copy.extensionSnapshotHint}</p>}
                    <p>{copy.extensionBackground}</p>
                  </div>
                </details>
              </div>}
              {(task || tasks.length > 0) && <p className="-mt-1 text-[10px] leading-4 text-muted-foreground">{copy.extensionRerunHint}</p>}
              {task?.persistenceError && <div role="alert" className="space-y-2 rounded-lg border border-destructive/30 p-3 text-destructive">
                <p>{copy.extensionSaveFailed}</p>
                <p className="break-words">{task.persistenceError}</p>
              </div>}
              {task?.state === 'completed' && displayCommand?.presentation?.resultHint && <p className="whitespace-pre-wrap break-words text-muted-foreground">{displayCommand.presentation.resultHint}</p>}
              {pageBusy && !running(task) && <p role="status" className="flex items-center gap-2 text-[11px] text-muted-foreground"><Loader2 size={12} className="animate-spin" />{copy.extensionLoading}</p>}
              {!task && !discovering && !error && <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-8 text-center text-muted-foreground">
                <ListChecks size={20} aria-hidden />
                <p className="max-w-md text-[11px] leading-4">{copy.extensionReady}</p>
              </div>}
              {task?.state === 'completed' && loadedTask.current === taskId && !pageBusy && !visibleGroups.some((group) => group.assets.length) &&
                <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-8 text-center text-muted-foreground">
                  <ListChecks size={20} aria-hidden />
                  <p className="max-w-md whitespace-pre-wrap text-[11px] leading-4">{displayCommand?.presentation?.emptyMessage || copy.extensionNoResults}</p>
                </div>}
              <ExtensionResults groups={displayGroups} selected={selected} disabled={busy || !canTrash} failedImages={failedImages}
                copy={copy} wouldEmptyGroup={wouldEmptyGroup} onSelect={selectResult} onToggleGroup={toggleGroup}
                onImageError={(id) => setFailedImages((old) => new Set(old).add(id))} />
              {hasMore && <Button type="button" variant="outline" size="sm" className="self-center" disabled={busy} onClick={() => void more()}>{copy.extensionMore}</Button>}
            </>}
          </ScrollArea>
        </div>
        {/* 底栏常驻：原来只在「已完成且可移入回收站」时才渲染，任务一跑完底部突然长出一条、运行中又缩回去，
            整个面板的高度跟着跳。现在一直在，只是按可用性禁用。 */}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-background px-4 py-2" inert={confirm}>
          <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
            {selected.size > 0
              ? <span className="tabular-nums">{copy.moveToTrash} · {selected.size} · {formatBytes(bytes)}</span>
              : <details className="max-w-md">
                <summary className="cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-ring">{copy.extensionKeepOne}</summary>
                <p className="mt-1 max-w-md leading-4">{copy.extensionTrashHint}</p>
              </details>}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button type="button" variant="outline" size="sm" disabled={busy || !selected.size} onClick={() => setSelected(new Set())}>{copy.clearSelection}</Button>
            <Button type="button" variant="destructive" size="sm" disabled={busy || !selected.size || wouldEmptyGroup(selected) || !canTrash} onClick={() => setConfirm(true)}>
              {copy.moveToTrash}
            </Button>
          </div>
        </footer>
        {/* 确认层改为嵌套的 AlertDialog：Esc 与遮罩点击由它自己接管（原来手写了一层 keydown 转发），
            层级仍高于面板本体，避免看起来像「取消」却把整个扩展面板关掉。 */}
        <AlertDialog open={confirm} onOpenChange={(next) => { if (!next && action !== 'trash') setConfirm(false) }}>
          <AlertDialogContent className="z-[160]">
            <AlertDialogHeader icon={Trash2} tone="destructive">
              <AlertDialogTitle>{confirmationText}</AlertDialogTitle>
              <AlertDialogDescription>{copy.extensionTrashHint}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button type="button" variant="outline" size="sm" disabled={action === 'trash'} onClick={() => setConfirm(false)}>{copy.cancelAction}</Button>
              <Button type="button" variant="destructive" size="sm" disabled={action === 'trash'} onClick={() => void trash()}>{copy.moveToTrash}</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}
