import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowUpRight,
  BookMarked,
  Bot,
  BookImage,
  Check,
  ChevronDown,
  FileText,
  FolderOpen,
  HardDrive,
  Image,
  LibraryBig,
  MessageCircleQuestion,
  MessageSquare,
  PenLine,
  Sparkles,
  Upload,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { Skeleton } from '@/components/admin/Skeleton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { HomePhotoActivity } from '@/components/admin/HomePhotoActivity'
import { useAuth } from '@/contexts/AuthContext'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { useDesktopSiteIdentity } from '@/components/layout/useDesktopSiteIdentity'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import {
  getOverviewCache,
  isOverviewCacheFresh,
  setOverviewCache,
} from '@/lib/cache/app-cache'
import { getErrorMessage } from '@/lib/session/auth-errors'
import { buildWorkbenchHandoffUrl, toWorkbenchHandoffImages } from '@/lib/ai-assistant/chat/handoff'
import { buildApiUrl, resolveAssetUrl } from '@/lib/api'
import { t } from '@/lib/i18n'
import type { Locale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { usePreferences, useSettingsNav } from '@/store/preferences'
import { useAiConfigStore } from '@/store/ai-config'
import {GetAiConfig, GetLocalLibraryEntryState} from '@/../bindings/mo-gallery-desktop/app'
import { AI_PROMPT_ESSAY_INTERVIEW, AI_PROMPT_ESSAY_ONE_CLICK, interpolateAiPrompt, resolveAiPromptText } from '@/lib/ai/prompts'
// 概览取数走云服务分派层：self 走站点代理（Go binding），MO 走官网
// /api/site/overview 并折算成同一 OverviewDTO 形状——首页组件不感知后端差异。
import {GetOverview, GetOverviewYear} from '@/lib/api/desktop-library'
import type * as services from '@/types/service-models'
import { Browser } from '@wailsio/runtime'

type OverviewDTO = services.OverviewDTO
type RecentPhoto = services.RecentPhotoDTO
type RecentTextItem = services.RecentStoryDTO | services.RecentBlogDTO

type FeedKind = 'story' | 'blog'
type FeedItem = RecentTextItem & { kind: FeedKind }

const SURFACE_BORDER = 'color-mix(in srgb, var(--border) 78%, transparent)'
const PAGE_BACKGROUND = 'color-mix(in srgb, var(--background) 96%, var(--secondary))'
const CARD_SHADOW = '0 16px 30px -28px rgb(0 0 0 / 0.55)'
const ACCENT_SOFT = 'color-mix(in srgb, var(--primary) 12%, transparent)'
const RECENT_PHOTO_LIMIT = 9
const RECENT_FEED_LIMIT = 5

const SCROLL_STYLE: CSSProperties = { scrollbarGutter: 'stable' }

function getGreetingKey(hour: number): string {
  if (hour >= 5 && hour < 12) return 'admin.home_greeting_morning'
  if (hour >= 12 && hour < 18) return 'admin.home_greeting_afternoon'
  return 'admin.home_greeting_evening'
}

function formatToday(language: Locale): string {
  return new Date().toLocaleDateString(language === 'zh' ? 'zh-CN' : 'en-US', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  })
}

