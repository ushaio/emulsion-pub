import { useCallback, useEffect, useRef, useState } from 'react'
import { Events } from '@wailsio/runtime'
import { Loader2, Power, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useDownloadQueue, type DownloadTaskStatus } from '@/contexts/DownloadQueueContext'
import { useUploadQueue, type UploadTaskStatus } from '@/contexts/UploadQueueContext'
import { t } from '@/lib/i18n'
import { topLayerZClass } from '@/lib/ui/overlay-layers'
import { usePreferences } from '@/store/preferences'
import {
  APP_CLOSE_REQUEST_EVENT,
  APP_QUIT_REQUEST_EVENT,
  confirmAppClose,
  flushUnsavedChanges,
  hideAppToTray,
  setAppCloseGuardArmed,
} from '@/lib/desktop/app-close-guard'

type PendingClose = 'idle' | 'saved' | 'failed'

/** 落盘最多等多久：超时按「没能保存」处置，保证窗口始终关得掉。 */
const FLUSH_TIMEOUT_MS = 15_000

/**
 * 还在跑的队列状态（`completed` / `failed` 之外的都是没结束的）。
 * 只有这两个队列有全局状态：退出会真的把它们腰斩，所以要在提示里点名。
 */
const UPLOAD_ACTIVE_STATUSES: UploadTaskStatus[] = ['pending', 'checking', 'syncing', 'compressing', 'uploading']
const DOWNLOAD_ACTIVE_STATUSES: DownloadTaskStatus[] = ['pending', 'downloading', 'importing']

/**
 * 关窗守卫：Go 侧拦下关闭后往前端发 `desktop:close-requested`，这里先把编辑器里
 * 还没落盘的正文写进文件，再让用户在「最小化到托盘」和「退出程序」之间选一个。
 * 退出意图明确的那条路（托盘菜单的「退出程序」、macOS 的 ⌘Q）发的是
 * `desktop:quit-requested`：同样先落盘，但落完直接退出，不再弹确认框 —— 用户已经点过
 * 「退出」了（见 app_tray.go 的 quitFromTray）。
 *
 * 为什么必须由 Go 拦：WebView 的 beforeunload 在真实关窗时不可靠（确认框不弹、
 * 异步保存也来不及走完），而窗口一销毁，编辑器里那 2 秒防抖还没触发的改动就再也
 * 拿不回来了。
 *
 * 为什么关窗每次都弹：关窗既可能只是想把窗口收进托盘接着用，也可能是真的要收工走人，
 * 这一点只有用户知道 —— 所以交给用户当场决定，而不是替他猜。提示语只说「确定要
 * 退出吗」，只在真的有东西会丢时才加细节（没保存的正文、在跑的上传/下载）。
 */
