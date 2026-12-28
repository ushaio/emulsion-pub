// 系统设置 · 站点

import { useEffect, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { Browser } from '@wailsio/runtime'
import { ExternalLink, Globe, Lock, Loader2, Plus, Save, X } from 'lucide-react'
import { inputClass, inputStyle, Section, Field, SettingRow, btnOutline } from './shared'
import { useCloudService } from '@/store/cloud-service'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { getOfficialSiteSettings, updateOfficialSiteSettings, OfficialCloudError, type OfficialSiteSettings } from '@/lib/official/cloud'
// ─── Tab 1: 站点 ──

const PUBLISHED_KEY_PREFIX = 'mo-gallery-personal-site-published:'

/**
 * 「允许发布站点」的权威数据在官网（UserSiteSetting 表，本人 owner 接口
 * /api/site/settings）。官网尚未部署该接口（旧版本）时回退到本地保存
 * （按官方账号隔离的 localStorage），与配额接口缺失时的降级策略一致。
 */
function personalSitePublishedKey(username: string) {
  return `${PUBLISHED_KEY_PREFIX}${username}`
}

function readPersonalSitePublished(username: string): boolean {
  try {
    const raw = localStorage.getItem(personalSitePublishedKey(username))
    return raw === null ? true : raw === 'true'
  } catch {
    return true
  }
}

function isSiteEndpointMissing(error: unknown): boolean {
  return error instanceof OfficialCloudError && error.status === 404
}

/** null 表示正在加载官网设置。 */
function MoSiteSection({ username, baseUrl }: {
  username?: string
  baseUrl?: string
}) {
  const [settings, setSettings] = useState<OfficialSiteSettings | null>(null)
  /** true = 官网接口可用（权威）；false = 官网不支持，回退本地保存。 */
  const [serverBacked, setServerBacked] = useState(true)
  const [saving, setSaving] = useState(false)
  const siteUrl = username && baseUrl ? `${baseUrl.replace(/\/+$/, '')}/user/${username}` : ''

  // 官方账号变化（登录/切号）时重新拉取站点设置。
  useEffect(() => {
    let cancelled = false
    setServerBacked(true)
    getOfficialSiteSettings()
      .then((value) => {
        if (cancelled) return
        setSettings(value)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        if (isSiteEndpointMissing(error)) {
          // 旧版官网没有 /api/site：回退本地保存，界面保持可用。
          setServerBacked(false)
          setSettings({ published: username ? readPersonalSitePublished(username) : true, siteTitle: null })
          return
        }
        setSettings({ published: true, siteTitle: null })
        toast.error(error instanceof Error ? error.message : '站点设置加载失败')
      })
    return () => { cancelled = true }
  }, [username])

  const togglePublished = () => {
    const current = settings
    if (!current || saving) return
    const next = { ...current, published: !current.published }
    setSettings(next)
    if (serverBacked) {
      setSaving(true)
      updateOfficialSiteSettings({ published: next.published })
        .then((value) => setSettings(value))
        .catch((error: unknown) => {
          setSettings(current)
          toast.error(error instanceof Error ? error.message : '站点设置保存失败')
        })
        .finally(() => setSaving(false))
      return
    }
    try {
      if (username) localStorage.setItem(personalSitePublishedKey(username), String(next.published))
    } catch {
      // localStorage 不可用（如隐私模式）时仅保留会话内状态。
    }
    toast.success(next.published ? '个人站点已允许发布（本地）' : '个人站点已停止发布（本地）')
  }

  return (
    <div className="space-y-6">
      <Section title="个人站点（MO云）" description="管理 MO云个人摄影主页与公开状态。">
        <div className="divide-y divide-border/40">
          <SettingRow
            title="公开主页"
            description="允许访客通过链接浏览您的公开个人画廊"
            action={
              <Button variant="outline" size="sm"
                type="button"
                role="switch"
                aria-checked={settings?.published === true}
                aria-busy={settings === null || saving}
                disabled={!username || settings === null || saving}
                onClick={togglePublished}
                className="flex items-center gap-2 text-xs disabled:opacity-50"
              >
                <span
                  className="relative inline-flex h-5 w-9 items-center rounded-full border transition-colors"
                  style={{
                    backgroundColor: settings?.published ? 'var(--primary)' : 'var(--secondary)',
                    borderColor: 'var(--border)',
                  }}
                >
                  <span
                    className="absolute size-3.5 rounded-full transition-all"
                    style={{ left: settings?.published ? '18px' : '2px', backgroundColor: settings?.published ? 'var(--primary-foreground)' : 'var(--muted-foreground)' }}
                  />
                </span>
                <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                  {(settings === null || saving) && <Loader2 size={12} className="animate-spin" />}
                  {settings === null ? '加载中' : saving ? '保存中' : settings.published ? '已公开' : '未公开'}
                </span>
              </Button>
            }
          />

          <SettingRow
            title="主页地址"
            description={
              siteUrl ? (
                <span className="font-mono text-[11px] text-muted-foreground">{siteUrl}</span>
              ) : (
                '登录 MO 账号后生成专属网址'
              )
            }
            action={
              siteUrl ? (
                <Button variant="outline" size="sm" type="button" className={btnOutline} onClick={() => void Browser.OpenURL(siteUrl)}>
                  <ExternalLink size={13} />
                  访问
                </Button>
              ) : (
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Lock size={12} /> 未登录
                </span>
              )
            }
          />

          <SettingRow
            title="关联账号"
            description={username ? `@${username}` : '未登录 MO 账号'}
            action={
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Globe size={13} />
                {username ? '已连接' : '未连接'}
              </span>
            }
          />
        </div>
      </Section>
      {serverBacked && (
        <MoSiteIdentitySection
          settings={settings}
          saving={saving}
          setSaving={setSaving}
          onSaved={(value) => setSettings(value)}
        />
      )}
      {serverBacked && (
        <MoAboutSection
          settings={settings}
          saving={saving}
          setSaving={setSaving}
          onSaved={(value) => setSettings(value)}
        />
      )}
    </div>
  )
}

/** 扩展字段的本地编辑态；官网未返回的字段（旧版本）按空处理。 */
interface SiteIdentityForm {
  siteTitle: string
  footerText: string
  socialLinks: Array<{ title: string; url: string }>
}

function valueToForm(value: OfficialSiteSettings): SiteIdentityForm {
  return {
    siteTitle: value.siteTitle ?? '',
    footerText: value.footerText ?? '',
    socialLinks: (value.socialLinks ?? []).map(link => ({ title: link.title ?? '', url: link.url ?? '' })),
  }
}

const SOCIAL_LINK_MAX = 10

/**
 * 站点展示信息编辑（M3 扩展字段：siteTitle / footerText / socialLinks），
 * 对应官网 UserSiteSetting 扩列；访客站 layout 透出这些字段（计划 §2.1 O7）。
 * 与「允许发布站点」的即时保存不同，文本字段统一走「保存」按钮一次提交。
 */
function MoSiteIdentitySection({ settings, saving, setSaving, onSaved }: {
  settings: OfficialSiteSettings | null
  saving: boolean
  setSaving: (value: boolean) => void
  onSaved: (value: OfficialSiteSettings) => void
}) {
  const [form, setForm] = useState<SiteIdentityForm | null>(null)

  // 仅随 settings 变化重建表单（初始加载/账号切换/保存成功回写）；
  // 不依赖 saving——保存失败时 settings 未变，编辑中的草稿得以保留。
  useEffect(() => {
    if (settings) setForm(valueToForm(settings))
  }, [settings])

  const dirty = form !== null && settings !== null && (
    form.siteTitle !== (settings.siteTitle ?? '') ||
    form.footerText !== (settings.footerText ?? '') ||
    JSON.stringify(form.socialLinks) !== JSON.stringify((settings.socialLinks ?? []).map(link => ({ title: link.title ?? '', url: link.url ?? '' })))
  )

  const save = async () => {
    if (!form || saving) return
    const title = form.siteTitle.trim()
    const footer = form.footerText.trim()
    const links = form.socialLinks
      .map(link => ({ title: link.title.trim(), url: link.url.trim() }))
      .filter(link => link.title || link.url)
    const invalid = links.find(link => !link.title || !link.url)
    if (invalid) {
      toast.error('社交链接的名称与地址都需要填写')
      return
    }
    setSaving(true)
    try {
      const saved = await updateOfficialSiteSettings({
        siteTitle: title || null,
        footerText: footer || null,
        socialLinks: links.length ? links : null,
      })
      onSaved(saved)
      setForm(valueToForm(saved))
      toast.success('站点展示信息已保存')
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : '站点展示信息保存失败')
    } finally {
      setSaving(false)
    }
  }

  if (!form) return null

  const setLink = (index: number, patch: Partial<{ title: string; url: string }>) => {
    setForm(current => {
      if (!current) return current
      const socialLinks = current.socialLinks.map((link, i) => (i === index ? { ...link, ...patch } : link))
      return { ...current, socialLinks }
    })
  }

  return (
    <Section title="站点展示信息" description="展示在访客端页头与页脚的基本信息。">
      <Field label="站点标题" description="留空时展示为 @用户名">
        <Input type="text" value={form.siteTitle} maxLength={100}
          onChange={event => setForm({ ...form, siteTitle: event.target.value })}
          className={inputClass} style={inputStyle} placeholder="我的影像站" />
      </Field>
      <Field label="页脚文字" description="展示在访客端页脚的版权或简述">
        <Input type="text" value={form.footerText} maxLength={200}
          onChange={event => setForm({ ...form, footerText: event.target.value })}
          className={inputClass} style={inputStyle} placeholder="© 2026 · 用照片记录生活" />
      </Field>
      <Field label="社交链接" description={`展示在个人主页页头（最多 ${SOCIAL_LINK_MAX} 条）`}>
        <div className="space-y-2">
          {form.socialLinks.map((link, index) => (
            <div key={index} className="flex items-center gap-2">
              <Input type="text" value={link.title} maxLength={50}
                onChange={event => setLink(index, { title: event.target.value })}
                className={inputClass} style={inputStyle} placeholder="平台名称" />
              <Input type="url" value={link.url}
                onChange={event => setLink(index, { url: event.target.value })}
                className={`${inputClass} min-w-0 flex-1`} style={inputStyle} placeholder="https://…" />
              <Button variant="ghost" size="icon-sm"
                type="button"
                onClick={() => setForm({ ...form, socialLinks: form.socialLinks.filter((_, i) => i !== index) })}
                className="shrink-0 rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-secondary text-destructive"
                aria-label="删除社交链接"
              >
                <X size={13} />
              </Button>
            </div>
          ))}
          {form.socialLinks.length < SOCIAL_LINK_MAX && (
            <Button variant="outline" size="sm"
              type="button"
              onClick={() => setForm({ ...form, socialLinks: [...form.socialLinks, { title: '', url: '' }] })}
              className={btnOutline}
            >
              <Plus size={13} />添加社交链接
            </Button>
          )}
        </div>
      </Field>
      <div className="flex items-center gap-2 pt-2">
        <Button variant="outline" size="sm"
          type="button"
          onClick={() => void save()}
          disabled={saving || !dirty}
          className={btnOutline}
          style={!dirty ? { opacity: 0.5 } : undefined}
        >
          {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
          保存展示信息
        </Button>
        {dirty && <span className="text-[11px] text-muted-foreground">有未保存的修改</span>}
      </div>
    </Section>
  )
}

/** 关于页字段的本地编辑态；官网未返回的字段（旧版本）按空处理。 */
interface SiteAboutForm {
  aboutImage: string
  aboutTitle: string
  aboutSubtitle: string
  aboutQuote: string
  aboutBio: string
  contactEmail: string
}

function valueToAboutForm(value: OfficialSiteSettings): SiteAboutForm {
  return {
    aboutImage: value.aboutImage ?? '',
    aboutTitle: value.aboutTitle ?? '',
    aboutSubtitle: value.aboutSubtitle ?? '',
    aboutQuote: value.aboutQuote ?? '',
    aboutBio: value.aboutBio ?? '',
    contactEmail: value.contactEmail ?? '',
  }
}

/**
 * 关于页编辑（/user/<username>/about 的内容来源，官网 UserSiteSetting
 * about* 扩列）。与「站点展示信息」同一保存模式：文本字段统一走「保存」
 * 按钮一次提交；字段留空时访客关于页对应区块回落默认文案。
 */
function MoAboutSection({ settings, saving, setSaving, onSaved }: {
  settings: OfficialSiteSettings | null
  saving: boolean
  setSaving: (value: boolean) => void
  onSaved: (value: OfficialSiteSettings) => void
}) {
  const [form, setForm] = useState<SiteAboutForm | null>(null)

  // 仅随 settings 变化重建表单（初始加载/账号切换/保存成功回写）；
  // 不依赖 saving——保存失败时 settings 未变，编辑中的草稿得以保留。
  useEffect(() => {
    if (settings) setForm(valueToAboutForm(settings))
  }, [settings])

  const dirty = form !== null && settings !== null && (
    form.aboutImage !== (settings.aboutImage ?? '') ||
    form.aboutTitle !== (settings.aboutTitle ?? '') ||
    form.aboutSubtitle !== (settings.aboutSubtitle ?? '') ||
    form.aboutQuote !== (settings.aboutQuote ?? '') ||
    form.aboutBio !== (settings.aboutBio ?? '') ||
    form.contactEmail !== (settings.contactEmail ?? '')
  )

  const save = async () => {
    if (!form || saving) return
    const email = form.contactEmail.trim()
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      toast.error('联系邮箱格式不正确')
      return
    }
    setSaving(true)
    try {
      const saved = await updateOfficialSiteSettings({
        aboutImage: form.aboutImage.trim() || null,
        aboutTitle: form.aboutTitle.trim() || null,
        aboutSubtitle: form.aboutSubtitle.trim() || null,
        aboutQuote: form.aboutQuote.trim() || null,
        aboutBio: form.aboutBio.trim() || null,
        contactEmail: email || null,
      })
      onSaved(saved)
      setForm(valueToAboutForm(saved))
      toast.success('关于页内容已保存')
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : '关于页内容保存失败')
    } finally {
      setSaving(false)
    }
  }

  if (!form) return null

  return (
    <Section title="关于页" description="访客端「关于」页面内容。留空时使用默认预设。">
      <div className="space-y-4">
        <Field label="展示图地址" description="支持 http(s) 网络图片或以 / 开头的路径">
          <Input type="text" value={form.aboutImage} maxLength={500}
            onChange={event => setForm({ ...form, aboutImage: event.target.value })}
            className={inputClass} style={inputStyle} placeholder="https://…" />
        </Field>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="标题" description="留空时展示站点标题">
            <Input type="text" value={form.aboutTitle} maxLength={100}
              onChange={event => setForm({ ...form, aboutTitle: event.target.value })}
              className={inputClass} style={inputStyle} placeholder="MO" />
          </Field>
          <Field label="副标题" description="标题下方小字">
            <Input type="text" value={form.aboutSubtitle} maxLength={100}
              onChange={event => setForm({ ...form, aboutSubtitle: event.target.value })}
              className={inputClass} style={inputStyle} placeholder="画廊" />
          </Field>
        </div>
        <Field label="引言金句" description="展示图上的视觉浮层文案">
          <Input type="text" value={form.aboutQuote} maxLength={200}
            onChange={event => setForm({ ...form, aboutQuote: event.target.value })}
            className={inputClass} style={inputStyle} placeholder="&quot;光是唯一的真实。&quot;" />
        </Field>
        <Field label="个人简介" description="关于页正文（空行自动分段）">
          <Textarea value={form.aboutBio} maxLength={2000} rows={5}
            onChange={event => setForm({ ...form, aboutBio: event.target.value })}
            className={`${inputClass} min-h-[120px] resize-y py-2`}
            style={inputStyle}
            placeholder={'第一段简介…\n\n第二段简介…'} />
        </Field>
        <Field label="联系邮箱" description="留空时使用 MO 账号邮箱">
          <Input type="email" value={form.contactEmail} maxLength={200}
            onChange={event => setForm({ ...form, contactEmail: event.target.value })}
            className={inputClass} style={inputStyle} placeholder="hi@example.com" />
        </Field>
        <div className="flex items-center gap-2 pt-2">
          <Button variant="outline" size="sm"
            type="button"
            onClick={() => void save()}
            disabled={saving || !dirty}
            className={btnOutline}
            style={!dirty ? { opacity: 0.5 } : undefined}
          >
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
            保存关于页
          </Button>
          {dirty && <span className="text-[11px] text-muted-foreground">有未保存的修改</span>}
        </div>
      </div>
    </Section>
  )
}