function formatClock(date: Date, language: Locale): string {
  return date.toLocaleTimeString(language === 'zh' ? 'zh-CN' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatRelative(dateStr: string, language: Locale): string {
  if (!dateStr) return ''
  const date = new Date(dateStr)
  if (Number.isNaN(date.getTime())) return ''
  const diff = Date.now() - date.getTime()
  if (diff < 0) return ''
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return t('admin.relative_just_now', language)
  if (minutes < 60) return t('admin.relative_minutes_ago', language, { n: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t('admin.relative_hours_ago', language, { n: hours })
  const days = Math.floor(hours / 24)
  if (days < 7) return t('admin.relative_days_ago', language, { n: days })
  return date.toLocaleDateString(language === 'zh' ? 'zh-CN' : 'en-US')
}

function siteLabel(siteUrl: string): string {
  if (!siteUrl) return ''
  try {
    return new URL(siteUrl).host
  } catch {
    return siteUrl.replace(/^https?:\/\//i, '').split('/')[0]
  }
}

/**
 * 已发布内容的公开地址。
 *
 * buildApiUrl 的前缀取自 localStorage 的 `mo-gallery-server`，而桌面端从未写入过这个键
 * （全仓只有读取方），所以这里拿到的一直是相对路径；旧写法遇到相对路径直接返回 null，
 * 结果「继续上次」里已发布的条目点了没有任何反应。改为退回站点地址兜底。
 */
function getPublicContentUrl(path: FeedKind, id: string, siteUrl: string) {
  const url = buildApiUrl(`/${path}/${encodeURIComponent(id)}`)
  if (/^https?:\/\//i.test(url)) return url
  if (!siteUrl) return null
  return `${siteUrl.replace(/\/+$/, '')}${url}`
}

/** 小节标题：字距拉开的小写标签 + 右侧可选动作。 */
function SectionHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-3">
      <h2 className="text-[11px] font-semibold uppercase tracking-[0.2em]" style={{ color: 'var(--muted-foreground)' }}>
        {title}
      </h2>
      {children}
    </div>
  )
}

/** 虚线下划线的行内跳转文字，对应参考页 sub 行的 em 元素。 */
function InlineLink({ label, onClick }: { label: ReactNode; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="link"
      onClick={onClick}
      className="h-auto p-0 text-xs font-normal text-foreground underline decoration-dashed decoration-from-font underline-offset-4"
    >
      {label}
    </Button>
  )
}

/**
 * 活动图年份选择：当年 + 过去 9 年。点击年份展开下拉菜单，
 * 点选后回调切换；键盘上下键、Escape、点外部都由 DropdownMenu 提供。
 */
function YearSelector({
  year,
  currentYear,
  onSelect,
  language,
}: {
  year: number
  currentYear: number
  onSelect: (year: number) => void
  language: Locale
}) {
  const years = useMemo(
    () => Array.from({ length: 10 }, (_, index) => currentYear - index),
    [currentYear],
  )

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          aria-label={t('admin.home_year_select', language)}
          className="group/trigger h-auto gap-1 rounded-none p-0 font-mono text-[11px] tabular-nums text-muted-foreground hover:bg-transparent hover:text-foreground aria-expanded:bg-transparent"
        >
          {year}
          <ChevronDown className="size-3 transition-transform group-data-[state=open]/trigger:rotate-180" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="z-[120] w-28">
        {years.map(option => (
          <DropdownMenuItem
            key={option}
            onSelect={() => onSelect(option)}
            className={cn('justify-between py-1.5', option === year && 'font-medium')}
          >
            <span className="font-mono tabular-nums">{option}</span>
            {option === year ? (
              <Check className="size-3.5 shrink-0" />
            ) : option === currentYear ? (
              <span className="shrink-0 text-[10px] text-muted-foreground">{t('admin.home_year', language)}</span>
            ) : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface CommandItem {
  cmd: string
  desc: string
  to: string
}

/** 万能输入框：一句意图、/ 命令，回车分发到对应工作区。 */
function OmniBox({
  language,
  draftTotal,
  pendingComments,
  defaultAiAgentId,
}: {
  language: Locale
  draftTotal: number
  pendingComments: number
  defaultAiAgentId: string
}) {
  const navigate = useNavigate()
  // 草稿/评论快捷芯片直达设置窗口的对应分区（persisted store，窗口间经 storage 事件同步）
  const setSettingsTab = useSettingsNav(state => state.setTab)
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const commands = useMemo<CommandItem[]>(() => [
    { cmd: '/local', desc: t('admin.home_action_local_library_hint', language), to: '/library?source=local' },
    { cmd: '/zine', desc: t('admin.home_cmd_zine', language), to: '/design/zine' },
    { cmd: '/draft', desc: t('admin.home_cmd_draft', language), to: '/photo-journal' },
    { cmd: '/album', desc: t('admin.home_cmd_album', language), to: '/library?source=cloud&view=albums' },
    { cmd: '/find', desc: t('admin.home_cmd_find', language), to: '/library?source=cloud' },
    { cmd: '/caption', desc: t('admin.home_cmd_caption', language), to: '/ai-assistant' },
  ], [language])

  const showMenu = value.startsWith('/')

  const run = useCallback((text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    const matched = commands.find(c => trimmed.split(/\s/, 1)[0] === c.cmd)
    if (matched && matched.cmd !== '/caption') {
      navigate(matched.to)
      return
    }
    const prompt = matched ? trimmed.slice(matched.cmd.length).trim() : trimmed
    navigate(buildWorkbenchHandoffUrl({ prompt, agent: defaultAiAgentId, autoSend: Boolean(prompt) }))
  }, [commands, defaultAiAgentId, navigate])

  // Ctrl/Cmd+K 聚焦输入框，对齐参考页的快捷键
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        inputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const chips: { label: string; icon: typeof Upload; to: string }[] = [
    { label: t('admin.home_action_upload', language), icon: Upload, to: '/upload' },
    // 本地入口排在云端动作之前：这台机器上的东西不依赖站点
    { label: t('admin.home_action_local_library', language), icon: HardDrive, to: '/library?source=local' },
    { label: t('admin.home_act_write', language), icon: PenLine, to: '/photo-journal' },
    { label: t('admin.home_act_album', language), icon: FolderOpen, to: '/library?source=cloud&view=albums' },
    { label: t('admin.home_act_zine', language), icon: BookImage, to: '/design/zine' },
    { label: t('admin.home_act_ask', language), icon: Bot, to: '/ai-assistant' },
  ]

  return (
    <div className="mt-5">
      <div
        className="overflow-hidden rounded-2xl border bg-card/85 transition-shadow focus-within:shadow-[0_0_0_4px_var(--tw-shadow-color),var(--tw-shadow)]"
        style={{ borderColor: SURFACE_BORDER, boxShadow: CARD_SHADOW, ['--tw-shadow-color' as string]: ACCENT_SOFT }}
      >
        <div className="flex items-center gap-3 px-4 py-4">
          <Sparkles size={18} className="shrink-0 text-primary" />
          <Input
            ref={inputRef}
            value={value}
            onChange={e => setValue(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                run(value)
              } else if (e.key === 'Escape') {
                setValue('')
                inputRef.current?.blur()
              }
            }}
            placeholder={t('admin.home_omni_placeholder', language)}
            autoComplete="off"
            className="h-auto min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 text-[15px] placeholder:opacity-60 focus-visible:border-0 focus-visible:ring-0 dark:bg-transparent md:text-[15px]"
          />
          <span className="hidden shrink-0 items-center gap-1 text-[11px] text-muted-foreground sm:flex">
            {t('admin.home_omni_hint', language)}
          </span>
        </div>

        {showMenu && (
          <div className="border-t px-2 py-2" style={{ borderColor: SURFACE_BORDER }}>
            {commands.map(c => (
              <Button
                key={c.cmd}
                type="button"
                variant="ghost"
                onClick={() => run(c.cmd)}
                className="h-auto w-full justify-start gap-3 rounded-lg px-3 py-2 text-left font-normal"
              >
                <code className="w-20 shrink-0 font-mono text-xs text-primary">{c.cmd}</code>
                <span className="truncate text-xs text-muted-foreground">{c.desc}</span>
              </Button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap gap-2 px-4 pb-3.5">
          {chips.map(({ label, icon: Icon, to }) => (
            <Button
              key={label}
              type="button"
              variant="outline"
              onClick={() => navigate(to)}
              className="h-auto items-center gap-1.5 rounded-full bg-secondary/50 px-3 py-1.5 text-xs font-normal text-muted-foreground hover:bg-secondary"
              style={{ borderColor: SURFACE_BORDER }}
            >
              <Icon className="size-3" />
              {label}
            </Button>
          ))}
          {draftTotal + pendingComments > 0 && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                if (draftTotal > 0) {
                  navigate('/photo-journal')
                } else {
                  setSettingsTab('comments')
                  navigate('/settings')
                }
              }}
              className="h-auto items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-normal text-primary hover:bg-secondary"
              style={{ backgroundColor: ACCENT_SOFT }}
            >
              {draftTotal > 0
                ? t('admin.home_proposal_drafts', language, { n: draftTotal })
                : t('admin.home_proposal_comments', language, { n: pendingComments })}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

interface Proposal {
  key: 'drafts' | 'comments'
  icon: typeof PenLine
  title: string
  evidence: string
  actionLabel: string
  onGo: () => void
}

/** 提案卡片：图标胶囊 + 一句建议 + 依据 + 去处理。 */
function ProposalCard({ proposal }: { proposal: Proposal }) {
  const { icon: Icon, title, evidence, actionLabel, onGo } = proposal
  return (
    <div
      className="flex items-start gap-3 rounded-xl border bg-card/85 p-4"
      style={{ borderColor: SURFACE_BORDER, boxShadow: CARD_SHADOW }}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: ACCENT_SOFT, color: 'var(--primary)' }}>
        <Icon size={15} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium leading-snug" style={{ color: 'var(--foreground)' }}>{title}</p>
        <p className="mt-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>{evidence}</p>
      </div>
      <Button
        type="button"
        onClick={onGo}
        className="h-auto shrink-0 self-center px-3 py-1.5 text-xs"
      >
        {actionLabel}
      </Button>
    </div>
  )
}

/** 继续上次：最近叙事 / 博客混排，点标题打开站点或进编辑器。 */
function ContinueList({
  items,
  loading,
  noDataLabel,
  language,
  onOpen,
}: {
  items: FeedItem[]
  loading: boolean
  noDataLabel: string
  language: Locale
  onOpen: (item: FeedItem) => void
}) {
  const storyLabel = t('admin.overview_stories', language)
  const blogLabel = t('admin.overview_blogs', language)
  const draftLabel = t('admin.overview_draft', language)
  const untitledLabel = t('admin.overview_untitled', language)

  if (loading) {
    return (
      <div className="space-y-2 rounded-xl border p-3" style={{ borderColor: SURFACE_BORDER, boxShadow: CARD_SHADOW }}>
        {Array.from({ length: 4 }).map((_, index) => (
          <Skeleton key={index} className="h-9 w-full rounded-lg" />
        ))}
      </div>
    )
  }

  return (
    <div className="overflow-hidden rounded-xl border" style={{ borderColor: SURFACE_BORDER, boxShadow: CARD_SHADOW }}>
      {items.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs" style={{ color: 'var(--muted-foreground)' }}>
          {noDataLabel}
        </div>
      ) : (
        items.map((item, index) => {
          const time = formatRelative(item.createdAt, language)
          return (
            <Button
              key={`${item.kind}-${item.id}`}
              type="button"
              variant="ghost"
              onClick={() => onOpen(item)}
              className={cn(
                'h-auto w-full items-center justify-start gap-3 rounded-none px-4 py-3 text-left font-normal',
                index > 0 && 'border-t',
              )}
              style={index > 0 ? { borderColor: SURFACE_BORDER } : undefined}
            >
              <span className="shrink-0 text-muted-foreground">
                {item.kind === 'story' ? <PenLine className="size-[13px]" /> : <FileText className="size-[13px]" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-serif text-[14px] font-medium text-foreground">
                  {item.title || untitledLabel}
                </span>
                <span className="mt-0.5 block text-[11px] text-muted-foreground">
                  {item.kind === 'story' ? storyLabel : blogLabel}
                  {time ? ` · ${time}` : ''}
                </span>
              </span>
              {!item.isPublished && (
                <Badge variant="secondary" className="h-auto shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                  {draftLabel}
                </Badge>
              )}
              <ArrowUpRight className="size-[13px] shrink-0 opacity-40" />
            </Button>
          )
        })
      )}
    </div>
  )
}

interface StreamAction {
  key: string
  icon: typeof PenLine
  label: string
  onRun: (photos: RecentPhoto[]) => void
}

/** 照片流：可多选，选中后浮出动作条。 */
function PhotoStream({
  photos,
  loading,
  noDataLabel,
  language,
  actions,
}: {
  photos: RecentPhoto[]
  loading: boolean
  noDataLabel: string
  language: Locale
  actions: StreamAction[]
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const toggle = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const runAction = (action: StreamAction) => {
    const picked = photos.filter(photo => selected.has(photo.id))
    if (picked.length === 0) return
    setSelected(new Set())
    action.onRun(picked)
  }

  if (loading) {
    return (
      <div className="grid grid-cols-4 gap-2.5 [grid-auto-rows:130px]">
        {Array.from({ length: RECENT_PHOTO_LIMIT }).map((_, index) => (
          <Skeleton key={index} className={cn('rounded-xl', index === 0 && 'col-span-2 row-span-2')} />
        ))}
      </div>
    )
  }

  if (photos.length === 0) {
    return (
      <div
        className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed py-12 text-xs"
        style={{ borderColor: SURFACE_BORDER, color: 'var(--muted-foreground)' }}
      >
        <Image size={18} />
        {noDataLabel}
      </div>
    )
  }

  return (
    <div className="relative">
      {selected.size > 0 && (
        <div
          className="mb-2.5 flex flex-wrap items-center gap-2 rounded-xl px-3 py-2"
          style={{ backgroundColor: 'var(--foreground)', color: 'var(--background)' }}
        >
          <span className="text-xs font-semibold tabular-nums">
            {t('admin.home_photo_stream_selected', language, { n: selected.size })}
          </span>
          {actions.map(action => (
            <Button
              key={action.key}
              type="button"
              variant="ghost"
              onClick={() => runAction(action)}
              className="h-auto items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-normal text-background hover:bg-background/20 hover:text-background"
              style={{ backgroundColor: 'color-mix(in srgb, var(--background) 14%, transparent)' }}
            >
              <action.icon className="size-3" />
              {action.label}
            </Button>
          ))}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => setSelected(new Set())}
            aria-label={t('admin.window_close', language)}
            className="ml-auto rounded-lg p-1.5 text-background opacity-60 hover:bg-transparent hover:opacity-100 hover:text-background"
          >
            <X className="size-[13px]" />
          </Button>
        </div>
      )}
      <div className="grid auto-rows-[130px] grid-cols-4 gap-2.5 [grid-auto-flow:dense]">
        {photos.slice(0, RECENT_PHOTO_LIMIT).map((photo, index) => {
          const imgSrc = photo.thumbnailUrl
            ? resolveAssetUrl(photo.thumbnailUrl)
            : photo.url
              ? resolveAssetUrl(photo.url)
              : null
          const isSel = selected.has(photo.id)
          const time = formatRelative(photo.createdAt, language)
          return (
            <Button
              key={photo.id}
              type="button"
              variant="ghost"
              onClick={() => toggle(photo.id)}
              aria-pressed={isSel}
              aria-label={photo.title}
              className={cn(
                'group relative h-full min-h-0 w-full items-stretch justify-start gap-0 overflow-hidden rounded-xl p-0 text-left transition-shadow hover:bg-transparent',
                index === 0 && 'col-span-2 row-span-2',
                isSel && 'ring-2 ring-offset-2',
              )}
              style={{
                backgroundColor: 'var(--secondary)',
                ['--tw-ring-color' as string]: 'var(--primary)',
                ['--tw-ring-offset-color' as string]: 'var(--background)',
              }}
            >
              {imgSrc ? (
                <img
                  src={imgSrc}
                  alt={photo.title}
                  loading="lazy"
                  draggable={false}
                  className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                />
              ) : (
                <span className="flex h-full w-full items-center justify-center">
                  <Image className="size-4 text-muted-foreground" />
                </span>
              )}
              <span
                className={cn(
                  'absolute top-2.5 left-2.5 z-10 flex size-5 items-center justify-center rounded-full border-2 border-white/90 bg-black/25 text-[10px] text-white transition-opacity',
                  isSel ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
                )}
                style={isSel ? { backgroundColor: 'var(--primary)', borderColor: 'var(--primary)' } : undefined}
              >
                <Check className="size-[11px]" />
              </span>
              <span className="pointer-events-none absolute inset-x-0 bottom-0 translate-y-2 bg-gradient-to-t from-black/75 to-transparent px-2.5 pt-7 pb-2 text-left opacity-0 transition-[opacity,transform] duration-200 group-hover:translate-y-0 group-hover:opacity-100">
                <span className="block truncate text-[11px] font-medium text-white">{photo.title}</span>
                {time && <span className="block font-mono text-[10px] text-white/70">{time}</span>}
              </span>
            </Button>
          )
        })}
      </div>
    </div>
  )
}
/**
 * 本机资源库入口状态。
 *
 * Go 侧 `GetLocalLibraryEntryState` 返回 map[string]any（视情况带 snapshot 或 upgrade），
 * 所以这里只声明用到的字段并收窄一次，而不是把整个 map 摊进渲染层。
 */
interface LocalLibraryScanStatus {
  state: string
  current: number
  total?: number | null
}

interface LocalLibrarySnapshot {
  name: string
  rootPath: string
  assetCount: number
  missingCount: number
  trashCount: number
  scan: LocalLibraryScanStatus
}

interface LocalLibraryUpgrade {
  currentVersion: number
  targetVersion: number
}

interface LocalLibraryEntryState {
  active: boolean
  snapshot?: LocalLibrarySnapshot
  upgrade?: LocalLibraryUpgrade
}

/** 扫描状态 → i18n key。取值见 local_library/manager.go 与 scan_pipeline.go。 */
function scanLabelKey(state: string): string {
  switch (state) {
    case 'running':
      return 'admin.home_local_scan_running'
    case 'paused':
    case 'suspended':
      return 'admin.home_local_scan_paused'
    case 'completed':
      return 'admin.home_local_scan_done'
    case 'failed':
      return 'admin.home_local_scan_failed'
    case 'cancelled':
      return 'admin.home_local_scan_cancelled'
    default:
      return 'admin.home_local_scan_idle'
  }
}

/** 一格读数：标签 + 数值在语义上就是一组定义，所以用 dt/dd 而不是两个装饰元素。 */
function LocalStat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="bg-card/85 px-4 py-3">
      <dt className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>{label}</dt>
      <dd
        className="mt-1 truncate font-mono text-[17px] leading-none tabular-nums"
        style={{ color: warn ? 'var(--destructive)' : 'var(--foreground)' }}
      >
        {value}
      </dd>
    </div>
  )
}

function LocalLibrarySummary({
  state,
  loading,
  error,
  language,
  onManage,
}: {
  state: LocalLibraryEntryState | null
  loading: boolean
  error: string | null
  language: Locale
  onManage: () => void
}) {
  if (loading) return <Skeleton className="h-[104px] w-full rounded-xl" />

  // 读不到状态（索引损坏等）不该打断整页：给一行能看懂的说明即可。
  if (error) {
    return (
      <div
        className="flex items-center gap-2 rounded-xl border border-dashed px-4 py-6 text-xs"
        style={{ borderColor: SURFACE_BORDER, color: 'var(--muted-foreground)' }}
      >
        <HardDrive size={14} />
        {t('admin.home_local_error', language)}
      </div>
    )
  }

  const upgrade = state?.upgrade
  if (upgrade) {
    return (
      <div
        className="flex flex-wrap items-center gap-3 rounded-xl border px-4 py-4"
        style={{ borderColor: SURFACE_BORDER, backgroundColor: 'var(--card)', boxShadow: CARD_SHADOW }}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: ACCENT_SOFT, color: 'var(--primary)' }}>
          <HardDrive size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{t('admin.home_local_upgrade_title', language)}</p>
          <p className="mt-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
            {t('admin.home_local_upgrade_body', language)}
            {' '}
            <span className="font-mono">
              {t('admin.home_local_version_from_to', language, { from: upgrade.currentVersion, to: upgrade.targetVersion })}
            </span>
          </p>
        </div>
        <Button
          type="button"
          onClick={onManage}
          className="h-auto shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium hover:opacity-80"
          style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}
        >
          {t('admin.home_local_upgrade_action', language)}
        </Button>
      </div>
    )
  }

  const snapshot = state?.active ? state.snapshot : undefined
  if (!snapshot) {
    return (
      <div className="rounded-xl border border-dashed px-4 py-5" style={{ borderColor: SURFACE_BORDER }}>
        <p className="flex items-center gap-2 text-sm font-medium">
          <FolderOpen size={15} />
          {t('admin.home_local_empty_title', language)}
        </p>
        <p className="mt-2 max-w-2xl text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>
          {t('admin.home_local_empty_body', language)}
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={onManage}
          className="mt-3 h-auto gap-1.5 rounded-lg bg-transparent px-3 py-1.5 text-xs font-medium hover:bg-secondary"
          style={{ borderColor: SURFACE_BORDER, color: 'var(--foreground)' }}
        >
          {t('admin.home_local_empty_action', language)}
        </Button>
      </div>
    )
  }

  const scanTotal = snapshot.scan.total
  const scanValue =
    snapshot.scan.state === 'running' && scanTotal
      ? t('admin.home_local_scan_progress', language, { current: snapshot.scan.current, total: scanTotal })
      : t(scanLabelKey(snapshot.scan.state), language)

  return (
    <div className="overflow-hidden rounded-xl border bg-card/85" style={{ borderColor: SURFACE_BORDER, boxShadow: CARD_SHADOW }}>
      <div className="flex flex-wrap items-center gap-3 px-4 pt-4">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: ACCENT_SOFT, color: 'var(--primary)' }}>
          <HardDrive size={15} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-serif text-[15px] font-medium">{snapshot.name}</span>
          <span className="mt-0.5 block truncate font-mono text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
            {snapshot.rootPath}
          </span>
        </span>
        <Button
          type="button"
          variant="outline"
          onClick={onManage}
          className="h-auto shrink-0 rounded-lg bg-transparent px-3 py-1.5 text-xs font-medium hover:bg-secondary"
          style={{ borderColor: SURFACE_BORDER, color: 'var(--foreground)' }}
        >
          {t('admin.home_local_manage', language)}
        </Button>
      </div>
      <dl
        className="mt-4 grid grid-cols-2 gap-px border-t sm:grid-cols-4"
        style={{ borderColor: SURFACE_BORDER, backgroundColor: SURFACE_BORDER }}
      >
        <LocalStat label={t('admin.home_local_asset_count', language)} value={String(snapshot.assetCount)} />
        <LocalStat
          label={t('admin.home_local_missing_count', language)}
          value={String(snapshot.missingCount)}
          warn={snapshot.missingCount > 0}
        />
        <LocalStat label={t('admin.home_local_trash_count', language)} value={String(snapshot.trashCount)} />
        <LocalStat label={t('admin.home_local_scan', language)} value={scanValue} />
      </dl>
    </div>
  )
}

export function HomePage() {
  const { language } = usePreferences()
  const { user } = useAuth()
  const { user: officialUser } = useOfficialAuth()
  const navigate = useNavigate()
  const { siteTitle, siteUrl } = useDesktopSiteIdentity()
  const setSettingsTab = useSettingsNav(state => state.setTab)
  const overviewRevision = useDataRevision('overview')
  const cachedOverview = getOverviewCache()
  const [data, setData] = useState<OverviewDTO | null>(cachedOverview)
  const [loading, setLoading] = useState(!cachedOverview)
  const [error, setError] = useState<string | null>(null)
  const [syncedAt, setSyncedAt] = useState<Date | null>(null)
  const [quietMode, setQuietMode] = useState(false)
  const localLibraryRevision = useDataRevision('local-library')
  const [localState, setLocalState] = useState<LocalLibraryEntryState | null>(null)
  const [localLoading, setLocalLoading] = useState(true)
  const [localError, setLocalError] = useState<string | null>(null)
  const [defaultAiAgentId, setDefaultAiAgentId] = useState('')
  // 交接用的 Agent 来自「系统设置 · AI」：设置页保存后会广播 settings 失效，那时重读一次，
  // 否则首页会把照片交接给改名/停用前的那个 Agent。
  const settingsRevision = useDataRevision('settings', 'ai-config')

  // AI 配置读取失败时保留首页和照片流可用，交接时只省略 Agent 参数。
  // 走共享状态读配置：设置页一保存首页立刻拿到新清单，不用再单开一次 IPC。
  // 选谁与 AI 对话页同一套规则（上次用过的那位 → 老配置的 default_agent_id → 第一位），
  // 否则「把照片交给 AI」会落到与对话页不同的 Agent 上。
  useEffect(() => {
    let active = true
    void useAiConfigStore.getState().refresh()
      .then(aiConfig => {
        if (!active) return
        const enabledAgents = (aiConfig?.agents ?? []).filter(agent => (
          agent?.enabled !== false && Boolean(agent?.id?.trim())
        ))
        const preferred = [usePreferences.getState().lastUsedAgentId, aiConfig?.default_agent_id]
          .find(id => Boolean(id) && enabledAgents.some(agent => agent.id === id))
        setDefaultAiAgentId(preferred || enabledAgents[0]?.id || '')
      })
      .catch(() => {
        if (active) setDefaultAiAgentId('')
      })
    return () => {
      active = false
    }
  }, [settingsRevision])

  // 本机资源库读的是本机 SQLite，与站点无关：站点断开时这一块照常显示，
  // 站点正常时也不会被 GetOverview 的成败牵连。写操作会让 local-library
  // 版本号递增，这里据此重读一次。
  useEffect(() => {
    let active = true
    setLocalLoading(true)
    setLocalError(null)
    void GetLocalLibraryEntryState()
      .then(result => {
        if (active) setLocalState(result as unknown as LocalLibraryEntryState)
      })
      .catch((err: unknown) => {
        if (active) setLocalError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (active) setLocalLoading(false)
      })
    return () => {
      active = false
    }
  }, [localLibraryRevision])

  const fetchData = useCallback(async (force = false) => {
    const cache = getOverviewCache()
    if (!force && cache) {
      setData(cache)
      setLoading(false)
      setError(null)
      if (isOverviewCacheFresh() && Array.isArray(cache.dailyPhotos) && cache.photoActivityYear === new Date().getUTCFullYear()) return
    }

    setLoading(!cache)
    setError(null)
    try {
      const result = await GetOverview()
      setOverviewCache(result)
      setData(result)
      setSyncedAt(new Date())
    } catch (err) {
      console.error('Failed to fetch overview:', err)
      // 站点会话失效交给 contexts/AuthContext 的统一处理：它会清掉会话并把用户
      // 导向 /connect 展示具体原因。这里不要再自行跳转 —— 旧代码把用户静默丢进
      // 离线资源库（/library?source=local），而 AUTH_ERROR_MESSAGE_KEY 只在
      // /connect 上被消费，结果是用户既看不到原因、也没意识到发生了什么。
      setError(getErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [])

  // 菜单页常驻缓存：切回本页不重新加载，只有数据被写操作失效后才重新拉取
  useCachedPageEffect(() => { void fetchData() }, [fetchData, overviewRevision])

  // 只有"首次加载进行中且尚无数据"才算加载态：请求失败时 data 仍为 null，
  // 若用 `loading || !data` 会永远停在骨架屏，空态文案永远不可达。
  const isLoading = loading && !data
  // 云端数据不可用（未连接站点 / 请求失败 / 尚无缓存）：用中性的"暂无数据"替代
  // "一切就绪 · 今天自由创作"这类会误导人的空态文案。
  const cloudUnavailable = !loading && !data
  const noDataLabel = t('admin.overview_no_data', language)
  const host = siteLabel(siteUrl)

  // 活动图年份选择：当年直接复用主概览的逐日数据；过去年份按需拉取，
  // 结果只作为本页会话状态，不写概览缓存（缓存始终以当年为准）。
  const currentYear = new Date().getUTCFullYear()
  const [activityYear, setActivityYear] = useState(currentYear)
  const [yearOverview, setYearOverview] = useState<OverviewDTO | null>(null)
  const [yearLoading, setYearLoading] = useState(false)

  useEffect(() => {
    if (activityYear === currentYear) {
      setYearOverview(null)
      setYearLoading(false)
      return
    }
    let active = true
    setYearLoading(true)
    GetOverviewYear(activityYear)
      .then(result => { if (active) setYearOverview(result) })
      .catch(err => {
        console.error('Failed to fetch year overview:', err)
        toast.error(language === 'zh' ? '年份数据加载失败' : 'Failed to load year data')
        if (active) setYearOverview(null)
      })
      .finally(() => { if (active) setYearLoading(false) })
    return () => { active = false }
  }, [activityYear, currentYear, language])

  const activityData = activityYear === currentYear ? data : yearOverview
  const activityLoading = activityYear === currentYear ? isLoading : yearLoading

  const draftTotal = (data?.draftAlbums ?? 0) + (data?.draftStories ?? 0) + (data?.draftBlogs ?? 0)
  const pendingComments = data?.pendingComments ?? 0

  const recentFeed = useMemo<FeedItem[]>(() => {
    if (!data) return []
    const items: FeedItem[] = [
      ...data.recentStories.map(item => ({ ...item, kind: 'story' as const })),
      ...data.recentBlogs.map(item => ({ ...item, kind: 'blog' as const })),
    ]
    return items
      .sort((a, b) => {
        const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0
        const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0
        return timeB - timeA
      })
      .slice(0, RECENT_FEED_LIMIT)
  }, [data])

  const openFeedItem = useCallback((item: FeedItem) => {
    if (item.isPublished) {
      const url = getPublicContentUrl(item.kind, item.id, siteUrl)
      if (url) {
        Browser.OpenURL(url)
        return
      }
    }
    // 未发布的草稿直接在编辑器里打开这一篇，而不是落在列表页
    navigate(
      `/photo-journal?automationDocument=${encodeURIComponent(item.id)}&automationKind=${item.kind}&automationSource=database`,
    )
  }, [navigate, siteUrl])

  const proposals = useMemo<Proposal[]>(() => {
    const list: Proposal[] = []
    if (draftTotal > 0) {
      list.push({
        key: 'drafts',
        icon: PenLine,
        title: t('admin.home_proposal_drafts', language, { n: draftTotal }),
        evidence: t('admin.home_proposal_drafts_evidence', language, {
          stories: data?.draftStories ?? 0,
          blogs: data?.draftBlogs ?? 0,
          albums: data?.draftAlbums ?? 0,
        }),
        actionLabel: t('admin.home_proposal_write', language),
        onGo: () => navigate('/photo-journal'),
      })
    }
    if (pendingComments > 0) {
      list.push({
        key: 'comments',
        icon: MessageSquare,
        title: t('admin.home_proposal_comments', language, { n: pendingComments }),
        evidence: t('admin.home_proposal_comments_evidence', language),
        actionLabel: t('admin.home_proposal_review', language),
        onGo: () => {
          setSettingsTab('comments')
          navigate('/settings')
        },
      })
    }
    return list
  }, [data, draftTotal, pendingComments, language, navigate, setSettingsTab])

  // 把选中照片的绝对访问地址交给 AI 助手（视觉模型按 URL 取图）
  const buildPhotoHandoff = useCallback((picked: RecentPhoto[]) => (
    toWorkbenchHandoffImages(
      picked.map(photo => ({ url: photo.url, thumbnailUrl: photo.thumbnailUrl })),
      siteUrl,
    )
  ), [siteUrl])

  // 「AI 创作」交接：与「问 AI」同一套图片/提示词管线，只是提示词换成成文指令并带上 id 清单。
  const handoffEssay = useCallback((picked: RecentPhoto[], mode: 'one' | 'chat') => {
    const { urls, skipped } = buildPhotoHandoff(picked)
    if (urls.length === 0) {
      toast.error(language === 'zh'
        ? `所选照片没有可供 AI 读取的图片地址，已跳过 ${skipped} 张`
        : `No usable image URL was found for the selected photos; skipped ${skipped}`)
      return
    }
    if (skipped > 0) {
      toast.warning(language === 'zh'
        ? `${skipped} 张照片无法交给 AI，已跳过；仍发送 ${urls.length} 张`
        : `${skipped} photos could not be sent to AI and were skipped; sending ${urls.length}`)
    }
    const ids = picked.map(photo => photo.id).join(', ')
    // 提示词走「系统设置 · AI · 提示词管理」，可被用户二次维护；读配置失败时退回本地化内置文案。
    void (async () => {
      let template: string
      try {
        const config = await GetAiConfig()
        template = resolveAiPromptText(
          config?.prompts,
          mode === 'one' ? AI_PROMPT_ESSAY_ONE_CLICK : AI_PROMPT_ESSAY_INTERVIEW,
        )
      } catch {
        template = t(
          mode === 'one' ? 'admin.home_essay_one_prompt' : 'admin.home_essay_chat_prompt',
          language,
          { n: urls.length, ids },
        )
      }
      const prompt = interpolateAiPrompt(template, { n: urls.length, ids }).trim()
      navigate(buildWorkbenchHandoffUrl({ prompt, images: urls, agent: defaultAiAgentId.trim() }))
    })()
  }, [buildPhotoHandoff, defaultAiAgentId, language, navigate, t])

  const streamActions: StreamAction[] = useMemo(() => [
    {
      key: 'write',
      icon: PenLine,
      label: t('admin.home_act_write', language),
      onRun: picked => navigate(`/photo-journal?newStoryPhotos=${picked.map(p => p.id).join(',')}`),
    },
    {
      key: 'album',
      icon: LibraryBig,
      label: t('admin.home_act_album', language),
      onRun: picked => navigate(`/library?source=cloud&view=albums&create=1&photos=${picked.map(p => p.id).join(',')}`),
    },
    { key: 'zine', icon: BookImage, label: t('admin.home_act_zine', language), onRun: () => navigate('/design') },
    {
      key: 'ask',
      icon: Bot,
      label: t('admin.home_act_ask', language),
      onRun: picked => {
        const { urls, skipped } = buildPhotoHandoff(picked)
        const prompt = t('admin.home_ask_with_photos', language, { n: urls.length }).trim()
        const agent = defaultAiAgentId.trim()

        if (urls.length === 0) {
          toast.error(language === 'zh'
            ? `所选照片没有可供 AI 读取的图片地址，已跳过 ${skipped} 张`
            : `No usable image URL was found for the selected photos; skipped ${skipped}`)
          return
        }

        if (skipped > 0) {
          toast.warning(language === 'zh'
            ? `${skipped} 张照片无法交给 AI，已跳过；仍发送 ${urls.length} 张`
            : `${skipped} photos could not be sent to AI and were skipped; sending ${urls.length}`)
        }

        navigate(buildWorkbenchHandoffUrl({ prompt, images: urls, agent }))
      },
    },
    // 「AI 创作」两模式：一键直接成文；采访先问再写。图片走附件做视觉输入，
    // id 清单写进提示词供 photos_context 查真实拍摄元数据（时间/地点/器材不靠模型猜）。
    {
      key: 'essay-one',
      icon: Sparkles,
      label: t('admin.home_act_essay_one', language),
      onRun: picked => handoffEssay(picked, 'one'),
    },
    {
      key: 'essay-chat',
      icon: MessageCircleQuestion,
      label: t('admin.home_act_essay_chat', language),
      onRun: picked => handoffEssay(picked, 'chat'),
    },
  ], [buildPhotoHandoff, defaultAiAgentId, handoffEssay, language, navigate, t])

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col overflow-y-auto custom-scrollbar"
      style={{ ...SCROLL_STYLE, backgroundColor: PAGE_BACKGROUND }}
    >
      <div className="mx-auto w-full max-w-6xl px-8 pb-12 pt-8">

        {/* Hero：问候 + 今日一句话 + 万能输入框 */}
        <section>
          <div className="text-[10px] font-semibold uppercase tracking-[0.28em]" style={{ color: 'var(--muted-foreground)' }}>
            {siteTitle} · {t('admin.home_workbench', language)}
          </div>
          <h1 className="mt-3 font-serif text-[38px] leading-tight tracking-tight">
            {t('admin.home_greeting_line', language, {
              greeting: t(getGreetingKey(new Date().getHours()), language),
              name: user?.username || officialUser?.username || 'Admin',
            })}
          </h1>
          <p className="mt-2 flex flex-wrap items-center gap-x-2 text-[13px]" style={{ color: 'var(--muted-foreground)' }}>
            <span>{formatToday(language)}</span>
            <span className="opacity-50">·</span>
            <span>
              {host
                ? t('admin.home_connected_to', language, { site: host })
                : t('admin.home_not_connected', language)}
            </span>
            {syncedAt && (
              <>
                <span className="opacity-50">·</span>
                <span className="tabular-nums">{t('admin.home_synced_at', language, { time: formatClock(syncedAt, language) })}</span>
              </>
            )}
            {draftTotal > 0 && (
              <>
                <span className="opacity-50">·</span>
                <InlineLink
                  label={t('admin.home_proposal_drafts', language, { n: draftTotal })}
                  onClick={() => navigate('/photo-journal')}
                />
              </>
            )}
            {pendingComments > 0 && (
              <>
                <span className="opacity-50">·</span>
                <InlineLink
                  label={t('admin.home_proposal_comments', language, { n: pendingComments })}
                  onClick={() => {
                    setSettingsTab('comments')
                    navigate('/settings')
                  }}
                />
              </>
            )}
          </p>

          <OmniBox language={language} draftTotal={draftTotal} pendingComments={pendingComments} defaultAiAgentId={defaultAiAgentId} />
        </section>

        {error && (
          <div className="mt-6 rounded-2xl border px-4 py-3 text-sm" style={{ borderColor: 'var(--destructive)', color: 'var(--destructive)' }}>
            {error}
          </div>
        )}
        {/* 本机资源库：工作台上唯一不依赖站点的数据源，与上面的云端 overview 各读各的 */}
        <section className="mt-9">
          <SectionHeader title={t('admin.home_action_local_library', language)} />
          <LocalLibrarySummary
            state={localState}
            loading={localLoading}
            error={localError}
            language={language}
            onManage={() => navigate('/library?source=local')}
          />
        </section>

        {/* 今日提案 / 继续上次 */}
        <div className="mt-9 grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
          <section className="min-w-0">
            <SectionHeader title={t('admin.home_proposals', language)}>
              {(proposals.length > 0 || !isLoading) && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setQuietMode(true)}
                  className="h-auto px-0 text-[11px] font-normal hover:bg-transparent hover:text-foreground"
                  style={{ color: 'var(--muted-foreground)' }}
                >
                  {quietMode
                    ? t('admin.home_proposals_quiet_done', language)
                    : t('admin.home_proposals_quiet', language)}
                </Button>
              )}
            </SectionHeader>
            {isLoading ? (
              <div className="space-y-2.5">
                <Skeleton className="h-[86px] w-full rounded-xl" />
                <Skeleton className="h-[86px] w-full rounded-xl" />
              </div>
            ) : quietMode || proposals.length === 0 ? (
              <div
                className="flex items-center gap-2 rounded-xl border border-dashed px-4 py-6 text-xs"
                style={{ borderColor: SURFACE_BORDER, color: 'var(--muted-foreground)' }}
              >
                <Sparkles size={14} />
                {quietMode
                  ? t('admin.home_proposals_quiet_done', language)
                  : cloudUnavailable ? noDataLabel : t('admin.home_proposal_empty', language)}
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {proposals.map(proposal => (
                  <ProposalCard key={proposal.key} proposal={proposal} />
                ))}
              </div>
            )}
          </section>

          <aside className="min-w-0">
            <SectionHeader title={t('admin.home_continue', language)} />
            <ContinueList
              items={recentFeed}
              loading={isLoading}
              noDataLabel={noDataLabel}
              language={language}
              onOpen={openFeedItem}
            />
          </aside>
        </div>

        {/* 照片流 */}
        <section className="mt-9">
          <SectionHeader title={t('admin.home_photo_stream', language)}>
            <span className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
              {t('admin.home_photo_stream_hint', language)}
            </span>
          </SectionHeader>
          <PhotoStream
            photos={data?.recentPhotos ?? []}
            loading={isLoading}
            noDataLabel={cloudUnavailable ? noDataLabel : t('admin.home_photo_stream_empty', language)}
            language={language}
            actions={streamActions}
          />
        </section>

        {/* 全年活动热力图：默认今年，可切换历史年份 */}
        <section className="mt-9">
          <SectionHeader title={activityYear === currentYear
            ? t('admin.home_year', language)
            : t('admin.home_year_named', language, { year: activityYear })}>
            <YearSelector year={activityYear} currentYear={currentYear} onSelect={setActivityYear} language={language} />
          </SectionHeader>
          <HomePhotoActivity
            year={activityYear}
            dailyPhotos={activityData?.dailyPhotos ?? undefined}
            loading={activityLoading}
            language={language}
          />
        </section>

      </div>
    </div>
  )
}
