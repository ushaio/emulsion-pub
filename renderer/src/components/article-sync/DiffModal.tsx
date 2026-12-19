'use client'

import { ScrollArea } from '@/components/ui/scroll-area'
import { useMemo } from 'react'
import { ArrowLeftRight, Copy, HardDrive, Loader2, Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  diffLines,
  type ConflictItem,
  type ConflictResolution,
  type DraftWithContent,
} from '@/lib/article-sync/index'
import { buildBlockDiff, type BlockRow } from '@/lib/article-sync/render-diff'
import { stripStoryContentToPlainText } from '@/lib/content/story-rich-content'
import { moContentToMarkdown } from '@/lib/editor/mo-content'
import { renderArticleSideHtml, toPreviewPhotos } from './article-html'
import { SyncDialog } from './SyncDialog'

const ADD_TINT = 'color-mix(in srgb, #4f9d69 12%, transparent)'
const DEL_TINT = 'color-mix(in srgb, var(--destructive) 12%, transparent)'
const MUTED = 'var(--muted-foreground)'

/**
 * 「云端 vs 本地」差异弹窗（R2）。
 *
 * 比的是**渲染后的样子**而不是源码：两侧各自用发布/预览同一套渲染器渲染成 HTML
 * （Milkdown 走 `MilkdownContent`、TipTap 走 `sanitizeLegacyHtml`），再按顶层区块
 * 对齐成一左一右两列（见 render-diff.ts）。左列本地、右列云端，成对的差异同一行并排，
 * 只在一侧存在的区块对面留空。
 *
 * 这样「预览里看到的段落、图片卡、图注」就是 diff 里比较的单位，源码层面的换行、
 * markdown 指令、样式类名差异不会冒出来干扰判断。
 *
 * 裁决也可以就地下：调用方传 `onResolve` 时底部出现「保留本地 / 采用云端 / 另存为副本」，
 * 看完差异直接拍板，不必关掉弹窗再回冲突面板找同一条。
 */
