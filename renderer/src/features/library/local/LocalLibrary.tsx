import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { usePreferences } from '@/store/preferences'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { localLibraryApi, parseLocalLibraryError } from './api'
import { localLibraryCopy } from './copy'
import { LocalLibraryWelcome } from '@/features/library/local/entry/LocalLibraryWelcome'
import { LocalLibraryWorkbench } from '@/features/library/local/workbench/LocalLibraryWorkbench'
import { LocalLibraryOpeningOverlay } from '@/features/library/local/entry/LocalLibraryOpeningOverlay'
import { useLocalLibraryStore } from './store'
import { LocalLibraryUpgradeDialog } from '@/features/library/local/entry/LocalLibraryUpgradeDialog'
import type { EntryState, LibrarySnapshot, LibraryUpgradeInfo, LocalAsset, LocalLibraryEvent } from './types'
import { Events } from '@wailsio/runtime'

/** The folder name is the best label available for a path outside the recent list. */
function pathLabel(path: string) {
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed.split(/[\\/]/).pop() || trimmed
}

/** Same library? Trailing separators and Windows casing must not decide it. */
function samePath(left: string, right: string) {
  return left.replace(/[\\/]+$/, '').toLowerCase() === right.replace(/[\\/]+$/, '').toLowerCase()
}

interface LocalLibraryProps {
  /** 资源库页传入：该实例就是当前可见的「本地」标签页。为假时（选择模式等其它宿主、
   *  或标签页被隐藏）顶栏 / 标题栏的入口不投放，按钮留在工作台自己的头部。 */
  active?: boolean
  selectionMode?: boolean
  existingAssetIds?: string[]
  onSelectionChange?: (assets: LocalAsset[]) => void
}

