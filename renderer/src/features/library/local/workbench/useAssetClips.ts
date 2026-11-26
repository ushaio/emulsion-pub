import { useCallback, useEffect, useRef, useState } from 'react'
import { Events } from '@wailsio/runtime'
import { localLibraryApi } from '@/features/library/local/api'
import { parseLocalLibraryError } from '@/features/library/local/api'
import type { LocalAssetClip, LocalClipExportProgress, LocalFFmpegStatus } from '@/features/library/local/types'

export interface AssetClipsState {
  clips: LocalAssetClip[]
  /**
   * 这份 clips 属于哪个资源。切换资源到新数据到位之间，clips 还是上一条的；
   * 常驻播放器要靠它挡住「把上一条的片段写进新资源」和「列表里闪一下别人的片段」。
   */
  forAssetId: string | null
  loading: boolean
  error: string | null
  reload: () => Promise<void>
  createClip: (input: { title: string, startMs: number, endMs: number, notes?: string, colorLabel?: string }) => Promise<LocalAssetClip | null>
  updateClip: (id: string, patch: { title?: string, notes?: string, startMs?: number, endMs?: number, colorLabel?: string, rating?: number }) => Promise<void>
  deleteClip: (id: string) => Promise<void>
}

/**
 * Loads and mutates the clips of one asset. Used by the player and the
 * details panel; both share the same reload semantics.
 */