export function AppCloseGuard() {
  const { language } = usePreferences()
  const { tasks: uploadTasks } = useUploadQueue()
  const { tasks: downloadTasks } = useDownloadQueue()
  const [pending, setPending] = useState<PendingClose | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  // 弹框已经开着时再收到关窗请求（又按了一次 Alt+F4 / 又点了关闭按钮）就忽略，
  // 免得把用户正在看的结果换成另一次落盘的结果。
  const dialogRef = useRef(false)

  // 前端没挂上守卫时 Go 不拦关闭：渲染层要是加载失败，窗口仍然关得掉。
  useEffect(() => {
    setAppCloseGuardArmed(true)
    return () => setAppCloseGuardArmed(false)
  }, [])

  const handleCloseRequest = useCallback(async (mode: 'ask' | 'quit') => {
    // 明确退出时即使确认框正开着也照样往下走：用户要的就是退出，不该因为上一次关窗
    // 留下的框还开着就不响应。
    if (busyRef.current || (dialogRef.current && mode === 'ask')) return
    busyRef.current = true
    setBusy(true)
    try {
      // 落盘有可能卡住（挂在一次没回来的 IPC 上）。超时就当作「没能保存」交给
      // 下面的确认框：用户至少还能选退出，不会被一个关不掉的窗口困住。
      const { hadChanges, failed } = await Promise.race([
        flushUnsavedChanges(),
        new Promise<{ hadChanges: boolean; failed: boolean }>((resolve) => {
          setTimeout(() => resolve({ hadChanges: true, failed: true }), FLUSH_TIMEOUT_MS)
        }),
      ])
      if (mode === 'quit') {
        // 明确退出：落盘结果不再需要用户裁决（保存失败也只能如实退出，Go 侧还有兜底
        // 计时器在等），把可能开着的确认框收掉，直接退出。
        dialogRef.current = false
        setPending(null)
        confirmAppClose()
        return
      }
      dialogRef.current = true
      // 没存东西也要问：这时问的是「收进托盘还是退出」，不是「要不要保存」。
      setPending(failed ? 'failed' : hadChanges ? 'saved' : 'idle')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    const offCloseRequest = Events.On(APP_CLOSE_REQUEST_EVENT, () => {
      void handleCloseRequest('ask')
    })
    // 托盘菜单的「退出程序」与 macOS 的 ⌘Q：落完盘直接退出，不弹确认框。
    const offQuitRequest = Events.On(APP_QUIT_REQUEST_EVENT, () => {
      void handleCloseRequest('quit')
    })
    return () => {
      offCloseRequest()
      offQuitRequest()
    }
  }, [handleCloseRequest])

  const closeDialog = useCallback(() => {
    dialogRef.current = false
    setPending(null)
  }, [])

  // 最小化到托盘：窗口藏起来，应用继续跑 —— 托盘图标（或再启动一次应用）是回来的路。
  const minimiseToTray = useCallback(() => {
    hideAppToTray()
    closeDialog()
  }, [closeDialog])

  const failed = pending === 'failed'
  const activeUploads = uploadTasks.filter((task) => UPLOAD_ACTIVE_STATUSES.includes(task.status)).length
  const activeDownloads = downloadTasks.filter((task) => DOWNLOAD_ACTIVE_STATUSES.includes(task.status)).length
  const activeTotal = activeUploads + activeDownloads
  // 退出会丢东西（没保存的正文）或腰斩任务（在跑的上传/下载）时，退出按钮让位给
  // 「最小化到托盘」：误按一次关闭不该付出这些代价。
  const risky = failed || activeTotal > 0

  return (
    <>
      {busy ? (
        <div className={`fixed bottom-6 right-6 ${topLayerZClass} flex items-center gap-2 rounded-lg border bg-background/95 px-3 py-2 text-xs shadow-lg`}>
          <Loader2 size={13} className="animate-spin" />
          {t('admin.app_close_saving', language)}
        </div>
      ) : null}

      {/* 退出确认是全局入口：必须压过系统设置（z-[170]）等一切浮层，内容和遮罩都用
          topLayerZClass。只抬 content 不抬 overlay 的话，设置弹窗仍会站在遮罩之上，
          看起来像「确认框浮在设置页表面」，点哪都像在设置里。 */}
      <AlertDialog open={pending !== null} onOpenChange={(next) => { if (!next) closeDialog() }}>
        <AlertDialogContent
          className={`${topLayerZClass} sm:max-w-sm`}
          overlayClassName={topLayerZClass}
        >
            <div className="flex items-start gap-3">
              <span
                className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${
                  risky ? 'bg-destructive/10 text-destructive' : 'bg-secondary'
                }`}
              >
                {failed ? <TriangleAlert size={17} /> : <Power size={17} />}
              </span>
              <div className="min-w-0 flex-1">
                <AlertDialogHeader>
                  <AlertDialogTitle className="text-sm font-semibold">
                    {t(failed ? 'admin.app_close_failed_title' : 'admin.app_close_title', language)}
                  </AlertDialogTitle>
                  <AlertDialogDescription className="mt-2 text-xs leading-5 text-muted-foreground">{t('admin.app_close_body_idle', language)}</AlertDialogDescription>
                </AlertDialogHeader>

                {failed ? (
                  <p className="mt-1.5 text-xs leading-5 text-destructive">{t('admin.app_close_failed_body', language)}</p>
                ) : null}

                {activeUploads > 0 || activeDownloads > 0 ? (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs leading-5 text-muted-foreground">
                    {activeUploads > 0 ? (
                      <li>{t('admin.app_close_upload_active', language).replace('{n}', String(activeUploads))}</li>
                    ) : null}
                    {activeDownloads > 0 ? (
                      <li>{t('admin.app_close_download_active', language).replace('{n}', String(activeDownloads))}</li>
                    ) : null}
                  </ul>
                ) : null}

                {activeTotal > 0 ? (
                  <p className="mt-1.5 text-xs leading-5 text-destructive">{t('admin.app_close_active_hint', language)}</p>
                ) : null}

                {pending === 'saved' ? (
                  <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{t('admin.app_close_saved_body', language)}</p>
                ) : null}
              </div>
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel size="sm" className="text-xs">
                {t('common.cancel', language)}
              </AlertDialogCancel>
              <Button
                type="button"
                size="sm"
                variant={risky ? 'default' : 'outline'}
                onClick={minimiseToTray}
                className="text-xs"
              >
                {t('admin.app_close_to_tray', language)}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={risky ? 'outline' : 'default'}
                onClick={confirmAppClose}
                className="text-xs"
              >
                {t('admin.app_close_quit', language)}
              </Button>
            </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
