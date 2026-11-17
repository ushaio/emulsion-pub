// 设置 · 本地文章存放位置（文章创作的本地根目录）
//
// 这是**本地**设置：值落在 config.json 的 articles.workspace_path，
// 走 App 自己的 Get/SetArticleWorkspaceDir，不经远端 /admin/settings/ ——
// 没连服务器时也必须能改，因为文章创作本身就是本地优先的。

import { useCallback, useEffect, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { FolderOpen, HardDrive, Loader2, RotateCcw } from 'lucide-react'
import {
  GetArticleWorkspaceDir,
  GetDefaultArticleWorkspaceDir,
  OpenArticleWorkspace,
  SelectArticleWorkspaceDir,
  SetArticleWorkspaceDir,
} from '@/../bindings/mo-gallery-desktop/app'
import { Section, SettingRow, btnOutline, btnPrimary, inputClass, inputStyle, getErrorMessage } from './shared'

/** 两个路径是否指向同一个位置（分隔符与大小写不敏感，末尾分隔符忽略——Windows 盘符大小写会变） */
function sameLocation(a: string, b: string): boolean {
  const normalize = (value: string) => value.trim().replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
  return !!a.trim() && !!b.trim() && normalize(a) === normalize(b)
}

/** 迁移必须是绝对路径：相对路径按进程当前目录解析，换一次启动目录就找不到文章了 */
function isAbsoluteLocation(value: string): boolean {
  const path = value.trim()
  return path.startsWith('/') || path.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(path)
}

export function ArticleWorkspaceSection() {
  const [current, setCurrent] = useState('')
  const [editing, setEditing] = useState('')
  const [fallback, setFallback] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const [dir, defaultDir] = await Promise.all([GetArticleWorkspaceDir(), GetDefaultArticleWorkspaceDir()])
      setCurrent(dir || '')
      setEditing(dir || '')
      setFallback(defaultDir || '')
    } catch (error) {
      toast.error(getErrorMessage(error) || '无法读取文章存放位置')
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const pending = editing.trim()
  const changed = pending !== '' && pending !== current
  const usingDefault = sameLocation(current, fallback)

  const pickDirectory = async () => {
    try {
      const dir = await SelectArticleWorkspaceDir()
      if (dir) setEditing(dir)
    } catch (error) {
      toast.error(getErrorMessage(error) || '选择目录失败')
    }
  }

  // Go 侧先搬迁、再写配置，写配置失败还会把文章搬回来：配置与文件同进同退，
  // 不会出现「配置指向空目录」或「文章在新目录而配置还在旧路径」。
  // 切换过程中正在编辑的草稿请先保存：编辑器每几秒自动保存一次，迁移与自动保存
  // 在 Go 侧互斥，但界面上正在编辑的内容以最后一次保存为准。
  const applyDirectory = async (target: string) => {
    const value = target.trim()
    if (!value) return
    if (!isAbsoluteLocation(value)) {
      toast.error('请填写绝对路径，例如 D:\\mo-gallery-articles')
      return
    }
    if (sameLocation(value, current)) return
    setBusy(true)
    try {
      await SetArticleWorkspaceDir(value)
      toast.success('存放位置已更改，原有文章已迁移到新目录')
      await load()
    } catch (error) {
      toast.error(getErrorMessage(error) || '更改文章存放位置失败')
    } finally {
      setBusy(false)
    }
  }

  const openDirectory = async () => {
    try {
      await OpenArticleWorkspace()
    } catch (error) {
      toast.error(getErrorMessage(error) || '无法打开文章存放位置')
    }
  }

  return (
    <Section
      title="本地文章存放位置"
      description="管理叙事与博客创作的本地根目录。切换目录将自动迁移已有文章与素材。"
    >
      <div className="space-y-4">
        <SettingRow
          title="当前目录"
          description={
            <span className="font-mono text-[11px] break-all">
              {current || '—'}
            </span>
          }
          action={
            <div className="flex items-center gap-2">
              <span
                className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px]"
                style={{
                  borderColor: usingDefault ? 'var(--border)' : 'var(--primary)',
                  color: usingDefault ? 'var(--muted-foreground)' : 'var(--primary)',
                }}
              >
                <HardDrive size={11} />
                {usingDefault ? '默认位置' : '自定义'}
              </span>
              <Button variant="outline" size="sm" type="button" onClick={() => void openDirectory()} disabled={busy} className={btnOutline}>
                <FolderOpen size={13} />
                打开
              </Button>
            </div>
          }
        />

        <div className="rounded-lg border p-3 bg-secondary/20" style={{ borderColor: 'var(--border)' }}>
          <div className="mb-2 text-xs font-medium text-foreground">更改存放目录</div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={editing}
              onChange={(event) => setEditing(event.target.value)}
              spellCheck={false}
              placeholder={fallback || '选择新的文章存放路径'}
              className={`${inputClass} min-w-64 flex-1 font-mono`}
              style={inputStyle}
            />
            <Button variant="outline" size="sm" type="button" onClick={() => void pickDirectory()} disabled={busy} className={btnOutline}>
              <FolderOpen size={13} />
              浏览…
            </Button>
            <Button variant="outline" size="sm"
              type="button"
              onClick={() => void applyDirectory(editing)}
              disabled={busy || !changed}
              className={btnPrimary}
              style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}
            >
              {busy ? <Loader2 size={13} className="animate-spin" /> : null}
              迁移保存
            </Button>
            <Button variant="outline" size="sm"
              type="button"
              onClick={() => void applyDirectory(fallback)}
              disabled={busy || !fallback || usingDefault}
              className={btnOutline}
              title="恢复为应用数据目录"
            >
              <RotateCcw size={13} />
              恢复默认
            </Button>
          </div>
        </div>
      </div>
    </Section>
  )
}
