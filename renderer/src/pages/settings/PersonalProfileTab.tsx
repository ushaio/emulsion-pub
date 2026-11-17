/**
 * 设置 · 个人画像。
 *
 * 两条维护路径刻意做成对等的：
 *  - **手动维护**：五个短字段 + 一段自述，适合一开始就清楚自己写什么的人；
 *  - **从文章叙事生成**：读文章工作区的标题/标签/摘要 + 少量正文，交给本机模型归纳。
 *
 * 生成结果**只填进表单，不自动保存**：模型会编，用户得先看一眼再决定。这也是
 * 为什么生成失败时不产出半成品（见 lib/profile/generate.ts）。
 *
 * 数据存本地 editor-ai.db（单行表）：画像是「喂给模型的长期人设」，与站点会话无关，
 * MO云 模式下也要能改。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Fingerprint, Loader2, Save, Sparkles, Wand2 } from 'lucide-react'

import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Spinner } from '@/components/ui/spinner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { PersonalProfileDTO, PersonalProfileInput } from '@/types/service-models'
import {
  generateProfileFromArticles,
  PROFILE_ARTICLE_LIMIT,
  PROFILE_BODY_ARTICLE_COUNT,
  type GenerateProfileOptions,
  type GeneratedProfile,
} from '@/lib/profile/generate'
import { desktopProfileStore, type PersonalProfileStore } from '@/lib/profile/profile-store'

import {
  Field,
  Section,
  btnOutline,
  btnPrimary,
  getErrorMessage,
  inputClass,
  inputStyle,
  textareaClass,
} from './shared'

interface ProfileForm {
  displayName: string
  headline: string
  audience: string
  topicsText: string
  tone: string
  bio: string
}

const EMPTY_FORM: ProfileForm = {
  displayName: '',
  headline: '',
  audience: '',
  topicsText: '',
  tone: '',
  bio: '',
}

function formFromProfile(profile: PersonalProfileDTO): ProfileForm {
  return {
    displayName: profile.displayName ?? '',
    headline: profile.headline ?? '',
    audience: profile.audience ?? '',
    topicsText: (profile.topics ?? []).join('，'),
    tone: profile.tone ?? '',
    bio: profile.bio ?? '',
  }
}

/** 主题输入允许中英文逗号、顿号与空白作分隔，去重后最多 12 个（与 Go 侧一致）。 */
function parseTopics(value: string): string[] {
  const seen = new Set<string>()
  const topics: string[] = []
  for (const raw of value.split(/[,，、\s]+/)) {
    const text = raw.trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    topics.push(text)
    if (topics.length >= 12) break
  }
  return topics
}

function formatTime(value: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString()
}

function sourceMetaOf(profile: PersonalProfileDTO | null) {
  const raw = (profile?.sourceMeta ?? {}) as Record<string, unknown>
  return {
    articleCount: typeof raw.articleCount === 'number' ? raw.articleCount : 0,
    titles: Array.isArray(raw.titles)
      ? raw.titles.filter((item): item is string => typeof item === 'string')
      : [],
    model: typeof raw.model === 'string' ? raw.model : '',
  }
}

interface PersonalProfileTabProps {
  /** 默认走本地 editor-ai.db；离线预览会传内存实现。 */
  store?: PersonalProfileStore
  /** 默认调本机模型；离线预览会传一次假的归纳结果。 */
  generate?: (options?: GenerateProfileOptions) => Promise<GeneratedProfile>
}

