'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Copy, Download, ImageOff, Loader2, PanelRightClose, Pin, PinOff, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { DeleteEditorAiLibraryItem, GetEditorAiLibraryItems, PinEditorAiLibraryItem } from '@/../bindings/mo-gallery-desktop/app'
import type { AiLibraryItemDTO } from '@/types/service-models'
import { Button } from '@/components/ui/button'
import { copyMessageImageToClipboard, downloadMessageImageToLocal } from '@/lib/ai-assistant/chat/images'
import './ai-workspace.css'

/**
 * AI 资源库：对话里产生的图片（后端在消息落定时自动收）与用户剪藏的文本都汇到这里，
 * 按工作区筛、按类型分两段摆。
 *
 * 与左栏是一对：宽度、底色、可折叠都对齐左栏，只是落在右边；筛选条那三档里 '' 是全部，
 * 另外两档用的就是左栏工作区的 id（library / article）。
 *
 * 收起入口只有一个：对话区顶栏那颗「AI 资源库」图标。面板标题行里那颗只留给窄窗口——
 * 那时面板是盖在对话区上的浮层，正好把那颗图标压在底下，不给一条出路就关不掉了。
 */
const LIBRARY_FILTERS: { value: string; label: string }[] = [
  { value: '', label: 'all' },
  { value: 'library', label: 'library' },
  { value: 'article', label: 'article' },
]

export function AiLibraryRail({
  scopeId,
  workspace,
  refreshKey = 0,
  t,
  onClose,
}: {
  scopeId: string
  /** 左栏当前所在的工作区；面板默认跟着它走（用户手动切过之后，左栏再变仍会复位到它）。 */
  workspace: string
  /** 每完成一轮对话加一：图片是后端在消息落定时收进来的，得让面板重新取一遍。 */
  refreshKey?: number
  t: (key: string) => string
  /** 收起面板。窄窗口下浮层会盖住顶栏那颗开关，只有这时才用得上它。 */
  onClose: () => void
}) {
  const [filter, setFilter] = useState(workspace || '')
  const [items, setItems] = useState<AiLibraryItemDTO[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => {
    setFilter(workspace || '')
  }, [workspace])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setItems(await GetEditorAiLibraryItems(scopeId, filter, '', 0, 200))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('admin.ai_library_load_failed'))
    } finally {
      setLoading(false)
    }
  }, [scopeId, filter, t])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  const images = useMemo(() => items.filter(item => item.kind === 'image' && item.url), [items])
  const texts = useMemo(() => items.filter(item => item.kind !== 'image' && item.text), [items])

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

  const renderActions = (item: AiLibraryItemDTO) => (
    <div className="ai-library-item__actions">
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
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t('admin.ai_copied')} title={t('admin.ai_copied')} onClick={() => void copyText(item)}>
          <Copy aria-hidden="true" />
        </Button>
      )}
      <Button type="button" variant="ghost" size="icon-sm" aria-label={item.pinned ? t('admin.ai_library_unpin') : t('admin.ai_library_pin')} title={item.pinned ? t('admin.ai_library_unpin') : t('admin.ai_library_pin')} disabled={busyId === item.id} onClick={() => void togglePin(item)}>
        {item.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
      </Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={t('admin.ai_library_remove')} title={t('admin.ai_library_remove')} disabled={busyId === item.id} onClick={() => void removeItem(item)}>
        {busyId === item.id ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}
      </Button>
    </div>
  )

  return (
    <aside className="ai-library-rail flex shrink-0 flex-col overflow-hidden border-l">
      <div className="ai-library-header">
        <span className="ai-library-header__title">{t('admin.ai_library')}</span>
        {items.length > 0 && <span className="ai-library-header__count">{items.length}</span>}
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

      <div className="custom-scrollbar ai-library-body">
        {loading ? (
          <div className="ai-library-empty">
            <Loader2 className="animate-spin" size={18} aria-hidden="true" />
          </div>
        ) : items.length === 0 ? (
          <div className="ai-library-empty">
            <ImageOff size={18} aria-hidden="true" />
            <p>{t('admin.ai_library_empty')}</p>
            <p>{t('admin.ai_library_empty_hint')}</p>
          </div>
        ) : (
          <>
            {images.length > 0 && (
              <section>
                <h3 className="ai-library-section__title">
                  {t('admin.ai_library_images')}
                  <span className="ai-library-header__count">{images.length}</span>
                </h3>
                <div className="ai-library-grid">
                  {images.map(item => (
                    <div key={item.id} className="ai-library-tile">
                      <div className="ai-library-tile__image" title={item.title || ''}>
                        <img src={item.url} alt={item.title || ''} loading="lazy" />
                      </div>
                      {renderActions(item)}
                    </div>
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
                <div className="flex flex-col gap-2">
                  {texts.map(item => (
                    <article key={item.id} className="ai-library-card">
                      {item.title && <div className="ai-library-card__title">{item.title}</div>}
                      <p className="ai-library-card__text">{item.text}</p>
                      {renderActions(item)}
                    </article>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </aside>
  )
}