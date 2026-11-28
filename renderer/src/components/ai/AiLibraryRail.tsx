'use client'

import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Copy, Crosshair, Download, Ellipsis, ImageOff, Loader2, PanelRightClose, Pin, PinOff, Plus, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { DeleteEditorAiLibraryItem, GetEditorAiLibraryItems, PinEditorAiLibraryItem, RenameEditorAiLibraryItem } from '@/../bindings/mo-gallery-desktop/app'
import type { AiLibraryItemDTO } from '@/types/service-models'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { copyMessageImageToClipboard, downloadMessageImageToLocal } from '@/lib/ai-assistant/chat/images'
import { useStableHandlers } from '@/hooks/useStableHandlers'
import './ai-workspace.css'

/**
 * 暂存区：对话里产生的图片（后端在消息落定时自动收）与用户手挑 / 剪藏的素材都汇到这里，
 * 按工作区筛、按类型分两段摆。
 *
 * 它叫「暂存区」而不是「资源库」：这里收的是**这段时间在用**的素材，不是整理过的资料库
 * （真正的资源库在左栏）。原先面板底部还钉着一块同名的「暂存区」，是另一套
 * （对话里勾选照片 → 手动收进来）的临时清单；两处做同一件事，已经合并到这里，那块删掉了。
 *
 * 「手挑的照片」与「对话产物」在同一条 `AiLibraryItem` 表里，靠 `source` 区分：
 * `auto` 是对话生成后被自动收的，`manual` 是用户在对话里勾选点「加入暂存区」收的。
 * 前者只有复制 / 下载 / 置顶 / 移出，后者多一个「用这张继续」（挂进附件接着说话）——
 * 那正是用户挑它的理由。分开渲染是为了这个动作，不是两套数据。
 *
 * 与左栏是一对：宽度、底色、可折叠都对齐左栏，只是落在右边；筛选条那三档里 '' 是全部，
 * 另外两档用的就是左栏工作区的 id（library / article）。
 *
 * 收起入口只有一个：对话区顶栏那颗图标。面板标题行里那颗只留给窄窗口——
 * 那时面板是盖在对话区上的浮层，正好把那颗图标压在底下，不给一条出路就关不掉了。
 */
const LIBRARY_FILTERS: { value: string; label: string }[] = [
  { value: '', label: 'all' },
  { value: 'library', label: 'library' },
  { value: 'article', label: 'article' },
]

function AiLibraryTitle({ title, onSave, t }: {
  title: string
  onSave: (title: string) => Promise<void>
  t: (key: string) => string
}) {
  const [draft, setDraft] = useState(title)
  const [phase, setPhase] = useState<'idle' | 'editing' | 'saving'>('idle')
  const phaseRef = useRef(phase)
  const setEditPhase = (next: typeof phase) => {
    phaseRef.current = next
    setPhase(next)
  }
  const startEditing = () => {
    if (phaseRef.current !== 'idle') return
    setDraft(title)
    setEditPhase('editing')
  }
  const save = async () => {
    if (phaseRef.current !== 'editing') return
    const nextTitle = draft.trim().replace(/\s+/g, ' ')
    if (!nextTitle || [...nextTitle].length > 120) {
      toast.error(t('admin.ai_library_title_invalid'))
      return
    }
    if (nextTitle === title) {
      setEditPhase('idle')
      return
    }
    setEditPhase('saving')
    try {
      await onSave(nextTitle)
      setEditPhase('idle')
    } catch (error) {
      setEditPhase('editing')
      toast.error(error instanceof Error ? error.message : t('admin.ai_library_rename_failed'))
    }
  }

  return (
    <Textarea
      className="ai-library-card__title"
      rows={1}
      value={phase === 'idle' ? title : draft}
      readOnly={phase !== 'editing'}
      aria-label={t('admin.ai_library_edit_title')}
      aria-busy={phase === 'saving'}
      title={t('admin.ai_library_edit_title_hint')}
      spellCheck={false}
      onDoubleClick={startEditing}
      onChange={event => setDraft(event.target.value)}
      onBlur={() => void save()}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (phaseRef.current === 'idle' && (event.key === 'Enter' || event.key === 'F2')) {
          event.preventDefault()
          startEditing()
        } else if (phaseRef.current === 'editing' && event.key === 'Escape') {
          event.preventDefault()
          setEditPhase('idle')
        } else if (phaseRef.current === 'editing' && event.key === 'Enter') {
          event.preventDefault()
          void save()
        }
      }}
    />
  )
}