export function PersonalProfileTab({
  store = desktopProfileStore,
  generate = generateProfileFromArticles,
}: PersonalProfileTabProps = {}) {
  const [profile, setProfile] = useState<PersonalProfileDTO | null>(null)
  const [form, setForm] = useState<ProfileForm>(EMPTY_FORM)
  const [baseline, setBaseline] = useState<ProfileForm>(EMPTY_FORM)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [genStep, setGenStep] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  // 本次生成的时间与依据：保存时才写进库；没保存就离开不影响旧画像。
  const [pendingGeneratedAt, setPendingGeneratedAt] = useState('')
  const [pendingMeta, setPendingMeta] = useState<Record<string, unknown> | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const data = await store.get()
      const next = formFromProfile(data)
      setProfile(data)
      setForm(next)
      setBaseline(next)
      setPendingGeneratedAt('')
      setPendingMeta(null)
    } catch (error) {
      toast.error(getErrorMessage(error) || '读取个人画像失败')
    } finally {
      setLoading(false)
    }
  }, [store])

  useEffect(() => {
    void load()
  }, [load])

  const dirty = useMemo(
    () => JSON.stringify(form) !== JSON.stringify(baseline),
    [baseline, form],
  )
  const meta = useMemo(() => sourceMetaOf(profile), [profile])
  const lastGeneratedAt = pendingGeneratedAt || profile?.generatedAt || ''
  const isEmpty = !form.displayName.trim() && !form.headline.trim() && !form.bio.trim()

  const update = (patch: Partial<ProfileForm>) => setForm((current) => ({ ...current, ...patch }))

  const save = async () => {
    setSaving(true)
    try {
      const input: PersonalProfileInput = {
        displayName: form.displayName,
        headline: form.headline,
        audience: form.audience,
        topics: parseTopics(form.topicsText),
        tone: form.tone,
        bio: form.bio,
        // 这次是「生成后直接保存」就记 articles；否则记 manual。空 GeneratedAt 会让
        // Go 侧沿用上一次的生成时间，所以手工改字不会抹掉「上次生成于…」。
        source: pendingGeneratedAt ? 'articles' : 'manual',
        sourceMeta: pendingGeneratedAt ? pendingMeta ?? undefined : undefined,
        generatedAt: pendingGeneratedAt || undefined,
      }
      const saved = await store.save(input)
      const next = formFromProfile(saved)
      setProfile(saved)
      setForm(next)
      setBaseline(next)
      setPendingGeneratedAt('')
      setPendingMeta(null)
      toast.success(isEmpty ? '画像已清空' : '个人画像已保存到本机')
    } catch (error) {
      toast.error(`保存失败：${getErrorMessage(error)}`)
    } finally {
      setSaving(false)
    }
  }

  const runGenerate = async () => {
    setConfirmOpen(false)
    setGenerating(true)
    setGenStep('准备读取文章…')
    try {
      const result = await generate({
        onProgress: (step) => setGenStep(step),
      })
      update({
        displayName: result.displayName,
        headline: result.headline,
        audience: result.audience,
        topicsText: result.topics.join('，'),
        tone: result.tone,
        bio: result.bio,
      })
      setPendingGeneratedAt(result.meta.generatedAt)
      setPendingMeta({
        articleCount: result.meta.articleCount,
        titles: result.meta.titles,
        model: result.meta.model,
      })
      toast.success(`已根据 ${result.meta.articleCount} 篇文章填入表单，核对后点「保存」`)
    } catch (error) {
      toast.error(`生成失败：${getErrorMessage(error)}`)
    } finally {
      setGenerating(false)
      setGenStep('')
    }
  }

  return (
    <div className="w-full max-w-5xl space-y-6">
      <Section
        title="个人画像"
        description="这份资料会当作写作与选题的背景设定：写正文时是「我是谁」，分析选题时是判定标准。只存在这台电脑上，不上传云端。"
        action={
          <div className="flex items-center gap-2">
            {dirty ? (
              <span className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                未保存
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || loading || !dirty}
              className={btnPrimary}
              style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}
            >
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              保存
            </button>
          </div>
        }
      >
        {loading ? (
          <div className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              {[0, 1, 2, 3].map((index) => (
                <div key={index} className="space-y-2">
                  <div className="h-3 w-16 rounded bg-muted" />
                  <div className="h-8.5 w-full rounded-md bg-muted" />
                </div>
              ))}
            </div>
            <div className="h-40 w-full rounded-md bg-muted" />
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="显示名" description="署名或笔名，没有就空着。">
                <Input
                  value={form.displayName}
                  maxLength={80}
                  onChange={(event) => update({ displayName: event.target.value })}
                  className={inputClass}
                  style={inputStyle}
                  placeholder="例如：林一"
                />
              </Field>
              <Field label="一句话定位" description="写什么、对谁、凭什么（不超过 40 字最好）。">
                <Input
                  value={form.headline}
                  maxLength={200}
                  onChange={(event) => update({ headline: event.target.value })}
                  className={inputClass}
                  style={inputStyle}
                  placeholder="例如：用数据讲城市商业的独立作者"
                />
              </Field>
              <Field label="写给谁看" description="读者是谁、他们已经知道什么、还缺什么。">
                <Textarea
                  value={form.audience}
                  maxLength={400}
                  onChange={(event) => update({ audience: event.target.value })}
                  className={`${textareaClass} min-h-16`}
                  style={inputStyle}
                  placeholder="例如：关注街区与小店经营的 25–40 岁读者"
                />
              </Field>
              <Field label="语气与风格" description="要具体到能照做，例如「先给结论、少形容词」。">
                <Input
                  value={form.tone}
                  maxLength={200}
                  onChange={(event) => update({ tone: event.target.value })}
                  className={inputClass}
                  style={inputStyle}
                  placeholder="例如：克制、具体、多用短句与数字"
                />
              </Field>
            </div>

            <Field label="长期主题" description="逗号分隔，最多 12 个。用来判断一条素材「是不是我的领域」。">
              <Input
                value={form.topicsText}
                onChange={(event) => update({ topicsText: event.target.value })}
                className={inputClass}
                style={inputStyle}
                placeholder="例如：城市商业，独立书店，老街区改造"
              />
            </Field>

            <Field
              label="详细自述"
              description="关注范围、常用方法与证据来源、明确不做什么。这段会被完整交给模型。"
            >
              <Textarea
                value={form.bio}
                maxLength={12000}
                onChange={(event) => update({ bio: event.target.value })}
                className={`${textareaClass} min-h-44`}
                style={inputStyle}
                placeholder="例如：写了三年老街区观察，习惯先算账再下判断；不接探店软文，不做纯情绪向内容。"
              />
            </Field>

            {isEmpty ? (
              <p className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                还没有内容。可以手动填写，也可以在下面用「从文章叙事生成」自动起草一份。
              </p>
            ) : null}
          </div>
        )}
      </Section>

      <Section
        title="从文章叙事生成"
        description={`读取文章工作区里最近 ${PROFILE_ARTICLE_LIMIT} 篇的标题、分类、标签与摘要，其中前 ${PROFILE_BODY_ARTICLE_COUNT} 篇再取一段正文判断语气；交给「模型配置」里的默认文本模型归纳。不读图片，不访问网络。`}
        action={
          <button
            type="button"
            onClick={() => setConfirmOpen(true)}
            disabled={generating || loading}
            className={btnOutline}
            style={{ borderColor: 'var(--border)' }}
          >
            {generating ? <Loader2 size={13} className="animate-spin" /> : <Wand2 size={13} />}
            {generating ? '生成中…' : '从文章生成'}
          </button>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span style={{ color: 'var(--muted-foreground)' }}>
              上次生成：
              <span style={{ color: 'var(--foreground)' }}>
                {lastGeneratedAt ? formatTime(lastGeneratedAt) : '还没有'}
              </span>
            </span>
            {meta.articleCount > 0 ? (
              <span style={{ color: 'var(--muted-foreground)' }}>
                依据 <span style={{ color: 'var(--foreground)' }}>{meta.articleCount}</span> 篇
              </span>
            ) : null}
            {meta.model ? (
              <span className="font-mono text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                {meta.model}
              </span>
            ) : null}
            {pendingGeneratedAt ? (
              <span className="rounded-sm border px-1.5 py-0.5 text-[10px]" style={{ borderColor: 'var(--border)' }}>
                刚生成，未保存
              </span>
            ) : null}
          </div>

          {meta.titles.length > 0 ? (
            <div>
              <div className="mb-1 text-[10px] uppercase tracking-[0.15em]" style={{ color: 'var(--muted-foreground)' }}>
                依据文章
              </div>
              <ul className="space-y-0.5">
                {meta.titles.slice(0, 6).map((title) => (
                  <li key={title} className="truncate text-[11px]" style={{ color: 'var(--foreground)' }}>
                    · {title}
                  </li>
                ))}
                {meta.titles.length > 6 ? (
                  <li className="text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                    等 {meta.titles.length} 篇
                  </li>
                ) : null}
              </ul>
            </div>
          ) : (
            <p className="leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
              还没有生成记录。点右上「从文章生成」会先读出文章清单给你确认，再开始归纳；
              结果只填进上面的表单，点「保存」才落盘。
            </p>
          )}

          {generating ? (
            <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
              <Spinner className="size-3.5" />
              {genStep || '处理中…'}
            </div>
          ) : null}

          <div className="flex items-start gap-1.5 border-t pt-3 text-[10.5px] leading-relaxed" style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>
            <Fingerprint size={12} className="mt-0.5 shrink-0" />
            生成会覆盖表单里当前未保存的内容；如果手上有刚写的草稿，先保存再生成。
            模型可能编造经历，保存前请核对——这份画像之后会被当作事实使用。
          </div>
        </div>
      </Section>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>从文章叙事生成画像？</DialogTitle>
            <DialogDescription>
              会读取最近 {PROFILE_ARTICLE_LIMIT} 篇文章的标题与摘要，其中 {PROFILE_BODY_ARTICLE_COUNT} 篇取正文片段，
              交给本机默认文本模型归纳。当前表单里未保存的内容会被结果覆盖。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <button
              type="button"
              className={btnOutline}
              style={{ borderColor: 'var(--border)' }}
              onClick={() => setConfirmOpen(false)}
            >
              取消
            </button>
            <button
              type="button"
              className={btnPrimary}
              style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}
              onClick={() => void runGenerate()}
            >
              <Sparkles size={13} />
              开始生成
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