export function LocalLibrary({ active = false, selectionMode = false, existingAssetIds = [], onSelectionChange }: LocalLibraryProps = {}) {
  const language = usePreferences((state) => state.language)
  const copy = localLibraryCopy[language]
  const snapshot = useLocalLibraryStore((state) => state.snapshot)
  const setSnapshot = useLocalLibraryStore((state) => state.setSnapshot)
  const resetNavigation = useLocalLibraryStore((state) => state.resetNavigation)
  const [entry, setEntry] = useState<EntryState>({ active: false, recent: [] })
  const [loading, setLoading] = useState(true)
  const [pendingPath, setPendingPath] = useState('')
  const [pendingLabel, setPendingLabel] = useState('')
  const [error, setError] = useState('')
  const [initializePath, setInitializePath] = useState<string | null>(null)
  const [upgradeRequest, setUpgradeRequest] = useState<LibraryUpgradeInfo | null>(null)
  const [upgradePhase, setUpgradePhase] = useState<'confirm' | 'running' | 'completed' | 'failed'>('confirm')
  const [upgradeError, setUpgradeError] = useState('')
  const [upgradeProgress, setUpgradeProgress] = useState({ current: 0, total: 0 })
  // True while the upgrade dialog was raised by a user action (clicking a recent
  // entry, or picking a folder) rather than by the entry state's restore attempt.
  // Clicking a library that needs an upgrade fails the open and then refreshes the
  // recent list; that refresh only knows about the auto-restored library, so
  // without this flag it would tear the dialog down milliseconds after it opened.
  const upgradeFromAction = useRef(false)

  const scanRunning = snapshot != null && snapshot.scan.state === 'running'
  // Committed batches are progress, not initialization completion. Only the
  // thumbnail phase may be dismissed; subsequent rescans stay in the workbench.
  const initializedSessions = useRef<Set<string>>(new Set())
  const [backgroundedSession, setBackgroundedSession] = useState('')
  useEffect(() => {
    if (snapshot && (snapshot.scan.state === 'completed' || snapshot.scan.state === 'idle')) initializedSessions.current.add(snapshot.sessionId)
  }, [snapshot])
  const initializing = snapshot != null
    && snapshot.scan.state !== 'completed'
    && snapshot.scan.state !== 'idle'
    && snapshot.sessionId !== backgroundedSession
    && !initializedSessions.current.has(snapshot.sessionId)
  const startOpening = useCallback((path: string, label?: string) => { setPendingPath(path); setPendingLabel(label ?? '') }, [])
  const endOpening = useCallback(() => {
    setPendingPath('')
    setPendingLabel('')
  }, [])

  const upgradeFromError = (cause: unknown): LibraryUpgradeInfo | null => {
    const parsed = parseLocalLibraryError(cause)
    if (parsed.code !== 'LIBRARY_UPGRADE_REQUIRED' || !parsed.details) return null
    return {
      rootPath: String(parsed.details.path ?? parsed.details.rootPath ?? ''),
      currentVersion: Number(parsed.details.currentVersion ?? 0),
      targetVersion: Number(parsed.details.targetVersion ?? 0),
      required: true,
    }
  }

  /** The name to show for a library path, falling back to its folder name. */
  const libraryLabel = useCallback((path: string) => (
    entry.recent.find((item) => samePath(item.path, path))?.name || pathLabel(path)
  ), [entry.recent])

  const loadEntry = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const state = await localLibraryApi.entryState()
      setEntry(state)
      if (state.upgrade?.required) {
        upgradeFromAction.current = false
        setUpgradeRequest(state.upgrade)
        setUpgradePhase('confirm')
        setUpgradeError('')
      } else if (!upgradeFromAction.current) {
        setUpgradeRequest(null)
      }
      if (state.active && state.snapshot) {
        setSnapshot(state.snapshot)
      } else {
        setSnapshot(null)
      }
    } catch (cause) {
      const upgrade = upgradeFromError(cause)
      if (upgrade?.rootPath) {
        upgradeFromAction.current = false
        setUpgradeRequest(upgrade)
        setUpgradePhase('confirm')
        setUpgradeError('')
      } else {
        setError(parseLocalLibraryError(cause).message)
      }
    } finally {
      setLoading(false)
    }
  }, [setSnapshot])

  useCachedPageEffect(() => { void loadEntry() }, [loadEntry])

  useEffect(() => {
    if (!initializing) return
    // The workbench is not mounted until entry is allowed, so initialization
    // owns its progress subscription without loading assets behind the overlay.
    return Events.On('local-library:event', (event) => {
      const payload = event.data as LocalLibraryEvent | undefined
      const current = useLocalLibraryStore.getState().snapshot
      if (!payload?.state || !current || payload.sessionId !== current.sessionId) return
      setSnapshot({ ...current, ...payload.state })
    })
  }, [initializing, snapshot?.sessionId, setSnapshot])

  // 恢复数据库会把整个 session 换掉（Go 侧 activateLibrarySession(replacement)），新
  // sessionId 与旧快照不同，工作台那条按 sessionId 过滤的监听会把它整条丢掉。备份入口
  // 搬到设置页之后，「恢复」不再由工作台发起（原先它拿到返回值就地 onSnapshot），所以
  // 这里补一条只看 kind 的监听：读一次新快照塞进 store，工作台那些依赖 snapshot.sessionId
  // 的加载会自动重跑。刻意不走 loadEntry —— 那会把界面打回 entry/loading 态闪一下。
  useEffect(() => {
    return Events.On('local-library:event', (event) => {
      const payload = event.data as LocalLibraryEvent | undefined
      if (payload?.kind !== 'restore_completed') return
      void localLibraryApi.snapshot().then(setSnapshot).catch(() => { void loadEntry() })
    })
  }, [setSnapshot, loadEntry])

  useEffect(() => {
    if (!scanRunning && !initializing) return
    let disposed = false
    let inFlight = false
    const refresh = async () => {
      if (disposed || inFlight) return
      inFlight = true
      try {
        const next = await localLibraryApi.snapshot()
        if (disposed) return
        if (useLocalLibraryStore.getState().snapshot?.sessionId !== next.sessionId) return
        setSnapshot(next)
      } catch { /* session may be closing */ }
      finally { inFlight = false }
    }
    void refresh()
    // Progress events drive the UI; polling only recovers missed events.
    const timer = window.setInterval(refresh, 2000)
    return () => { disposed = true; window.clearInterval(timer) }
  }, [scanRunning, initializing, snapshot?.sessionId, setSnapshot])

  const handleOpened = (next: LibrarySnapshot) => {
    upgradeFromAction.current = false
    setUpgradeRequest(null)
    resetNavigation()
    setPendingPath('')
    setPendingLabel('')
    setSnapshot(next)
    setEntry((current) => ({ ...current, active: true, snapshot: next }))
  }

  const handleClosed = () => {
    resetNavigation()
    setSnapshot(null)
    void loadEntry()
  }

  const handleUpgradeRequired = (info: LibraryUpgradeInfo) => {
    upgradeFromAction.current = true
    setUpgradeRequest(info)
    setUpgradePhase('confirm')
    setUpgradeError('')
  }

  const handleRequestInitialize = useCallback((path: string) => {
    // Hoist the confirm dialog to the page so it survives pendingPath overlay and
    // any Welcome remount caused by entry reload.
    setInitializePath(path)
  }, [])

  const handleInitializeConfirm = useCallback(async () => {
    if (!initializePath) return
    const path = initializePath
    setInitializePath(null)
    const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'MO Gallery Library'
    startOpening(path, copy.initialize)
    try {
      const snapshot = await localLibraryApi.initialize(path, name)
      handleOpened(snapshot)
    } catch (cause) {
      endOpening()
      toast.error(parseLocalLibraryError(cause).message)
    }
  }, [initializePath, copy.initialize, startOpening, endOpening])

  const beginUpgradeRun = (total: number) => {
    setUpgradePhase('running')
    setUpgradeError('')
    setUpgradeProgress({ current: 1, total })
  }

  const handleUpgradeStart = async () => {
    if (!upgradeRequest) return
    beginUpgradeRun(1)
    try {
      const upgraded = await localLibraryApi.upgrade(upgradeRequest.rootPath)
      setUpgradeRequest(upgraded)
      setUpgradePhase('completed')
    } catch (cause) {
      setUpgradeError(parseLocalLibraryError(cause).message)
      setUpgradePhase('failed')
    }
  }

  /**
   * Upgrade every library in the recent list that still needs it, starting with
   * the one that raised this dialog. Each target is version-checked first, so a
   * library that is already current costs a read rather than a rewrite, and the
   * library currently open is left alone: the backend refuses to upgrade it
   * while this session holds its lock.
   *
   * A failed library does not stop the run — the rest still upgrade, and the
   * dialog reports how many failed so the user knows to look again.
   */
  const handleUpgradeAll = async () => {
    const openRoot = snapshot?.rootPath ?? ''
    const seen = new Set<string>()
    const targets: string[] = []
    const addTarget = (root: string) => {
      const key = root.replace(/[\\/]+$/, '').toLowerCase()
      if (!root || seen.has(key)) return
      seen.add(key)
      targets.push(root)
    }
    if (upgradeRequest) addTarget(upgradeRequest.rootPath)
    for (const item of entry.recent) {
      if (!item.available || !item.path) continue
      if (openRoot && samePath(item.path, openRoot)) continue
      addTarget(item.path)
    }

    beginUpgradeRun(targets.length)
    let failures = 0
    const failedNames: string[] = []
    let primary: LibraryUpgradeInfo | null = null
    for (const [index, root] of targets.entries()) {
      setUpgradeProgress({ current: index + 1, total: targets.length })
      try {
        const check = await localLibraryApi.checkUpgrade(root)
        if (!check.required) continue
        const upgraded = await localLibraryApi.upgrade(root)
        if (upgradeRequest && samePath(root, upgradeRequest.rootPath)) primary = upgraded
      } catch {
        failures++
        failedNames.push(libraryLabel(root))
      }
    }

    if (primary) setUpgradeRequest(primary)
    setUpgradeProgress({ current: 0, total: 0 })
    if (failures > 0) {
      setUpgradeError(copy.upgradeBatchFailed.replace('{names}', failedNames.join('、')))
      setUpgradePhase('failed')
      return
    }
    // Only the library behind the dialog can be opened afterwards, so a run that
    // did not upgrade it returns to the confirm step rather than offering a
    // button that would fail.
    setUpgradePhase(primary ? 'completed' : 'confirm')
  }

  const handleUpgradeConfirm = async () => {
    if (!upgradeRequest) return
    try {
      const next = await localLibraryApi.open(upgradeRequest.rootPath)
      handleOpened(next)
    } catch (cause) {
      const nextUpgrade = upgradeFromError(cause)
      if (nextUpgrade) {
        setUpgradeRequest(nextUpgrade)
        setUpgradePhase('confirm')
      } else {
        setUpgradeError(parseLocalLibraryError(cause).message)
        setUpgradePhase('failed')
      }
    }
  }

  const upgradeDialog = upgradeRequest ? (
    <LocalLibraryUpgradeDialog
      copy={copy}
      info={upgradeRequest}
      phase={upgradePhase}
      error={upgradeError}
      progress={upgradeProgress}
      onStart={() => void handleUpgradeStart()}
      onUpgradeAll={() => void handleUpgradeAll()}
      onCancel={() => { if (upgradePhase !== 'running') setUpgradeRequest(null) }}
      onConfirm={() => void handleUpgradeConfirm()}
    />
  ) : null

  // 初始化确认弹窗改用 Nova Dialog：遮罩、Escape、点外部关闭都由 Radix 负责，
  // 层级沿用原来的 z-[170]（压过库升级弹窗的 160）。
  const initializeDialog = initializePath ? (
    <Dialog open onOpenChange={(next) => { if (!next) setInitializePath(null) }}>
      <DialogContent
        aria-labelledby="initialize-library-title"
        className="z-[170] w-full sm:max-w-md gap-0 rounded-xl border bg-background p-5"
        style={{ borderColor: 'var(--border)' }}
      >
        <DialogTitle id="initialize-library-title" className="text-base font-semibold">{copy.initializeConfirmTitle}</DialogTitle>
        <DialogDescription className="mt-2 text-sm leading-6 text-muted-foreground">{copy.initializeConfirmBody}</DialogDescription>
        <p className="mt-3 truncate text-xs text-muted-foreground" title={initializePath}>{initializePath}</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" onClick={() => setInitializePath(null)}>{copy.cancelAction}</Button>
          <Button onClick={() => void handleInitializeConfirm()}>{copy.initializeConfirm}</Button>
        </div>
      </DialogContent>
    </Dialog>
  ) : null

  if (error) {
    return <><div className="flex h-full items-center justify-center p-8"><div className="max-w-sm text-center"><p className="text-sm">{error}</p><Button variant="outline" size="sm" onClick={() => { toast.dismiss(); void loadEntry() }} className="mx-auto mt-4"><RefreshCw size={14} />{copy.retry}</Button></div></div>{upgradeDialog}{initializeDialog}</>
  }

  if (snapshot) {
    if (initializing && (snapshot.scan.state !== 'running' || snapshot.state !== 'open')) {
      const problem = snapshot.state === 'suspended' ? copy.librarySuspended
        : snapshot.state === 'repair_required' ? copy.libraryIdentityMismatch
        : snapshot.scan.error || (snapshot.scan.state === 'paused' ? copy.scanPaused : copy.scanFailed)
      return (
        <div className="flex h-full items-center justify-center p-8">
          <div className="max-w-sm text-center">
            <p className="text-sm">{problem}</p>
            <div className="mt-4 flex justify-center gap-2">
              {snapshot.state === 'open' && <Button variant="outline" size="sm" onClick={async () => {
                try { await localLibraryApi.startScan(); setSnapshot(await localLibraryApi.snapshot()) }
                catch (cause) { toast.error(parseLocalLibraryError(cause).message) }
              }}>{copy.retry}</Button>}
              <Button variant="outline" size="sm" onClick={async () => {
                try { await localLibraryApi.close(); handleClosed() }
                catch (cause) { toast.error(parseLocalLibraryError(cause).message) }
              }}>{copy.close}</Button>
            </div>
          </div>
        </div>
      )
    }
    return (
      <div className="relative h-full min-h-0">
        {!initializing && <LocalLibraryWorkbench copy={copy} snapshot={snapshot} onSnapshot={setSnapshot} onClose={handleClosed} active={active} selectionMode={selectionMode} existingAssetIds={existingAssetIds} onSelectionChange={onSelectionChange} />}
        {initializing && (
          <LocalLibraryOpeningOverlay
            copy={copy}
            snapshot={snapshot}
            operationLabel={copy.initializingTitle}
            onContinueInBackground={snapshot.scan.phase === 'thumbnails'
              ? () => { initializedSessions.current.add(snapshot.sessionId); setBackgroundedSession(snapshot.sessionId) }
              : undefined}
          />
        )}
        {upgradeDialog}
        {initializeDialog}
      </div>
    )
  }

  if (pendingPath) {
    const openingSnapshot = {
      sessionId: '', libraryId: '', name: '', rootPath: pendingPath, state: 'open', assetCount: 0, missingCount: 0, trashCount: 0,
      scan: { state: 'running' as const, current: 0 },
    }
    return (
      <div className="relative h-full min-h-0">
        <LocalLibraryWelcome copy={copy} recent={entry.recent} onOpened={handleOpened} onRecentChanged={loadEntry} onUpgradeRequired={handleUpgradeRequired} onOpening={startOpening} onOpeningEnd={endOpening} onRequestInitialize={handleRequestInitialize} />
        <LocalLibraryOpeningOverlay copy={copy} snapshot={openingSnapshot} operationLabel={pendingLabel} />
        {upgradeDialog}
        {initializeDialog}
      </div>
    )
  }

  return <><LocalLibraryWelcome copy={copy} recent={entry.recent} onOpened={handleOpened} onRecentChanged={loadEntry} onUpgradeRequired={handleUpgradeRequired} onOpening={startOpening} onOpeningEnd={endOpening} onRequestInitialize={handleRequestInitialize} />{upgradeDialog}{initializeDialog}</>
}