export function useAssetClips(assetId: string | undefined): AssetClipsState {
  const [clips, setClips] = useState<LocalAssetClip[]>([])
  const [forAssetId, setForAssetId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestIdRef = useRef(0)

  const reload = useCallback(async () => {
    if (!assetId) {
      setClips([])
      setForAssetId(null)
      return
    }
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setLoading(true)
    try {
      const items = await localLibraryApi.listAssetClips(assetId)
      if (requestIdRef.current === requestId) {
        setClips(items)
        setForAssetId(assetId)
      }
    } catch (cause) {
      if (requestIdRef.current === requestId) setError(parseLocalLibraryError(cause).message)
    } finally {
      if (requestIdRef.current === requestId) setLoading(false)
    }
  }, [assetId])

  useEffect(() => {
    void reload()
  }, [reload])

  const createClip = useCallback(async (input: { title: string, startMs: number, endMs: number, notes?: string, colorLabel?: string }) => {
    if (!assetId) return null
    try {
      const clip = await localLibraryApi.createAssetClip({ assetId, ...input })
      await reload()
      setError(null)
      return clip
    } catch (cause) {
      setError(parseLocalLibraryError(cause).message)
      return null
    }
  }, [assetId, reload])

  const updateClip = useCallback(async (id: string, patch: { title?: string, notes?: string, startMs?: number, endMs?: number, colorLabel?: string, rating?: number }) => {
    try {
      await localLibraryApi.updateAssetClip(id, patch)
      await reload()
      setError(null)
    } catch (cause) {
      setError(parseLocalLibraryError(cause).message)
    }
  }, [reload])

  const deleteClip = useCallback(async (id: string) => {
    try {
      await localLibraryApi.deleteAssetClip(id)
      await reload()
      setError(null)
    } catch (cause) {
      setError(parseLocalLibraryError(cause).message)
    }
  }, [reload])

  return { clips, forAssetId, loading, error, reload, createClip, updateClip, deleteClip }
}

export type ClipExportTone = 'info' | 'success' | 'error'

export interface ClipExportState {
  ffmpegAvailable: boolean
  ffmpegChecked: boolean
  /** 当前平台有没有可直接下载的构建；没有时只能靠用户自己装。 */
  ffmpegInstallable: boolean
  /** 没有可下载构建时的手动安装指引（后端给出绝对路径）。 */
  ffmpegInstallHint: string | null
  installingFFmpeg: boolean
  /** 后端的原始安装状态（idle / downloading / extracting / verifying / installed / failed）。 */
  ffmpegInstallState: string
  ffmpegInstallError: string | null
  /** 0~100；下载阶段按字节算，解包/校验阶段停在 100。 */
  installPercent: number
  installFFmpeg: () => void
  exportingClipId: string | null
  exportPercent: number
  exportMessage: string | null
  /** 消息的语气，决定详情面板把它弹成成功还是失败的 toast。 */
  exportMessageTone: ClipExportTone
  /** 每来一条新消息自增；同一句话连续出现两次也要能各弹一次。 */
  exportMessageSeq: number
  exportClip: (clipId: string) => Promise<void>
  clearMessage: () => void
}

const FFMPEG_INSTALL_STATES = new Set(['downloading', 'extracting', 'verifying'])

/**
 * Shared clip-export driver: reads the backend ffmpeg status once, exposes a
 * one-click install (the app ships without ffmpeg), polls while the download
 * runs, triggers the save-dialog flow, and tracks export progress arriving on
 * the "local-library:clip-export" event.
 */
export function useClipExport(messages: { completed: string, failed: string, cancelled: string, ffmpegMissingBody: string }): ClipExportState {
  const [ffmpegStatus, setFFmpegStatus] = useState<LocalFFmpegStatus | null>(null)
  const [exportingClipId, setExportingClipId] = useState<string | null>(null)
  const [exportPercent, setExportPercent] = useState(0)
  const [exportMessage, setExportMessageState] = useState<string | null>(null)
  const [exportMessageTone, setExportMessageTone] = useState<ClipExportTone>('info')
  const [exportMessageSeq, setExportMessageSeq] = useState(0)
  const messagesRef = useRef(messages)
  messagesRef.current = messages

  const setExportMessage = useCallback((text: string, tone: ClipExportTone = 'info') => {
    setExportMessageState(text)
    setExportMessageTone(tone)
    setExportMessageSeq((seq) => seq + 1)
  }, [])

  useEffect(() => {
    localLibraryApi.ffmpegStatus()
      .then((status) => setFFmpegStatus(status ?? null))
      .catch(() => setFFmpegStatus(null))
  }, [])

  const installingFFmpeg = ffmpegStatus?.state ? FFMPEG_INSTALL_STATES.has(ffmpegStatus.state) : false

  // 下载期间轮询后端状态：不走事件通道，省得再维护一套推流；进度只在用户
  // 真正等待时（状态非 idle）才发请求。
  useEffect(() => {
    if (!installingFFmpeg) return
    let disposed = false
    const timer = window.setInterval(() => {
      localLibraryApi.ffmpegStatus()
        .then((status) => { if (!disposed) setFFmpegStatus(status ?? null) })
        .catch(() => { if (!disposed) setFFmpegStatus((current) => current ? { ...current, state: 'failed', error: '无法读取下载状态' } : current) })
    }, 500)
    return () => { disposed = true; window.clearInterval(timer) }
  }, [installingFFmpeg])

  const installFFmpeg = useCallback(() => {
    setFFmpegStatus((current) => current
      ? { ...current, state: 'downloading', receivedBytes: 0, totalBytes: 0, error: undefined }
      : current)
    localLibraryApi.installFFmpeg()
      .then((status) => setFFmpegStatus(status ?? null))
      .catch((cause) => {
        setFFmpegStatus((current) => current
          ? { ...current, state: 'failed', error: parseLocalLibraryError(cause).message }
          : current)
      })
  }, [])

  useEffect(() => {
    const unsubscribe = Events.On('local-library:clip-export', (event) => {
      const progress = event.data as LocalClipExportProgress | undefined
      if (!progress) return
      if (progress.state === 'progress') {
        setExportingClipId(progress.clipId)
        setExportPercent(progress.percent ?? 0)
        return
      }
      setExportingClipId(null)
      setExportPercent(0)
      if (progress.state === 'completed') setExportMessage(messagesRef.current.completed, 'success')
      else if (progress.state === 'failed') {
        setExportMessage(`${messagesRef.current.failed}${progress.error ? `：${progress.error}` : ''}`, 'error')
        // 失败的原因可能正是 ffmpeg 被删掉了：重取一次状态，缺了就重新亮出下载入口。
        localLibraryApi.ffmpegStatus()
          .then((status) => setFFmpegStatus(status ?? null))
          .catch(() => {})
      }
      else if (progress.state === 'cancelled') setExportMessage(messagesRef.current.cancelled)
    })
    return unsubscribe
  }, [])

  const exportClip = useCallback(async (clipId: string) => {
    try {
      const result = await localLibraryApi.exportAssetClip(clipId)
      if (result.state === 'cancelled') {
        setExportMessage(messagesRef.current.cancelled)
        return
      }
      setExportingClipId(clipId)
      setExportPercent(0)
      // 开始导出不提示：按钮本身已经进入「百分比 + 转圈」状态，说了反而是噪音。
    } catch (cause) {
      const message = parseLocalLibraryError(cause)
      setExportMessage(message.code === 'FFMPEG_UNAVAILABLE' ? messagesRef.current.ffmpegMissingBody : `${messagesRef.current.failed}：${message.message}`, 'error')
      // 同一个理由：报错说 ffmpeg 不可用时，顺手重取状态，让下载入口立刻出现。
      if (message.code === 'FFMPEG_UNAVAILABLE') {
        localLibraryApi.ffmpegStatus()
          .then((status) => setFFmpegStatus(status ?? null))
          .catch(() => {})
      }
    }
  }, [])

  const installPercent = ffmpegStatus
    ? (ffmpegStatus.state === 'downloading'
      ? (ffmpegStatus.totalBytes && ffmpegStatus.totalBytes > 0
        ? Math.min(99, Math.round((ffmpegStatus.receivedBytes ?? 0) * 100 / ffmpegStatus.totalBytes))
        : 0)
      : (FFMPEG_INSTALL_STATES.has(ffmpegStatus.state) ? 100 : 0))
    : 0

  return {
    ffmpegAvailable: Boolean(ffmpegStatus?.available),
    ffmpegChecked: ffmpegStatus !== null,
    ffmpegInstallable: Boolean(ffmpegStatus?.installable),
    ffmpegInstallHint: ffmpegStatus?.hint ?? null,
    installingFFmpeg,
    ffmpegInstallState: ffmpegStatus?.state ?? 'idle',
    ffmpegInstallError: ffmpegStatus?.error || null,
    installPercent,
    installFFmpeg,
    exportingClipId,
    exportPercent,
    exportMessage,
    exportMessageTone,
    exportMessageSeq,
    exportClip,
    clearMessage: () => setExportMessageState(null),
  }
}
