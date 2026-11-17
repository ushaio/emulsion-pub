'use client'

import { type ReactNode } from 'react'
import { Eye, EyeOff, LoaderCircle, Maximize2, Minimize2, Monitor, PanelLeftClose, PanelLeftOpen, Save, X } from 'lucide-react'
import { WechatIcon } from '@/components/icons/WechatIcon'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/**
 * 共用编辑器外壳（叙事 / 博客一致）：
 * - 顶栏：收起列表 + 关闭 + 标题 ｜ 发布状态徽章 + 预览 + 沉浸 + 保存 + 发布
 * - 元信息条：类型相关字段（分类/标签/日期）在 metaLeft，统计信息在 metaRight
 * - 内容区：children 承载编辑器与素材面板
 *
 * 顶栏只留**一个**主按钮（发布），其余是安静的音符图标：早先后者是
 * 「发布/草稿」Switch + 带文字的预览/沉浸 + 主色「保存」，五个带字控件并排，
 * 且那个 Switch 只改本地布尔、不发起任何发布（可见性真值在 remoteRefs 里，
 * 由发布面板逐目标决定），是纯粹的误导。
 */
export interface EditorShellProps {
  title: string
  onTitleChange: (value: string) => void
  titlePlaceholder: string
  onClose: () => void
  closeDisabled?: boolean
  closeLabel?: string

  // 草稿 / 保存状态（顶栏不再常显，编辑器状态栏已有「已保存」提示）
  draftSaved?: boolean
  lastSavedAt?: number | null
  saving?: boolean

  // 发布状态徽章
  /**
   * 当前文章**真实**的公开状态。编辑本地草稿时应由调用方从 `remoteRefs` 求得
   * （见 `isPublishedOn`），只读浏览时来自远端 DTO —— 不能再用本地布尔意图冒充，
   * 徽章上写着「已发布」而实际没发出去是最糟的一种误导。
   */
  isPublished: boolean
  publishedLabel: string
  draftLabel: string
  /**
   * 远端只读浏览：隐藏发布开关与「保存 / 发布」动作，仅保留预览与沉浸等只读操作。
   * 用于「博客 / 叙事」子页签降级为服务器现状浏览（R4 / AC2）。
   */
  readOnly?: boolean

  onSave: () => void
  saveDisabled?: boolean
  saveLabel: string
  savingLabel: string
  /** 保存按钮提示（未连接站点时说明内容已自动存为本地草稿） */
  saveTitle?: string
  /**
   * 发布（本地优先）：把本地文章显式发布到个人站点 / MO 云。与「保存」分离；
   * 入口是状态徽章本身，`onPublish` 未提供时徽章只读。
   */
  onPublish?: () => void
  publishDisabled?: boolean
  /** 徽章的读屏名（可见文案是「已发布 / 草稿」）。 */
  publishLabel?: string
  publishTitle?: string

  // 预览 / 沉浸
  onPreview?: () => void
  /** 微信公众号效果预览；与 onPreview 同时提供时预览按钮展开选项菜单 */
  onWechatPreview?: () => void
  previewLabel?: string
  isImmersiveMode?: boolean
  onToggleImmersive?: () => void
  immersiveLabel?: string

  // 左栏列表收起/展开（编辑态内嵌控制）
  listPaneCollapsed?: boolean
  onToggleListPane?: () => void

  // 元信息条
  metaLeft?: ReactNode
  metaRight?: ReactNode

  // 底部信息栏
  bottomBar?: ReactNode

  disabled?: boolean
  className?: string
  children: ReactNode
  t: (key: string) => string
}

