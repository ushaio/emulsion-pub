// 系统设置 · 模型配置详情头部：标识 inline 重命名 + 删除 / 保存
// 「获取模型」属于模型清单的动作，放在清单小节标题右侧（见 ModelTable），这里不再重复

import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { Loader2, Pencil, Save, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { inputClass, inputStyle } from '@/pages/settings/shared'
import { Toggle } from './agent-ui'
import { AI_DETAIL_HEADER } from './detailHeader'
import type { AiProviderConfig } from './config'

export function ProviderDetailHeader({
  providerId, provider, isDefault, dirty, saving, autoEdit = false,
  onRename, onRequestDelete, onSave, onToggleEnabled,
}: {
  providerId: string
  provider: AiProviderConfig
  isDefault: boolean
  dirty: boolean
  saving: boolean
  /** 新建模型源后直接进入标识编辑态，方便直接命名 */
  autoEdit?: boolean
  /** 返回 false 表示标识重复，保持编辑内容不落库 */
  onRename: (nextId: string) => boolean
  onRequestDelete: () => void
  onSave: () => void
  /** 启用 / 停用该模型源：停用后不进可选清单、不参与模型解析 */
  onToggleEnabled: (enabled: boolean) => void
}) {
  const [editing, setEditing] = useState(autoEdit)
  const [idDraft, setIdDraft] = useState(providerId)
  const cancelEditRef = useRef(false)

  const startEditing = () => {
    cancelEditRef.current = false
    setIdDraft(providerId)
    setEditing(true)
  }

  const commit = () => {
    setEditing(false)
    if (cancelEditRef.current) {
      cancelEditRef.current = false
      return
    }
    if (!onRename(idDraft)) toast.error('模型源标识已存在')
  }

  return (
    <header className={`${AI_DETAIL_HEADER} justify-between gap-x-3`} style={{ borderColor: 'var(--border)' }}>
      <div className="min-w-0 flex-1">
        {editing ? (
          <Input
            autoFocus
            value={idDraft}
            onChange={e => setIdDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={e => {
              if (e.key === 'Enter') commit()
              if (e.key === 'Escape') {
                cancelEditRef.current = true
                setEditing(false)
              }
            }}
            className={`${inputClass} h-7 w-52 font-medium`}
            style={inputStyle}
            aria-label="模型源标识"
          />
        ) : (
          <div className="flex items-center gap-2">
            <h2 className="truncate font-serif text-base font-medium" style={{ color: 'var(--foreground)' }}>{providerId}</h2>
            <Button onClick={startEditing} variant="ghost" size="icon-xs"
              className="shrink-0 rounded p-1"
              style={{ color: 'var(--muted-foreground)' }}
              aria-label="重命名模型源">
              <Pencil size={13} />
            </Button>
            {isDefault && (
              <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 14%, transparent)', color: 'var(--primary)' }}>
                默认
              </span>
            )}
            {provider.disabled && (
              <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                style={{ backgroundColor: 'var(--muted)', color: 'var(--muted-foreground)' }}>
                已停用
              </span>
            )}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Toggle checked={!provider.disabled} onChange={onToggleEnabled} label="启用" />
        <span className="h-5 w-px" style={{ backgroundColor: 'var(--border)' }} />
        <Button onClick={onRequestDelete} variant="outline" size="icon"
          className="rounded-md"
          style={{ borderColor: 'var(--border)', color: 'var(--destructive)' }}
          aria-label={`删除模型源 ${providerId}`}>
          <Trash2 size={14} />
        </Button>
        <Button onClick={onSave} disabled={!dirty || saving} variant="default" size="sm"
          className="px-3.5 text-xs"
          style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}
          title={dirty ? '保存模型配置' : '没有待保存的更改'}>
          {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={14} />}
          {saving ? '保存中...' : dirty ? '保存更改' : '已保存'}
        </Button>
      </div>
    </header>
  )
}
