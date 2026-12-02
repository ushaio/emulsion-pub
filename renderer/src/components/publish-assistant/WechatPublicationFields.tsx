import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { WeChatCoverPicker } from './WeChatCoverPicker'
import type { DraftImageRef } from '@/lib/article-sync/publish-draft'
import { FilePenLine } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { PlatformMount } from '@/lib/article-sync/platform-mounts'
import { imageReplacement, prepareWechatPublication, type WechatAction, type WechatFields, type WechatFieldErrors } from '@/lib/article-sync/wechat-publication'

type Props = {
  record: Record<string, unknown>
  mount: PlatformMount
  coverCandidates: DraftImageRef[]
  accountName: string
  action: WechatAction
  onClose: () => void
  onSave: (patch: Pick<PlatformMount, 'coverUrl' | 'wechatFields'>) => Promise<void>
}

function Field({ label, hint, id, error, children }: { label: string; hint?: string; id: string; error?: string; children: ReactNode }) {
  return <div className="grid min-w-0 gap-1.5">
    <div className="flex items-baseline justify-between gap-2">
      <Label htmlFor={id}>{label}</Label>
      {hint && <span className="text-label-sm text-muted-foreground">{hint}</span>}
    </div>
    {children}
    {error && <p id={id + '-error'} className="text-label text-destructive" role="alert">{error}</p>}
  </div>
}

