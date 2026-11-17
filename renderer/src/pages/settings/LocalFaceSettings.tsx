// 系统设置 · 人物识别（本地人脸检测与聚类）
//
// 文案与同目录的 LocalLibraryTab 一致走硬编码中文：设置页没有 i18n 体系。

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { toast } from 'sonner'
import { Loader2, ScanFace, ShieldCheck, Trash2, UserRound } from 'lucide-react'
import {
  cancelPeopleIndex,
  deleteAllFaceData,
  ensureFaceModels,
  faceModelsStatus,
  libraryPreferences,
  peopleErrorMessage,
  peopleIndexStatus,
  readCachedFaceModelsStatus,
  setAutoAnalyzePeople,
  startPeopleIndex,
  verifyFaceModels,
  type FaceIndexStatus,
  type FaceModelsStatus,
} from '@/features/library/local/people/api'
import { btnOutline, Section, SettingRow, Badge } from './shared'

const MODEL_STATE_LABELS: Record<string, string> = {
  idle: '未安装',
  checking: '正在校验',
  downloading: '正在下载',
  ready: '已就绪',
  failed: '安装失败',
}

/** 磁盘上有没有模型要等校验回来才知道；这段时间是「未知」，不能显示成「未安装」。 */
const MODEL_CHECKING_LABEL = '正在检查…'

const INDEX_STATE_LABELS: Record<string, string> = {
  idle: '未开始',
  running: '正在分析',
  completed: '已完成',
  failed: '失败',
  canceled: '已停止',
}

