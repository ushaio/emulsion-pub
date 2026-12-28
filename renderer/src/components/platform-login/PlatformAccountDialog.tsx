'use client'

import { useEffect, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PlatformMark } from '@/components/ui/PlatformMark'

/**
 * 平台账号「确认 / 编辑」表单（登录成功后的确认创建，与账号清单里的编辑共用同一套字段）。
 *
 * 头像 + 昵称 + 账号 ID 是平台识别到的资料，只读展示；下面三个输入框是 Emulsion 自己的
 * 组织信息（自定义名称、分组、备注），都可选：
 *   - 自定义名称：仅在 Emulsion 内显示，留空则使用平台昵称；
 *   - 分组 / 备注：账号清单里的分类与说明。
 * 登录确认时提交给 Go 侧 ConfirmPlatformLogin 落库；编辑已有账号时由调用方保存回账号记录。
 *
 * 两处宿主：账号页 / 登录弹窗里的 `PlatformAccountDialogContent`（Radix Dialog），以及
 * AI 对话里的登录卡片（`PlatformLoginInline`）——它们共用这里的表单本体，区别只在头部怎么画。
 */

export interface PlatformAccountFormValues {
  customName: string
  group: string
  note: string
}

export interface PlatformAccountFormFieldsProps {
  /** 平台 slug，用于头像兜底图标 */
  platform: string
  /** confirm = 登录成功后的确认创建；edit = 编辑已有账号 */
  mode: 'confirm' | 'edit'
  /** 换会话 / 换账号时重置输入（会话 id / 账号 id） */
  formKey: string
  avatarUrl?: string
  /** 平台识别到的昵称 */
  name?: string
  /** 平台识别到的账号 ID */
  handle?: string
  initialValues?: Partial<PlatformAccountFormValues>
  onCancel: () => void
  onSubmit: (values: PlatformAccountFormValues) => Promise<void> | void
}