export function AiLibraryRail({
  scopeId,
  workspace,
  refreshKey = 0,
  onUseStaged,
  onLocate,
  t,
  onClose,
}: {
  scopeId: string
  /** 左栏当前所在的工作区；面板默认跟着它走（用户手动切过之后，左栏再变仍会复位到它）。 */
  workspace: string
  /**
   * 每完成一轮对话加一：图片是后端在消息落定时收进来的，得让面板重新取一遍。
   * 加入 / 移出暂存区也走它，好让用户手挑的照片立刻出现在「图片」段最前面。
   */
  refreshKey?: number
  /**
   * 点手挑进来的那张：等同瓦片上的「用这张继续」，挂进附件区接着说话。
   * 只传地址 —— 这一条已经落库，宿主不需要知道它来自哪个库的哪张照片。
   */
  onUseStaged?: (url: string) => void
  /**
   * 「定位到出处」：回它被剪 / 被收进来的那条对话，滚到那一轮，并把这轮里被剪的那段字闪一下。
   * 返回 false 表示定位失败（多半是那条对话已经删了）——面板据此把这颗按钮收掉，
   * 免得留着一颗点了没反应的图标。`messageId` 可能为空（老素材只有对话、没有具体消息），
   * 那时只切对话，宿主仍返回 true。
   */
  onLocate?: (item: AiLibraryItemDTO) => boolean | Promise<boolean>
  t: (key: string) => string
  /** 收起面板。窄窗口下浮层会盖住顶栏那颗开关，只有这时才用得上它。 */
  onClose: () => void
}) {
  const [filter, setFilter] = useState(workspace || '')
  const [items, setItems] = useState<AiLibraryItemDTO[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  /** 定位失败过的素材（来源对话已删）：这颗图标收掉，不再给用户第二次点空。 */
  const [unlocatableIds, setUnlocatableIds] = useState<Set<string>>(() => new Set())
  const loadedQueryRef = useRef<{ scopeId: string; filter: string } | null>(null)
  const loadSequenceRef = useRef(0)
  const { onLoadError } = useStableHandlers({
    onLoadError: (error: unknown) => {
      toast.error(error instanceof Error ? error.message : t('admin.ai_library_load_failed'))
    },
  })

  useEffect(() => {
    setFilter(workspace || '')
  }, [workspace])

  const load = useCallback(async () => {
    const sequence = ++loadSequenceRef.current
    const loadedQuery = loadedQueryRef.current
    setLoading(loadedQuery?.scopeId !== scopeId || loadedQuery.filter !== filter)
    try {
      const rows = await GetEditorAiLibraryItems(scopeId, filter, '', 0, 200)
      // 分区切过去时补一次「没写分区」的条目：对话生成的图（后端按对话的工作区落库，
      // 而对话现在不归属工作区，写的是空串）和早先剪藏的文本同理，它们各自该出现在
      // 「资源库」「文章」里 —— 切到对应分区却看不见自己的东西才是怪事。按 id 去重后并进来。
      let merged = rows
      if (filter === 'library' || filter === 'article') {
        const ungrouped = await GetEditorAiLibraryItems(scopeId, '', '', 0, 200)
        const ids = new Set(rows.map(row => row.id))
        merged = [
          ...rows,
          ...ungrouped.filter(row => !ids.has(row.id) && (
            (filter === 'library' && row.kind === 'image') ||
            (filter === 'article' && row.kind !== 'image' && Boolean(row.text))
          )),
        ]
      }
      if (sequence !== loadSequenceRef.current) return
      loadedQueryRef.current = { scopeId, filter }
      setItems(merged)
    } catch (error) {
      if (sequence === loadSequenceRef.current) onLoadError(error)
    } finally {
      if (sequence === loadSequenceRef.current) setLoading(false)
    }
  }, [scopeId, filter, onLoadError])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  // 「手挑的照片」排在对话产物前面：它们比生成图更「接下来就要用」。两者都在同一次查询
  // 里回来，靠 source 分开——后端在消息落定时自动收的标 auto，用户勾选「加入暂存区」的标 manual。
  const staged = useMemo(() => items.filter(item => item.kind === 'image' && item.source === 'manual' && item.url), [items])
  const images = useMemo(() => items.filter(item => item.kind === 'image' && item.source !== 'manual' && item.url), [items])
  const texts = useMemo(() => items.filter(item => item.kind !== 'image' && item.text), [items])
  const totalCount = items.length

  const removeItem = async (item: AiLibraryItemDTO) => {
    setBusyId(item.id)
    try {
      await DeleteEditorAiLibraryItem(item.id)
      setItems(previous => previous.filter(row => row.id !== item.id))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('admin.ai_library_load_failed'))
    } finally {
      setBusyId(null)
    }
  }

  // 置顶会改变排序，交给后端重排一遍；本地只先按 returned 的那条改状态。
  const togglePin = async (item: AiLibraryItemDTO) => {
    setBusyId(item.id)
    try {
      const updated = await PinEditorAiLibraryItem(item.id, !item.pinned)
      if (updated) {
        setItems(previous => [...previous].sort((left, right) => {
          if (left.id === item.id) return updated.pinned ? -1 : 1
          if (right.id === item.id) return updated.pinned ? 1 : -1
          return 0
        }).map(row => (row.id === item.id ? updated : row)))
      } else {
        await load()
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('admin.ai_library_load_failed'))
    } finally {
      setBusyId(null)
    }
  }

  const copyText = async (item: AiLibraryItemDTO) => {
    try {
      await navigator.clipboard.writeText(item.text || '')
      toast.success(t('admin.ai_copied'))
    } catch {
      toast.error(t('admin.ai_library_copy_failed'))
    }
  }

  /** 这颗「定位到出处」还给不给点：宿主提供了能力、这条素材有对话归属、且没失败过。 */
  const canLocate = (item: AiLibraryItemDTO) => Boolean(onLocate && item.conversationId && !unlocatableIds.has(item.id))

  const runLocate = async (item: AiLibraryItemDTO) => {
    if (!onLocate) return
    const located = await onLocate(item)
    // 失败多半是对话被删了：宿主已经提示过，这里只负责把这颗按钮收掉。
    if (!located) setUnlocatableIds(previous => (previous.has(item.id) ? previous : new Set(previous).add(item.id)))
  }

  const renderActions = (item: AiLibraryItemDTO) => (
    <footer className="ai-library-item__actions">
      {item.kind === 'image' && item.url ? (
        <>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('admin.ai_copy_image')} title={t('admin.ai_copy_image')} onClick={() => void copyMessageImageToClipboard(item.url || '', t)}>
            <Copy aria-hidden="true" />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('admin.ai_download_to_local')} title={t('admin.ai_download_to_local')} onClick={() => void downloadMessageImageToLocal(item.url || '', t)}>
            <Download aria-hidden="true" />
          </Button>
        </>
      ) : (
        <>
          {/* 定位回原文：这条文本是从哪一轮回复里剪下来的，点一下就得跳回去 —— 不然
              素材攒多了只剩一段话，来源无从查起。来源对话删掉之后就收掉这颗（见 runLocate）。 */}
          {canLocate(item) && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('admin.ai_library_locate')}
              title={t('admin.ai_library_locate')}
              onClick={() => void runLocate(item)}
            >
              <Crosshair aria-hidden="true" />
            </Button>
          )}
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('admin.ai_copy')} title={t('admin.ai_copy')} onClick={() => void copyText(item)}>
            <Copy aria-hidden="true" />
          </Button>
        </>
      )}
      {item.kind === 'image' && item.url ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t('admin.ai_library_more')} title={t('admin.ai_library_more')} disabled={busyId === item.id}>
              {busyId === item.id ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Ellipsis aria-hidden="true" />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={6}>
            {canLocate(item) && (
              <DropdownMenuItem onSelect={() => void runLocate(item)}>
                <Crosshair aria-hidden="true" />
                {t('admin.ai_library_locate')}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={busyId === item.id} onSelect={() => void togglePin(item)}>
              {item.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
              {item.pinned ? t('admin.ai_library_unpin') : t('admin.ai_library_pin')}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" disabled={busyId === item.id} onSelect={() => void removeItem(item)}>
              <Trash2 aria-hidden="true" />
              {t('admin.ai_library_remove')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <>
          <Button type="button" variant="ghost" size="icon-sm" aria-pressed={item.pinned} aria-label={item.pinned ? t('admin.ai_library_unpin') : t('admin.ai_library_pin')} title={item.pinned ? t('admin.ai_library_unpin') : t('admin.ai_library_pin')} disabled={busyId === item.id} onClick={() => void togglePin(item)}>
            {item.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('admin.ai_library_remove')} title={t('admin.ai_library_remove')} disabled={busyId === item.id} onClick={() => void removeItem(item)}>
            {busyId === item.id ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}
          </Button>
        </>
      )}
    </footer>
  )

  return (
    <aside className="ai-library-rail flex shrink-0 flex-col overflow-hidden border-l">
      <div className="ai-library-header">
        <span className="ai-library-header__title">{t('admin.ai_library')}</span>
        {totalCount > 0 && <span className="ai-library-header__count">{totalCount}</span>}
        {/* xl 以上面板是静态一栏，收起走对话区顶栏那颗图标；窄窗口下它是浮层，才需要这一颗。 */}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="ml-auto xl:hidden"
          aria-label={t('admin.ai_library')}
          title={t('admin.ai_library')}
          onClick={onClose}
        >
          <PanelRightClose size={15} className="size-[15px]" aria-hidden="true" />
        </Button>
      </div>

      <div className="ai-library-filters">
        {LIBRARY_FILTERS.map(option => (
          <Button
            key={option.value || 'all'}
            type="button"
            variant={filter === option.value ? 'secondary' : 'ghost'}
            className="ai-library-chip"
            aria-pressed={filter === option.value}
            onClick={() => setFilter(option.value)}
          >
            {option.label === 'all'
              ? t('admin.ai_library_all')
              : option.label === 'library'
                ? t('admin.ai_workspace_library')
                : t('admin.ai_workspace_article')}
          </Button>
        ))}
      </div>

      <ScrollArea className="min-h-0 flex-1" contentClassName="flex flex-col gap-3.5 px-3 pt-1.5 pb-4">
        {loading ? (
          <div className="ai-library-empty">
            <Loader2 className="animate-spin" size={18} aria-hidden="true" />
          </div>
        ) : totalCount === 0 ? (
          <div className="ai-library-empty">
            <ImageOff size={18} aria-hidden="true" />
            <p>{t('admin.ai_library_empty')}</p>
            <p>{t('admin.ai_library_empty_hint')}</p>
          </div>
        ) : (
          <>
            {images.length + staged.length > 0 && (
              <section>
                <h3 className="ai-library-section__title">
                  {t('admin.ai_library_images')}
                  <span className="ai-library-header__count">{images.length + staged.length}</span>
                </h3>
                <div className="ai-library-grid">
                  {/* 刚挑进来的排在最前：它们比对话产物更「接下来就要用」。 */}
                  {staged.map(item => (
                    <article key={item.id} className="ai-library-tile ai-library-tile--staged">
                      <Button
                        type="button"
                        variant="unstyled"
                        size="none"
                        className="ai-library-tile__image ai-library-tile__staged-thumb"
                        title={onUseStaged ? t('admin.ai_staging_use') : item.title}
                        aria-label={onUseStaged ? t('admin.ai_staging_use') : item.title}
                        onClick={() => onUseStaged?.(item.url || '')}
                      >
                        <img src={item.url} alt={item.title || ''} loading="lazy" />
                      </Button>
                      <h4 className="ai-library-tile__title" title={item.title}>{item.title}</h4>
                      <footer className="ai-library-item__actions">
                        {onUseStaged && (
                          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('admin.ai_staging_use')} title={t('admin.ai_staging_use')} onClick={() => onUseStaged(item.url || '')}>
                            <Plus aria-hidden="true" />
                          </Button>
                        )}
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={t('admin.ai_staging_remove')} title={t('admin.ai_staging_remove')} disabled={busyId === item.id} onClick={() => void removeItem(item)}>
                          {busyId === item.id ? <Loader2 className="animate-spin" aria-hidden="true" /> : <X aria-hidden="true" />}
                        </Button>
                      </footer>
                    </article>
                  ))}
                  {images.map(item => (
                    <article key={item.id} className="ai-library-tile">
                      <img className="ai-library-tile__image" src={item.url} alt={item.title || ''} loading="lazy" />
                      {item.pinned && (
                        <span className="ai-library-card__pin ai-library-tile__pin" role="img" aria-label={t('admin.ai_library_pinned')}>
                          <Pin className="size-3" aria-hidden="true" />
                        </span>
                      )}
                      {item.title && <h4 className="ai-library-tile__title" title={item.title}>{item.title}</h4>}
                      {renderActions(item)}
                    </article>
                  ))}
                </div>
              </section>
            )}

            {texts.length > 0 && (
              <section>
                <h3 className="ai-library-section__title">
                  {t('admin.ai_library_texts')}
                  <span className="ai-library-header__count">{texts.length}</span>
                </h3>
                <div className="ai-library-notes">
                  {texts.map(item => (
                    <article key={item.id} className="ai-library-card">
                      {item.pinned && (
                        <span className="ai-library-card__pin" aria-hidden="true">
                          <Pin className="size-3" />
                        </span>
                      )}
                      {item.title && (
                        <AiLibraryTitle
                          title={item.title}
                          t={t}
                          onSave={async title => {
                            const savedTitle = await RenameEditorAiLibraryItem(item.id, title)
                            setItems(previous => previous.map(row => row.id === item.id ? { ...row, title: savedTitle } : row))
                          }}
                        />
                      )}
                      <p className="ai-library-card__text">{item.text}</p>
                      {renderActions(item)}
                    </article>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </ScrollArea>
    </aside>
  )
}