export function SiteTab({ config, updateConfig }: {
  config: Record<string, string>
  updateConfig: (key: string, value: string) => void
}) {
  const cloudService = useCloudService((state) => state.service)
  const { user, baseUrl } = useOfficialAuth()

  if (cloudService === 'mo') {
    return <MoSiteSection username={user?.username} baseUrl={baseUrl} />
  }

  return (
    <div className="space-y-6">
      <Section title="站点信息" description="当前站点环境的全局配置与服务地址。">
        <div className="space-y-4">
          <Field label="站点标题" description="来自服务端 .env 中的 SITE_TITLE">
            <Input type="text" value={config.site_title || ''} disabled
              className={`${inputClass} cursor-not-allowed opacity-60`}
              style={inputStyle} />
          </Field>
          <Field label="CDN 域名" description="来自服务端 .env 中的 CDN_DOMAIN">
            <Input type="text" value={config.cdn_domain || ''} disabled
              className={`${inputClass} cursor-not-allowed opacity-60`}
              style={inputStyle} />
          </Field>
          <Field label="MO 内容站地址" description="用于同步 MO 模板、AI 技能与参考图">
            <Input type="url" value={config.official_site_url || 'https://mo.shaio.top'} onChange={event => { localStorage.setItem('mo-gallery-official-site-url', event.target.value); updateConfig('official_site_url', event.target.value) }}
              className={inputClass} style={inputStyle} placeholder="https://mo.shaio.top" />
          </Field>
        </div>
      </Section>
    </div>
  )
}