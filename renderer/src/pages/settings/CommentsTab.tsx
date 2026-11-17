// 系统设置 · 评论（与 Web 端一致：Manage + Config 子标签）
//
// 管理列表走云服务分派层（lib/api/desktop-library）：自部署 → 站点代理
// /api/admin/comments，MO云 → 官网 /api/site/comments（契约 §3.2）。
// 配置子标签在 MO 模式下改读官网站点设置的 commentsEnabled / commentsModeration
// （自部署的评论提供者/API Key 等服务端配置对 MO 无意义）。

import { useState, useCallback, useEffect } from 'react'
import { toast } from 'sonner'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import { useCloudService } from '@/store/cloud-service'
import { usePreferences } from '@/store/preferences'
import { t } from '@/lib/i18n'
import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { DeleteComment, GetComments, UpdateCommentStatus } from '@/lib/api/desktop-library'
import {
  getOfficialSiteSettings,
  updateOfficialSiteSettings,
  isCloudLoginRequired,
  OfficialCloudError,
  type OfficialSiteSettings,
} from '@/lib/official/cloud'
import type * as services from '@/types/service-models'
import {
  Loader2,
  Trash2,
  X,
  Check,
} from 'lucide-react'
import { inputClass, inputStyle, textareaClass, STATUS_COLORS, Badge, Section, Field, SettingRow } from './shared'
type CommentsSubTab = 'manage' | 'config'

// ─── Tab 4: 评论（与 Web 端一致：Manage + Config 子标签） ──

export function CommentsTab({ config, updateConfig }: {
  config: Record<string, string>
  updateConfig: (key: string, value: string) => void
}) {
  const cloudService = useCloudService((state) => state.service)
  const [subTab, setSubTab] = useState<CommentsSubTab>('manage')

  return (
    <div className="space-y-4">
      {/* 子标签切换 */}
      <div className="flex gap-1 border-b pb-2" style={{ borderColor: 'var(--border)' }}>
        {[
          { key: 'manage' as const, label: '管理' },
          { key: 'config' as const, label: '配置' },
        ].map(({ key, label }) => (
          <Button key={key} onClick={() => setSubTab(key)} variant="ghost" size="sm"
            className="px-3 py-1.5 text-xs rounded-md"
            style={{
              backgroundColor: subTab === key ? 'var(--accent)' : 'transparent',
              color: subTab === key ? 'var(--accent-foreground)' : 'var(--muted-foreground)',
            }}>
            {label}
          </Button>
        ))}
      </div>

      {subTab === 'manage' && <CommentsManageTab />}
      {subTab === 'config' && (
        cloudService === 'mo'
          ? <MoCommentsConfigSection />
          : <CommentsConfigTab config={config} updateConfig={updateConfig} />
      )}
    </div>
  )
}

/** MO 模式的评论配置：官网 UserSiteSetting 的 commentsEnabled / commentsModeration。 */
function MoCommentsConfigSection() {
  const [settings, setSettings] = useState<OfficialSiteSettings | null>(null)
  const [serverBacked, setServerBacked] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    setServerBacked(true)
    getOfficialSiteSettings()
      .then((value) => { if (!cancelled) setSettings(value) })
      .catch((error: unknown) => {
        if (cancelled) return
        if (error instanceof OfficialCloudError && error.status === 404) {
          // 旧版官网没有 /api/site：无配置可改，给出说明而不是空白开关。
          setServerBacked(false)
          return
        }
        toast.error(error instanceof Error ? error.message : '评论配置加载失败')
      })
    return () => { cancelled = true }
  }, [])

  const patchSettings = async (patch: { commentsEnabled?: boolean; commentsModeration?: boolean }) => {
    if (saving) return
    const previous = settings
    setSettings((current) => (current ? { ...current, ...patch } : current))
    setSaving(true)
    try {
      setSettings(await updateOfficialSiteSettings(patch))
    } catch (error: unknown) {
      setSettings(previous)
      toast.error(error instanceof Error ? error.message : '评论配置保存失败')
    } finally {
      setSaving(false)
    }
  }

  if (!serverBacked) {
    return (
      <Section title="评论配置">
        <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
          官网版本较旧，暂不支持在此维护评论开关；升级官网后自动可用。
        </p>
      </Section>
    )
  }

  const commentsEnabled = settings?.commentsEnabled === true
  const commentsModeration = settings?.commentsModeration !== false
  const loading = settings === null

  return (
    <Section title="评论设置" description="管理 MO 云个人站点（/user/{用户名}）的访客互动。">
      <div className="divide-y divide-border/40">
        <SettingRow
          title="开启访客评论"
          description="允许已登录官方账号的访客在个人主页发表评论"
          action={
            <SwitchRow
              checked={commentsEnabled}
              disabled={loading || saving}
              label={loading ? '加载中' : saving ? '保存中' : commentsEnabled ? '已开启' : '已关闭'}
              onChange={(checked) => void patchSettings({ commentsEnabled: checked })}
            />
          }
        />
        <SettingRow
          title="评论审核模式"
          description={commentsModeration ? '新评论需人工审核后公开' : '新评论无需审核直接展示'}
          action={
            <SwitchRow
              checked={commentsModeration}
              disabled={loading || saving || !commentsEnabled}
              label={commentsModeration ? '人工审核' : '直接展示'}
              onChange={(checked) => void patchSettings({ commentsModeration: checked })}
            />
          }
        />
      </div>
    </Section>
  )
}