export function DiffModal({
  isOpen,
  conflict,
  onClose,
  t,
  onResolve,
  onContinueEditing,
  resolving = false,
}: {
  isOpen: boolean
  conflict: ConflictItem | null
  onClose: () => void
  t: (key: string) => string
  /** 就地裁决：传了才在底部出现动作按钮，省掉「关掉 diff 再回面板点按钮」。 */
  onResolve?: (resolution: ConflictResolution) => void
  /** 「继续编辑」：以本地为准并直接打开文章（冲突当场消除）。 */
  onContinueEditing?: () => void
  /** 裁决请求进行中：按钮置灰并显示 spinner，避免重复提交。 */
  resolving?: boolean
}) {
  const view = useMemo(() => {
    if (!isOpen || !conflict) return null

    const draft = conflict.local as DraftWithContent
    const photos = toPreviewPhotos(conflict.remote.photos)
    const localHtml = renderArticleSideHtml(
      { editorType: draft.editorType, tiptapContent: draft.tiptapContent, milkContent: draft.milkContent, moContent: draft.moContent },
      photos,
    )
    const remoteHtml = renderArticleSideHtml(
      {
        editorType: conflict.remote.editorType,
        tiptapContent: conflict.remote.tiptapContent,
        milkContent: conflict.remote.milkContent,
      },
      photos,
    )

    const blockDiff = buildBlockDiff(localHtml, remoteHtml)
    const localSource = (draft.editorType === 'mo-editor' ? moContentToMarkdown(draft.moContent) : '') || draft.milkContent || draft.tiptapContent || ''
    const remoteSource = conflict.remote.tiptapContent || conflict.remote.milkContent || ''

    // 渲染不出区块（内容都是空标签之类）时不至于弹一个空白框：退回按行对比源码。
    if (blockDiff.rows.length === 0 && (localSource.trim() || remoteSource.trim())) {
      return {
        mode: 'lines' as const,
        lines: diffLines(stripStoryContentToPlainText(localSource), stripStoryContentToPlainText(remoteSource)),
        localTitle: draft.title ?? '',
        remoteTitle: conflict.remote.title ?? '',
      }
    }

    return {
      mode: 'blocks' as const,
      rows: blockDiff.rows,
      localTitle: draft.title ?? '',
      remoteTitle: conflict.remote.title ?? '',
    }
  }, [isOpen, conflict])

  const cellStyle = (side: 'left' | 'right', type: BlockRow['type']) => {
    const changed = type === 'modify' || (side === 'left' ? type === 'del' : type === 'add')
    if (changed) {
      return { backgroundColor: side === 'left' ? DEL_TINT : ADD_TINT, color: 'var(--foreground)' }
    }
    return { color: MUTED }
  }

  const renderCell = (side: 'left' | 'right', block: BlockRow['left'], type: BlockRow['type']) => {
    if (!block) {
      return (
        <div className="rounded px-2 py-1 text-[11px] italic" style={{ color: MUTED }}>
          {t('admin.articleSync.diff_cell_empty')}
        </div>
      )
    }
    return (
      <div
        className="story-rich-content--article rounded px-2 py-1"
        style={cellStyle(side, type)}
        dangerouslySetInnerHTML={{ __html: block.html }}
      />
    )
  }

  const titleChanged = view ? view.localTitle !== view.remoteTitle : false

  return (
    <SyncDialog
      isOpen={isOpen && !!conflict}
      title={t('admin.articleSync.diff_title')}
      onClose={onClose}
      closeLabel={t('common.close')}
      maxWidth="max-w-4xl"
      footer={
        onResolve || onContinueEditing ? (
          <div className="flex w-full flex-wrap items-center gap-2">
            <span className="mr-auto flex items-center gap-1.5 text-[11px]" style={{ color: MUTED }}>
              {resolving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {conflict ? (
                <span
                  className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
                  style={{ backgroundColor: 'var(--muted)', color: 'var(--foreground)' }}
                >
                  {conflict.target === 'mo' ? t('admin.articleSync.target_mo') : t('admin.articleSync.target_site')}
                </span>
              ) : null}
              {t('admin.articleSync.diff_action_hint')}
            </span>
            {onContinueEditing ? (
              <Button
                onClick={onContinueEditing}
                disabled={resolving}
                variant="default"
                size="none"
                className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs"
                title={t('admin.articleSync.continue_editing_hint')}
              >
                <Pencil className="h-3.5 w-3.5" />
                {t('admin.articleSync.continue_editing')}
              </Button>
            ) : null}
            {onResolve ? (
              <>
                <Button
                  onClick={() => onResolve('keepLocal')}
                  disabled={resolving}
                  variant="outline"
                  size="none"
                  className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs"
                  title={t('admin.articleSync.keep_local_hint')}
                >
                  <HardDrive className="h-3.5 w-3.5" />
                  {t('admin.articleSync.keep_local')}
                </Button>
                <Button
                  onClick={() => onResolve('takeRemote')}
                  disabled={resolving}
                  variant="outline"
                  size="none"
                  className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs"
                  title={t('admin.articleSync.take_remote_hint')}
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                  {t('admin.articleSync.take_remote')}
                </Button>
                <Button
                  onClick={() => onResolve('saveAsCopy')}
                  disabled={resolving}
                  variant="outline"
                  size="none"
                  className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs"
                  title={t('admin.articleSync.save_as_copy_hint')}
                >
                  <Copy className="h-3.5 w-3.5" />
                  {t('admin.articleSync.save_as_copy')}
                </Button>
              </>
            ) : null}
          </div>
        ) : undefined
      }
    >
      <div className="flex flex-wrap items-center gap-4 text-[10px] font-bold uppercase tracking-widest">
        <span style={{ color: 'var(--destructive)' }}>− {t('admin.articleSync.diff_local')}</span>
        <span style={{ color: '#4f9d69' }}>+ {t('admin.articleSync.diff_remote')}</span>
        <span style={{ color: MUTED }}>= {t('admin.articleSync.diff_unchanged')}</span>
        {view?.mode === 'lines' ? <span style={{ color: MUTED }}>{t('admin.articleSync.diff_source_fallback')}</span> : null}
      </div>

      <div
        className="mt-3 rounded-md border"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
      >
        <ScrollArea className="max-h-[55vh]" contentClassName="space-y-2 p-3" orientation="both">
          {view ? (
            <>
              <div className="grid grid-cols-2 gap-2 border-b pb-2" style={{ borderColor: 'var(--border)' }}>
                <div
                  className="truncate rounded px-2 py-1 text-xs font-semibold"
                  style={titleChanged ? { backgroundColor: DEL_TINT } : { color: MUTED }}
                  title={view.localTitle}
                >
                  {view.localTitle || t('admin.articleSync.diff_cell_empty')}
                </div>
                <div
                  className="truncate rounded px-2 py-1 text-xs font-semibold"
                  style={titleChanged ? { backgroundColor: ADD_TINT } : { color: MUTED }}
                  title={view.remoteTitle}
                >
                  {view.remoteTitle || t('admin.articleSync.diff_cell_empty')}
                </div>
              </div>

              {view.mode === 'lines'
                ? view.lines.map((line, index) => (
                    <div
                      key={index}
                      className="whitespace-pre-wrap break-words rounded px-2 py-0.5 font-mono text-[11px] leading-5"
                      style={
                        line.type === 'add'
                          ? { backgroundColor: ADD_TINT }
                          : line.type === 'del'
                            ? { backgroundColor: DEL_TINT }
                            : { color: MUTED }
                      }
                    >
                      {line.type === 'add' ? '+ ' : line.type === 'del' ? '- ' : '  '}
                      {line.text || ' '}
                    </div>
                  ))
                : view.rows.map((row, index) => (
                    <div key={index} className="grid grid-cols-2 gap-2">
                      {renderCell('left', row.left, row.type)}
                      {renderCell('right', row.right, row.type)}
                    </div>
                  ))}

              {view.mode === 'blocks' && view.rows.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs" style={{ color: MUTED }}>
                  {t('admin.articleSync.diff_both_empty')}
                </p>
              ) : null}
            </>
          ) : null}
        </ScrollArea>
      </div>
    </SyncDialog>
  )
}