export function WechatPublicationFields({ record, mount, coverCandidates, accountName, action, onClose, onSave }: Props) {
  const formId = useId()
  const [initial] = useState(() => prepareWechatPublication(record, mount, action))
  const originalTitle = String(record.title ?? '').trim()
  const [title, setTitle] = useState(initial.input.title)
  const [author, setAuthor] = useState(initial.input.author)
  const [digest, setDigest] = useState(initial.input.digest)
  const [cover, setCover] = useState(mount.coverUrl ?? '')
  const [bodyText, setBodyText] = useState(mount.wechatFields?.bodyText ?? '')
  const [urls, setUrls] = useState(mount.wechatFields?.imageUrls ?? {})
  const [groupSend, setGroupSend] = useState(mount.wechatFields?.groupSend === true)
  const [errors, setErrors] = useState<WechatFieldErrors>(action === 'edit' ? {} : initial.errors)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const formRef = useRef<HTMLFormElement>(null)
  const invalidField = useRef('')
  useLayoutEffect(() => {
    if (!invalidField.current) return
    const field = formRef.current?.elements.namedItem(invalidField.current)
    if (field instanceof HTMLElement) field.focus()
    invalidField.current = ''
  }, [errors])
  const [imagesOpen, setImagesOpen] = useState(Boolean(mount.status === 'failed' || Object.keys(initial.errors).some(k => k.startsWith('image-'))))
  const effectiveCover = cover ? imageReplacement(urls, cover) : ''
  const candidates = [...new Set([
    ...initial.images.map(image => image.src),
    ...coverCandidates.flatMap(image => image.remoteUrl ? [image.remoteUrl] : []),
  ])].filter(src => /^https?:\/\//i.test(imageReplacement(urls, src)))
  const showBody = Boolean(initial.errors.bodyText || mount.wechatFields?.bodyText || errors.bodyText || bodyText)
  function control(name: string) {
    return { id: formId + name, name, 'aria-invalid': Boolean(errors[name]), 'aria-describedby': errors[name] ? formId + name + '-error' : undefined }
  }
  function clear(name: string) {
    setErrors(previous => { const next = { ...previous }; delete next[name]; return next })
  }
  function replaceImage(src: string, value: string, position: number) {
    const next = { ...urls, [src]: value }
    if (value === src) delete next[src]
    setUrls(next)
    clear('image-' + position)
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (savingRef.current) return
    const fields: WechatFields = {
      title: title.trim() === originalTitle ? undefined : title.trim(),
      author: author.trim() || undefined, digest: digest.trim() || undefined, bodyText: bodyText.trim() || undefined,
      imageUrls: Object.fromEntries(Object.entries(urls).map(([src, value]) => [src, value.trim()])),
      groupSend,
    }
    const patch = { wechatFields: fields, coverUrl: cover.trim() }
    const next = prepareWechatPublication(record, patch, action).errors
    if (action !== 'edit' && Object.keys(next).length) {
      setErrors(next)
      const first = Object.keys(next)[0]
      if (first.startsWith('image-')) setImagesOpen(true)
      invalidField.current = first
      return
    }
    savingRef.current = true
    setSaving(true)
    try { await onSave(patch) }
    catch (cause) { toast.error(cause instanceof Error ? cause.message : String(cause)) }
    finally { savingRef.current = false; setSaving(false) }
  }
  const buttonLabel = { edit: '保存资料', draft: '保存到微信草稿箱', publish: '确认发布' }[action]
  return <Dialog open onOpenChange={open => { if (!open && !savingRef.current) onClose() }}>
    <DialogContent className="flex max-h-[88vh] flex-col gap-0 p-0 sm:max-w-xl">
      <DialogHeader icon={FilePenLine} className="border-b px-5 py-4">
        <DialogTitle>公众号发布资料</DialogTitle>
        <DialogDescription>{accountName} · {String(record.title || '未命名文章')}</DialogDescription>
      </DialogHeader>
      <ScrollArea className="min-h-0 flex-auto" contentClassName="p-5">
        <form ref={formRef} id={formId} noValidate onSubmit={submit} className="grid gap-4">
          {mount.status === 'failed' && mount.message && <p className="rounded-md bg-muted px-3 py-2 text-label">上次投递：{mount.message}</p>}
          <Field id={formId+'title'} label="发布标题" hint={`必填 · ${[...title].length} / 32 字`} error={errors.title}>
            <Input {...control('title')} required value={title} onChange={e => { setTitle(e.target.value); clear('title') }} />
          </Field>
          <Field id={formId+'author'} label="作者" hint="选填 · 最多 16 字" error={errors.author}>
            <Input {...control('author')} value={author} onChange={e => { setAuthor(e.target.value); clear('author') }} />
          </Field>
          <Field id={formId+'digest'} label="摘要" hint={`选填 · ${[...digest].length} / 120 字`} error={errors.digest}>
            <Textarea {...control('digest')} rows={2} value={digest} placeholder="留空由微信提取" onChange={e => { setDigest(e.target.value); clear('digest') }} />
          </Field>
          {showBody && <Field id={formId+'bodyText'} label="公众号正文" hint="纯文本，仅用于本公众号" error={errors.bodyText}>
            <Textarea {...control('bodyText')} rows={4} value={bodyText} onChange={e => { setBodyText(e.target.value); clear('bodyText') }} />
          </Field>}
          <Field id={formId+'coverUrl'} label="封面" hint={action === 'publish' ? '发布必填' : '微信草稿可留空'} error={errors.coverUrl}>
            <Input {...control('coverUrl')} required={action === 'publish'} type="url" value={effectiveCover} placeholder="https://…" onChange={e => { setCover(e.target.value); clear('coverUrl') }} />
            <WeChatCoverPicker value={effectiveCover} candidates={[...new Set(candidates.map(src => imageReplacement(urls, src)))]}
              onChange={url => { setCover(candidates.find(src => imageReplacement(urls, src) === url) ?? url); clear('coverUrl') }} />
          </Field>
          {initial.images.length > 0 && <details open={imagesOpen} onToggle={e => setImagesOpen(e.currentTarget.open)} className="rounded-md border">
            <summary className="cursor-pointer px-3 py-2 text-ui-sm font-medium">正文图片 · {initial.images.length} 个地址</summary>
            <div className="grid gap-3 border-t p-3">
              {initial.images.map(({ src, position }) => {
                const name = 'image-' + position
                const value = imageReplacement(urls, src)
                return <Field key={src} id={formId+name} label={`第 ${position} 张图`} error={errors[name]}>
                  <div className="flex items-center gap-2">
                    <Input {...control(name)} type="url" value={value} onChange={e => replaceImage(src, e.target.value, position)} />
                    <Button type="button" size="sm" variant="outline" disabled={!value} aria-pressed={Boolean(value && value === effectiveCover)} onClick={() => { setCover(src || value); clear('coverUrl') }}>{value && value === effectiveCover ? '当前封面' : '用作封面'}</Button>
                  </div>
                </Field>
              })}
            </div>
          </details>}
          {action === 'publish' && <div className="flex items-start justify-between gap-3 rounded-md border px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-ui-sm font-medium">群发通知</p>
              <p className="mt-0.5 text-label-sm text-muted-foreground">开启后推送给关注者并占用公众号群发次数；关闭只生成文章链接。</p>
            </div>
            <Switch checked={groupSend} onCheckedChange={setGroupSend} aria-label="群发通知" />
          </div>}
          {action === 'publish' && <p className="text-label text-muted-foreground">确认后将保存图文并发表。已有微信草稿会沿用原编号，需要扫码时会在这里显示确认码。</p>}
        </form>
      </ScrollArea>
      <DialogFooter className="border-t px-5 py-3">
        <Button type="button" variant="outline" disabled={saving} onClick={onClose}>取消</Button>
        <Button type="submit" form={formId} disabled={saving}>{saving ? '保存中…' : buttonLabel}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