/** 只画表单本体（不含 Dialog / 卡片外壳）：给弹窗与 AI 登录卡片共用。 */
export function PlatformAccountFormFields({
  platform,
  mode,
  formKey,
  avatarUrl = '',
  name = '',
  handle = '',
  initialValues,
  onCancel,
  onSubmit,
}: PlatformAccountFormFieldsProps) {
  const [customName, setCustomName] = useState(initialValues?.customName ?? '')
  const [group, setGroup] = useState(initialValues?.group ?? '')
  const [note, setNote] = useState(initialValues?.note ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // 识别到的头像地址可能失效 / 被图床防盗链拦下，加载失败时回落到平台图标占位。
  const [avatarFailed, setAvatarFailed] = useState(false)

  useEffect(() => {
    setCustomName(initialValues?.customName ?? '')
    setGroup(initialValues?.group ?? '')
    setNote(initialValues?.note ?? '')
    setBusy(false)
    setError('')
    setAvatarFailed(false)
    // 只在换了一次会话 / 账号时重置输入，不能覆盖用户正在改的内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formKey])

  const avatar = avatarUrl.trim()
  const nameText = name.trim()
  const handleText = handle.trim()
  const confirming = mode === 'confirm'

  const handleSubmit = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await onSubmit({
        customName: customName.trim(),
        group: group.trim(),
        note: note.trim(),
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-4 px-4 py-4"
      onSubmit={(event) => {
        event.preventDefault()
        void handleSubmit()
      }}
    >
      <p className="text-caption leading-relaxed text-muted-foreground">
        {confirming
          ? '登录已完成，下面是识别到的账号。点击「确认创建」后才会创建账号。'
          : '以下是平台识别到的账号资料。自定义名称、分组与备注只在 Emulsion 内使用。'}
      </p>
      <div className="flex items-center gap-3">
        <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-muted-foreground">
          {avatar && !avatarFailed ? (
            <img
              src={avatar}
              alt=""
              referrerPolicy="no-referrer"
              className="size-full object-cover"
              onError={() => setAvatarFailed(true)}
            />
          ) : (
            <PlatformMark platform={platform} size={22} />
          )}
        </span>
        <div className="min-w-0 space-y-0.5">
          <p
            className="truncate text-ui-sm font-medium"
            style={{ color: 'var(--foreground)' }}
            title={nameText}
          >
            {nameText || '未识别到昵称'}
          </p>
          <p className="truncate text-caption text-muted-foreground" title={handleText}>
            {handleText || '未识别到账号 ID'}
          </p>
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="platform-account-custom-name">自定义名称（可选）</Label>
        <Input
          id="platform-account-custom-name"
          value={customName}
          onChange={(event) => {
            setCustomName(event.target.value)
            if (error) setError('')
          }}
          disabled={busy}
          autoFocus
          placeholder={nameText || '使用社媒账号名称'}
        />
        <p className="text-label-sm leading-relaxed text-muted-foreground">
          仅在 Emulsion 中显示，留空则使用社媒账号名称。
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="platform-account-group">分组（可选）</Label>
        <Input
          id="platform-account-group"
          value={group}
          onChange={(event) => {
            setGroup(event.target.value)
            if (error) setError('')
          }}
          disabled={busy}
          placeholder="如：品牌号 / 矩阵号"
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="platform-account-note">备注（可选）</Label>
        <Input
          id="platform-account-note"
          value={note}
          onChange={(event) => {
            setNote(event.target.value)
            if (error) setError('')
          }}
          disabled={busy}
          placeholder="定位、内容方向、负责人"
        />
      </div>
      {error ? (
        <p role="alert" className="text-caption text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2 pt-1">
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={busy}>
          取消
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
          {confirming ? '确认创建' : '保存'}
        </Button>
      </div>
    </form>
  )
}

export interface PlatformAccountDialogContentProps {
  /** 平台 slug，用于标题图标 */
  platform: string
  /** 平台中文名（标题前缀，如「抖音」）；为空时用通用标题 */
  platformName: string
  /** confirm = 登录成功后的确认创建；edit = 编辑已有账号 */
  mode: 'confirm' | 'edit'
  /** 换会话 / 换账号时重置输入（会话 id / 账号 id） */
  formKey: string
  avatarUrl?: string
  /** 平台识别到的昵称 */
  name?: string
  /** 平台识别到的账号 ID */
  handle?: string
  initialValues?: Partial<PlatformAccountFormValues>
  /** 标题右侧的状态说明（登录确认时用会话 message） */
  statusText?: string
  onCancel: () => void
  onSubmit: (values: PlatformAccountFormValues) => Promise<void> | void
}

/** 账号页 / 登录弹窗里的弹窗壳：Radix DialogContent + 头部，表单本体复用 PlatformAccountFormFields。 */
export function PlatformAccountDialogContent({
  platform,
  platformName,
  mode,
  formKey,
  avatarUrl = '',
  name = '',
  handle = '',
  initialValues,
  statusText,
  onCancel,
  onSubmit,
}: PlatformAccountDialogContentProps) {
  const confirming = mode === 'confirm'
  const title = confirming
    ? platformName
      ? `${platformName} · 确认账号`
      : '确认创建账号'
    : platformName
      ? `${platformName} · 编辑账号`
      : '编辑账号'

  return (
    <DialogContent showCloseButton={false} className="flex w-[min(520px,92vw)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <PlatformMark platform={platform} size={16} className="shrink-0 text-muted-foreground" />
        <DialogTitle>{title}</DialogTitle>
        {statusText ? (
          <span className="ml-1 flex items-center gap-1.5 text-label-sm text-muted-foreground">
            {statusText}
          </span>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="ml-auto text-muted-foreground"
          onClick={onCancel}
          aria-label={confirming ? '关闭登录弹窗' : '关闭编辑弹窗'}
        >
          <X />
        </Button>
      </header>
      <PlatformAccountFormFields
        platform={platform}
        mode={mode}
        formKey={formKey}
        avatarUrl={avatarUrl}
        name={name}
        handle={handle}
        initialValues={initialValues}
        onCancel={onCancel}
        onSubmit={onSubmit}
      />
    </DialogContent>
  )
}