export function EditorShell({
  title,
  onTitleChange,
  titlePlaceholder,
  onClose,
  closeDisabled,
  closeLabel,
  saving,
  isPublished,
  publishedLabel,
  draftLabel,
  readOnly,
  onSave,
  saveDisabled,
  saveLabel,
  savingLabel,
  saveTitle,
  onPublish,
  publishDisabled,
  publishLabel,
  publishTitle,
  onPreview,
  onWechatPreview,
  previewLabel,
  isImmersiveMode,
  onToggleImmersive,
  immersiveLabel,
  listPaneCollapsed,
  onToggleListPane,
  metaLeft,
  metaRight,
  bottomBar,
  disabled,
  className,
  children,
  t,
}: EditorShellProps) {
  // 预览菜单的展开/收起、浮层定位、点击外部关闭与键盘导航全部交由 DropdownMenu（Radix）承担，
  // 原先手写的 previewMenuRef + window pointerdown 监听已删除。
  return (
    <div data-publish-region className={cn('flex h-full min-h-0 flex-col gap-3 overflow-hidden', className)}>
      {/* 顶栏 */}
      <fieldset
        disabled={disabled}
        className="flex shrink-0 items-center justify-between gap-4 border-0 px-4 py-2.5"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {onToggleListPane ? (
            <Button
              variant="ghost"
              size="icon"
              onClick={onToggleListPane}
              className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
              title={listPaneCollapsed ? t('admin.expand_list') : t('admin.collapse_list')}
              aria-label={listPaneCollapsed ? t('admin.expand_list') : t('admin.collapse_list')}
            >
              {listPaneCollapsed ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            disabled={closeDisabled}
            className="size-8 shrink-0 gap-1.5 text-muted-foreground hover:text-foreground"
            title={closeLabel || t('admin.close_editor')}
            aria-label={closeLabel || t('admin.close_editor')}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
          <div className="hidden h-5 w-px shrink-0 bg-border sm:block" />
          <Input
            type="text"
            value={title}
            disabled={readOnly}
            onChange={(event) => onTitleChange(event.target.value)}
            placeholder={titlePlaceholder}
            className="h-auto min-w-0 flex-1 rounded-none border-0 border-b border-border/40 bg-transparent px-0 py-1 font-serif text-xl font-light leading-none tracking-tight shadow-none transition-colors placeholder:font-serif placeholder:text-muted-foreground/35 hover:border-foreground/25 focus:border-primary focus-visible:ring-0 disabled:cursor-default md:text-2xl dark:bg-transparent"
          />
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {readOnly ? (
            <span
              className="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-widest"
              style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
              title={t('admin.read_only')}
            >
              <EyeOff className="h-3.5 w-3.5" />
              {t('admin.read_only')}
            </span>
          ) : (
            // 状态徽章是发布面板的唯一入口：可见性在各目标上分别决定，点它就是决定的那一刻。
            <Button
              type="button"
              variant="ghost"
              onClick={onPublish}
              disabled={!onPublish || publishDisabled}
              title={publishTitle || t('admin.articleSync.publish')}
              aria-label={publishLabel || t('admin.articleSync.publish')}
              className="h-7 shrink-0 gap-1.5 rounded-full border border-border/70 px-2.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-60"
            >
              <span
                aria-hidden="true"
                className={cn('size-1.5 shrink-0 rounded-full', isPublished ? 'bg-primary' : 'bg-muted-foreground/45')}
              />
              {isPublished ? publishedLabel : draftLabel}
            </Button>
          )}
          {onPreview ? (
            onWechatPreview ? (
              // 双预览：触发按钮展开菜单（网页效果 / 公众号效果）
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    title={previewLabel || t('admin.preview')}
                    aria-label={previewLabel || t('admin.preview')}
                    className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    <Eye className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-36">
                  <DropdownMenuItem onSelect={() => onPreview()}>
                    <Monitor className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="flex-1">{t('admin.preview_web')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onWechatPreview()}>
                    <WechatIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="flex-1">{t('admin.preview_wechat')}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Button
                variant="ghost"
                size="icon"
                onClick={onPreview}
                title={previewLabel || t('admin.preview')}
                aria-label={previewLabel || t('admin.preview')}
                className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
              >
                <Eye className="size-4" />
              </Button>
            )
          ) : null}
          {onToggleImmersive ? (
            <Button
              variant="ghost"
              size="icon"
              onClick={onToggleImmersive}
              className={cn(
                'size-8 shrink-0 text-muted-foreground hover:text-foreground',
                isImmersiveMode && 'bg-muted text-foreground',
              )}
              title={isImmersiveMode ? `${immersiveLabel || t('ui.immersive')} (Esc)` : immersiveLabel || t('ui.immersive')}
              aria-label={immersiveLabel || t('ui.immersive')}
              aria-pressed={isImmersiveMode}
            >
              {isImmersiveMode ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon"
            onClick={onSave}
            disabled={saveDisabled}
            className={cn('size-8 shrink-0 text-muted-foreground hover:text-foreground', readOnly && 'hidden')}
            title={saveTitle || saveLabel}
            aria-label={saving ? savingLabel : saveLabel}
            aria-busy={saving}
          >
            {saving ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
          </Button>
        </div>
      </fieldset>

      {/* 元信息条 */}
      {(metaLeft || metaRight) ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-5 gap-y-2 px-3">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">{metaLeft}</div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">{metaRight}</div>
        </div>
      ) : null}

      {/* 内容区：编辑器 + 素材面板 */}
      <div data-publish-region className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {children}
      </div>

      {/* 底部信息栏 */}
      {bottomBar ? (
        <div className="flex shrink-0 items-center justify-between px-4 py-1.5">
          {bottomBar}
        </div>
      ) : null}
    </div>
  )
}
