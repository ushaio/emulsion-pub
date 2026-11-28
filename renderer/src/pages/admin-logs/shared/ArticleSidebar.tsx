import type { ReactNode } from 'react'
import { FileText, HardDrive, History, Kanban } from 'lucide-react'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { WritingTimelineView } from '../timeline/WritingTimelineView'
import type { WritingTimelineDocument } from '../timeline/writing-timeline'
import '../drafts/draft-sidebar.css'

export function ArticleSidebar({ view, onViewChange, children, documents, loading, selectedDraftId, onOpenArticle, onRefresh, boardActive, onOpenBoard, onOpenStorageSettings, footer, t }: {
  view: 'articles' | 'timeline'
  onViewChange: (view: 'articles' | 'timeline') => void
  children: ReactNode
  documents: WritingTimelineDocument[]
  loading: boolean
  selectedDraftId: string | null
  onOpenArticle: (key: string) => void
  onRefresh: () => void
  boardActive: boolean
  onOpenBoard: () => void
  onOpenStorageSettings: () => void
  footer: ReactNode
  t: (key: string) => string
}) {
  return <div className="article-sidebar flex min-h-0 flex-1 flex-col overflow-hidden">
    <div className="shrink-0 px-3 pb-1 pt-3">
      <SegmentedTabs
        value={view}
        onChange={onViewChange}
        size="sm"
        semantic="radio"
        ariaLabel={t('admin.writing_timeline.view')}
        options={[
          { value: 'articles' as const, icon: FileText, label: t('admin.writing_timeline.articles_view') },
          { value: 'timeline' as const, icon: History, label: t('admin.writing_timeline.timeline_view') },
        ]}
      />
    </div>
    <div hidden={view !== 'articles'} inert={view !== 'articles' ? true : undefined} className={view === 'articles' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
      {children}
    </div>
    <div hidden={view !== 'timeline'} inert={view !== 'timeline' ? true : undefined} className={view === 'timeline' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
      <WritingTimelineView documents={documents} loading={loading} selectedDraftId={boardActive ? null : selectedDraftId} onOpenArticle={onOpenArticle} onRefresh={onRefresh} t={t} />
    </div>
    <div className="shrink-0 space-y-0.5 px-2 pb-2">
      <button type="button" onClick={onOpenBoard} aria-current={boardActive ? 'page' : undefined} data-active={boardActive} className="draft-sidebar-row w-full px-2 text-left"><Kanban size={16} aria-hidden="true" />{t('admin.board')}</button>
      <button type="button" onClick={onOpenStorageSettings} className="draft-sidebar-row w-full px-2 text-left text-xs"><HardDrive size={15} aria-hidden="true" />{t('common.storage_location')}</button>
    </div>
    <div className="draft-sidebar-footer shrink-0">{footer}</div>
  </div>
}