export function LocalFaceSettings() {
  // 同人物面板：首屏先用进程里最近一次读到的状态，避免重新挂载时闪一下「未安装」。
  const [models, setModels] = useState<FaceModelsStatus | null>(() => readCachedFaceModelsStatus())
  const [probing, setProbing] = useState(() => {
    const cached = readCachedFaceModelsStatus()
    return cached?.state !== 'ready' && cached?.state !== 'failed'
  })
  const [index, setIndex] = useState<FaceIndexStatus | null>(null)
  const [autoAnalyze, setAutoAnalyze] = useState(false)
  const [preferencesLoaded, setPreferencesLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  const refreshModels = useCallback(async () => {
    try {
      const next = await faceModelsStatus()
      setModels(next)
      return next
    } catch {
      // 资源库没打开时读不到模型状态：下面按钮的报错更具体。
      return null
    }
  }, [])

  const refreshIndex = useCallback(async () => {
    try {
      setIndex(await peopleIndexStatus())
    } catch {
      // 同上。
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      // 先读快照（内存读，立刻返回），再让人脸插件校验（要算几十 MB 的 sha256）。
      // 已就绪时连校验都省掉：那次哈希只会得到同样的结论。
      const known = await refreshModels()
      if (known?.state === 'ready' || known?.state === 'failed') {
        setProbing(false)
        return
      }
      setProbing(true)
      try {
        await verifyFaceModels()
      } catch {
        // 校验失败也照常显示状态：磁盘上到底有什么由 faceModelsStatus 说。
      }
      if (cancelled) return
      await refreshModels()
      if (!cancelled) setProbing(false)
    })()
    void refreshIndex()
    void (async () => {
      try {
        const preferences = await libraryPreferences()
        if (cancelled) return
        setAutoAnalyze(preferences.autoAnalyzePeople === true)
      } catch {
        // 读不到偏好就保持默认关。
      } finally {
        if (!cancelled) setPreferencesLoaded(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [refreshIndex, refreshModels])

  const modelBusy = models?.state === 'downloading' || models?.state === 'checking'
  const indexRunning = index?.state === 'running'

  // 只有真的在跑时才轮询。
  useEffect(() => {
    if (!modelBusy && !indexRunning) return
    const timer = window.setInterval(() => {
      if (modelBusy) void refreshModels()
      if (indexRunning) void refreshIndex()
    }, 1000)
    return () => window.clearInterval(timer)
  }, [indexRunning, modelBusy, refreshIndex, refreshModels])

  const downloadBytes = useMemo(() => {
    const files = models?.files ?? []
    return files.reduce(
      (acc, file) => ({ installed: acc.installed + (file.installedBytes || 0), total: acc.total + (file.totalBytes || 0) }),
      { installed: 0, total: 0 },
    )
  }, [models?.files])

  const handleInstall = async () => {
    setBusy(true)
    try {
      setModels(await ensureFaceModels())
      toast.success('人脸识别模型已就绪')
    } catch (error) {
      toast.error(peopleErrorMessage(error))
      await refreshModels()
    } finally {
      setBusy(false)
    }
  }

  const handleAutoAnalyze = async (enabled: boolean) => {
    setAutoAnalyze(enabled)
    setBusy(true)
    try {
      const preferences = await setAutoAnalyzePeople(enabled)
      setAutoAnalyze(preferences.autoAnalyzePeople === true)
    } catch (error) {
      setAutoAnalyze(!enabled)
      toast.error(peopleErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const handleAnalyze = async () => {
    setBusy(true)
    try {
      setIndex(await startPeopleIndex({}))
      toast.success('已开始分析照片')
    } catch (error) {
      toast.error(peopleErrorMessage(error))
      await refreshIndex()
    } finally {
      setBusy(false)
    }
  }

  const handleCancel = async () => {
    setBusy(true)
    try {
      await cancelPeopleIndex()
      await refreshIndex()
    } catch (error) {
      toast.error(peopleErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async () => {
    setBusy(true)
    try {
      await deleteAllFaceData(false)
      setConfirmingDelete(false)
      toast.success('已删除全部人脸数据')
      await refreshIndex()
    } catch (error) {
      toast.error(peopleErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const modelReady = models?.state === 'ready'
  const indexLabel = indexRunning ? '正在分析照片' : (INDEX_STATE_LABELS[index?.state ?? 'idle'] ?? '未开始')

  const modelTone: 'green' | 'red' | 'amber' = modelReady ? 'green' : models?.state === 'failed' ? 'red' : 'amber'

  return (
    <Section
      title="人物识别"
      description="基于本地模型进行人脸检测与智能聚类，离线运行且不上传照片。"
    >
      <div className="divide-y divide-border/40">
        <SettingRow
          title="模型状态"
          description={
            modelBusy && downloadBytes.total > 0
              ? `${MODEL_STATE_LABELS[models?.state ?? 'idle']} · ${Math.round(downloadBytes.installed / (1024 * 1024))} / ${Math.round(downloadBytes.total / (1024 * 1024))} MB`
              : '人脸检测与识别特征模型（约 37 MB）'
          }
          action={
            <div className="flex items-center gap-2">
              <Badge tone={modelTone}>
                {modelBusy || probing ? <Loader2 size={11} className="animate-spin shrink-0" /> : <ShieldCheck size={11} className="shrink-0" />}
                <span>{probing ? MODEL_CHECKING_LABEL : (MODEL_STATE_LABELS[models?.state ?? 'idle'] ?? models?.state ?? '未知')}</span>
              </Badge>
              <Button variant="outline" size="sm"
                type="button"
                className={btnOutline}
                disabled={busy || modelBusy || probing}
                onClick={() => void handleInstall()}
              >
                {probing || modelReady ? '校验' : '下载'}
              </Button>
            </div>
          }
        />
        {models?.errorText && (
          <div className="py-1.5 text-[11px] text-destructive">{models.errorText}</div>
        )}

        <SettingRow
          title="自动分析"
          description="扫描完成后自动检测与聚类新入库照片"
          action={
            <Switch
              aria-label="自动分析"
              disabled={busy || !preferencesLoaded}
              checked={autoAnalyze}
              onCheckedChange={(checked) => void handleAutoAnalyze(checked)}
            />
          }
        />

        <SettingRow
          title="全库照片分析"
          description={index && index.total > 0 ? `共 ${index.total} 张 · 已分析 ${index.processed} 张 · 发现 ${index.faces} 张人脸` : '未开始分析'}
          action={
            <div className="flex items-center gap-2">
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {indexRunning && <Loader2 size={13} className="animate-spin text-primary shrink-0" />}
                <span>{indexLabel}</span>
              </span>
              {indexRunning ? (
                <Button variant="outline" size="sm" type="button" className={btnOutline} disabled={busy} onClick={() => void handleCancel()}>
                  停止
                </Button>
              ) : (
                <Button variant="outline" size="sm" type="button" className={btnOutline} disabled={busy || !modelReady} onClick={() => void handleAnalyze()}>
                  开始分析
                </Button>
              )}
            </div>
          }
        />
        {index?.state === 'failed' && index.errorText && (
          <div className="py-1.5 text-[11px] text-destructive">{index.errorText}</div>
        )}

        <SettingRow
          title="人脸数据管理"
          description="清空已识别的人脸聚类与特征数据（原照片不受影响）"
          action={
            confirmingDelete ? (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-destructive font-medium">确认清空？</span>
                <Button variant="destructive" size="sm"
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDelete()}
                  className="flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium bg-destructive text-destructive-foreground hover:opacity-90 disabled:opacity-50"
                >
                  <Trash2 size={13} />
                  确认
                </Button>
                <Button variant="outline" size="sm" type="button" className={btnOutline} disabled={busy} onClick={() => setConfirmingDelete(false)}>
                  取消
                </Button>
              </div>
            ) : (
              <Button variant="outline" size="sm"
                type="button"
                className={btnOutline}
                disabled={busy}
                onClick={() => setConfirmingDelete(true)}
              >
                <Trash2 size={13} />
                清空数据
              </Button>
            )
          }
        />
      </div>
    </Section>
  )
}