/** 与 SiteTab 个人站点开关同款的小号 Switch。 */
function SwitchRow({ checked, disabled, label, onChange }: {
  checked: boolean
  disabled?: boolean
  label: string
  onChange: (checked: boolean) => void
}) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <Switch
        checked={checked}
        disabled={disabled}
        aria-busy={disabled}
        aria-label={label}
        onCheckedChange={onChange}
      />
      <span style={{ color: 'var(--muted-foreground)' }}>{label}</span>
    </div>
  )
}

function CommentsManageTab() {
  const { language } = usePreferences()
  // 评论列表经 desktop-library 按云服务分派（GetComments 调用时取 store 当前值），
  // 此处只需订阅云身份变化信号，切换云服务 / scope 轮换后重新拉取。
  const cloudScopeRevision = useDataRevision('cloud-scope')
  const [comments, setComments] = useState<services.CommentDTO[]>([])
  const [loading, setLoading] = useState(false)
  const [statusFilter, setStatusFilter] = useState('')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [deleteTarget, setDeleteTarget] = useState<services.CommentDTO | null>(null)

  const fetchComments = useCallback(async () => {
    setLoading(true)
    try {
      const result = await GetComments({
        status: statusFilter, photoId: '', page, limit: 20,
      })
      setComments(result?.data || [])
      setTotal(result?.meta?.total || 0)
    } catch (error) {
      // MO 会话失效：清空列表，不把上一朵云 / 已过期的评论继续留在界面上；
      // 本地会话镜像由 OfficialAuthContext 订阅同一信号后丢弃，页面自然回到未登录态。
      if (isCloudLoginRequired(error)) {
        setComments([])
        setTotal(0)
      }
    } finally { setLoading(false) }
  }, [statusFilter, page])

  useCachedPageEffect(() => { void fetchComments() }, [cloudScopeRevision, fetchComments])

  const updateStatus = async (id: string, status: string) => {
    try {
      await UpdateCommentStatus(id, status)
      fetchComments()
    } catch {}
  }

  const deleteComment = async () => {
    if (!deleteTarget) return
    try {
      await DeleteComment(deleteTarget.id)
      setDeleteTarget(null)
      fetchComments()
    } catch {}
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <SelectDropdown
          value={statusFilter}
          options={[
            { value: 'pending', label: '待审核' },
            { value: 'approved', label: '已通过' },
            { value: 'rejected', label: '已拒绝' },
          ]}
          onChange={value => { setStatusFilter(String(value)); setPage(1) }}
          placeholder="全部状态"
          clearLabel="全部状态"
          size="sm"
          ariaLabel="评论状态筛选"
          className="w-36"
        />
        <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{total} 条评论</span>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-8" style={{ color: 'var(--muted-foreground)' }}>
          <Loader2 size={16} className="animate-spin" />
        </div>
      ) : comments.length === 0 ? (
        <p className="text-xs py-4" style={{ color: 'var(--muted-foreground)' }}>暂无评论</p>
      ) : (
        <div className="space-y-2">
          {comments.map(c => (
            <div key={c.id} className="px-4 py-3 rounded-lg border"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}>
              <div className="flex items-start justify-between">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{c.author}</span>
                    <Badge tone={c.status === 'approved' ? 'green' : c.status === 'rejected' ? 'red' : undefined}>
                      {c.status === 'pending' ? '待审核' : c.status === 'approved' ? '已通过' : '已拒绝'}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs" style={{ color: 'var(--foreground)' }}>{c.content}</p>
                  <p className="mt-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                    {c.email && `${c.email} · `}{new Date(c.createdAt).toLocaleString()}
                  </p>
                </div>
                <div className="ml-2 flex shrink-0 items-center gap-0.5">
                  {c.status !== 'approved' && (
                    <Button onClick={() => updateStatus(c.id, 'approved')} variant="outline" size="icon-sm"
                      className="rounded-md"
                      style={{ borderColor: 'var(--border)', color: STATUS_COLORS.green.fg }} title="通过" aria-label="通过">
                      <Check size={13} />
                    </Button>
                  )}
                  {c.status !== 'rejected' && (
                    <Button onClick={() => updateStatus(c.id, 'rejected')} variant="outline" size="icon-sm"
                      className="rounded-md"
                      style={{ borderColor: 'var(--border)', color: 'var(--destructive)' }} title="拒绝" aria-label="拒绝">
                      <X size={13} />
                    </Button>
                  )}
                  <Button onClick={() => setDeleteTarget(c)} variant="ghost" size="icon-sm"
                    className="rounded-md"
                    style={{ color: 'var(--destructive)' }} title="删除" aria-label="删除">
                    <Trash2 size={13} />
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {total > 20 && (
        <div className="flex items-center justify-between pt-2">
          <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
            第 {page} 页 / 共 {Math.ceil(total / 20)} 页
          </span>
          <div className="flex gap-1">
            <Button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1} variant="secondary" size="xs"
              className="px-2 py-1 text-xs rounded disabled:opacity-30"
              style={{ backgroundColor: 'var(--secondary)', color: 'var(--secondary-foreground)' }}>
              上一页
            </Button>
            <Button onClick={() => setPage(p => p + 1)} disabled={page >= Math.ceil(total / 20)} variant="secondary" size="xs"
              className="px-2 py-1 text-xs rounded disabled:opacity-30"
              style={{ backgroundColor: 'var(--secondary)', color: 'var(--secondary-foreground)' }}>
              下一页
            </Button>
          </div>
        </div>
      )}

      <SimpleDeleteDialog
        isOpen={!!deleteTarget}
        title="删除评论"
        message={deleteTarget ? `确定要删除 ${deleteTarget.author || '此用户'} 的评论吗？` : ''}
        onConfirm={deleteComment}
        onCancel={() => setDeleteTarget(null)}
        t={(key) => t(key, language)}
      />
    </div>
  )
}

function CommentsConfigTab({ config, updateConfig }: {
  config: Record<string, string>
  updateConfig: (key: string, value: string) => void
}) {
  const provider = config.comment_provider || 'local'

  return (
    <div className="space-y-4">
      <Section title="评论配置">
        <Field label="评论审核">
          <label className="flex items-center gap-2 cursor-pointer">
            <Checkbox
              checked={config.comment_moderation === 'manual'}
              onCheckedChange={value => updateConfig('comment_moderation', value === true ? 'manual' : 'auto')}
              className="rounded" />
            <span className="text-xs">新评论需要人工审核</span>
          </label>
        </Field>

        <Field label="评论提供者">
          <SelectDropdown
            value={provider}
            options={[
              { value: 'local', label: '本地' },
              { value: 'openai', label: 'OpenAI' },
              { value: 'gemini', label: 'Gemini' },
              { value: 'anthropic', label: 'Anthropic' },
            ]}
            onChange={value => updateConfig('comment_provider', String(value))}
            placeholder="请选择评论提供者"
            ariaLabel="评论提供者"
          />
        </Field>

        {provider !== 'local' && (
          <>
            <Field label="API Key">
              <Input type="password" value={config.comment_api_key || ''}
                onChange={e => updateConfig('comment_api_key', e.target.value)}
                className={inputClass} style={inputStyle} />
            </Field>
            <Field label="API Endpoint">
              <Input type="text" value={config.comment_api_endpoint || ''}
                onChange={e => updateConfig('comment_api_endpoint', e.target.value)}
                className={inputClass} style={inputStyle} />
            </Field>
            <Field label="模型">
              <Input type="text" value={config.comment_model || ''}
                onChange={e => updateConfig('comment_model', e.target.value)}
                className={inputClass} style={inputStyle} />
            </Field>
          </>
        )}

        <Field label="屏蔽关键词" description="逗号分隔">
          <Textarea value={config.blocked_keywords || ''}
            onChange={e => updateConfig('blocked_keywords', e.target.value)}
            rows={3}
            className={textareaClass} style={inputStyle} />
        </Field>
      </Section>
    </div>
  )
}
