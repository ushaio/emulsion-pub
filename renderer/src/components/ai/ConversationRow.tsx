import { Check, Copy, Ellipsis, Loader2, Pencil, Sparkles, Trash2 } from 'lucide-react'
import { useRef } from 'react'
import { motion } from 'motion/react'
import { toast } from 'sonner'

import type { EditorAiConversationDto } from '@/lib/api/types'
import { formatConversationDate } from '@/lib/ai-assistant/chat/utils'
import { useRiseIn } from '@/lib/ui/motion-presets'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/ContextMenu'
import { useLanguage } from '@/contexts/LanguageContext'
import './ai-workspace.css'

/**
 * 左栏里的一行对话。
 *
 * 左栏有两种排法 —— 悬浮球/设计助手的平铺列表，和 AI 对话页的同一条扁平列表 ——
 * 行本身的行为只有这一份：生成标题、改名、删除、键盘可达全在这里，排法只决定它被放进哪个容器。
 *
 * 菜单删除需要两次点击：第一次变成确认态（`deleteArmed`，行描边同时转成
 * destructive），再点一次才真删；期间点别处 / 切换会话 / 超时都会自动撤回，不需要额外交互。
 *
 * 回复中的禁用是「按会话」的：`replying` 只锁这条会话名下的操作（生成标题 / 改名 / 删除），
 * 切换、新建、加载更多、以及别的会话的操作都不受影响。
 *
 * 右键菜单（与「…」下拉同一套操作）额外提供「复制 Session ID」：复制的是
 * `AiConversation.id`——本地 `editor-ai.db` 的主键，带着它查 `AiConversation`（id）与
 * `AiMessage`（conversationId）即可还原原始会话内容。
 */
export interface ConversationRowProps {
  conversation: EditorAiConversationDto
  active: boolean
  /** 宿主整体不可交互（zine 直改任务在跑等）：连切换一起锁掉。 */
  busy: boolean
  /** 这条会话正在等 AI 回复：只锁它自己的操作，切换照常。 */
  replying: boolean
  deleting: boolean
  /** 删除已武装：图标换成确认态，再点一次才真正删除。 */
  deleteArmed: boolean
  renaming: boolean
  titleDraft: string
  /** 生成标题中、或别的行正在删除时，改名按钮要按不动。 */
  renameDisabled: boolean
  generatingTitle: boolean
  generateTitleDisabled: boolean
  deleteDisabled: boolean
  t: (key: string) => string
  onSwitch: () => void
  onStartRename: () => void
  onCommitTitle: () => void
  onTitleDraftChange: (value: string) => void
  onCancelRename: () => void
  onDeleteClick: () => void
  onGenerateTitle: () => void
}

export function ConversationRow({
  conversation,
  active,
  busy,
  replying,
  deleting,
  deleteArmed,
  renaming,
  titleDraft,
  renameDisabled,
  generatingTitle,
  generateTitleDisabled,
  deleteDisabled,
  t,
  onSwitch,
  onStartRename,
  onCommitTitle,
  onTitleDraftChange,
  onCancelRename,
  onDeleteClick,
  onGenerateTitle,
}: ConversationRowProps) {
  const { locale } = useLanguage()
  const renameAfterClose = useRef(false)
  // 会话行首次出现时淡入 + 上移 4px（原 CSS 的 ai-workspace-enter，220ms）。
  const rise = useRiseIn(0.22)
  const deleteLabel = deleteArmed ? t('admin.ai_delete_confirm_again') : t('common.delete')

  /** 复制会话在本地数据库 `editor-ai.db` 里的主键（Session ID），用于追溯原始会话内容。 */
  const copySessionId = async () => {
    try {
      await navigator.clipboard.writeText(conversation.id)
      toast.success(t('admin.ai_session_id_copied'))
    } catch {
      toast.error(t('admin.ai_session_id_copy_failed'))
    }
  }

  const handleRenameSelect = () => {
    renameAfterClose.current = true
  }

  const restoreRenameFocus = (event: Event) => {
    if (!renameAfterClose.current) return
    event.preventDefault()
    renameAfterClose.current = false
    onStartRename()
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <motion.div
          role="button"
          tabIndex={busy ? -1 : 0}
          aria-disabled={busy}
          aria-current={active ? 'true' : undefined}
          data-active={active}
          data-delete-pending={deleteArmed}
          onKeyDown={event => {
            if (busy || event.target !== event.currentTarget || event.nativeEvent.isComposing) return
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onSwitch()
            }
          }}
          onClick={() => { if (!busy) onSwitch() }}
          className="ai-conversation-item"
          {...rise}
        >
          <div className="ai-conversation-item__content">
            {renaming ? (
              <Input
                autoFocus
                value={titleDraft}
                onChange={event => onTitleDraftChange(event.target.value)}
                onFocus={event => event.currentTarget.select()}
                onClick={event => event.stopPropagation()}
                onPointerDown={event => event.stopPropagation()}
                onBlur={() => void onCommitTitle()}
                onKeyDown={event => {
                  event.stopPropagation()
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    event.currentTarget.blur()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    onCancelRename()
                  }
                }}
                maxLength={200}
                className="ai-conversation-rename"
                aria-label={t('admin.ai_rename_conversation')}
              />
            ) : (
              <>
                <div className="ai-conversation-item__title" title={`${conversation.title || t('admin.ai_new_chat')}\n${formatConversationDate(conversation.updatedAt)}`}>
                  {conversation.title || t('admin.ai_new_chat')}
                </div>
              </>
            )}
          </div>

          <div className="ai-conversation-actions">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="icon-sm" disabled={busy || replying || deleting}
                  onClick={event => event.stopPropagation()}
                  className="ai-conversation-icon-button" aria-label={locale === 'zh' ? '会话操作' : 'Conversation actions'}>
                  {deleting || generatingTitle ? <Loader2 className="animate-spin" /> : <Ellipsis />}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="right" className="min-w-40" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
                onCloseAutoFocus={restoreRenameFocus}>
                <DropdownMenuItem disabled={generateTitleDisabled} onSelect={onGenerateTitle}>
                  {generatingTitle ? <Loader2 className="animate-spin" /> : <Sparkles />}{t('admin.ai_generate_title')}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={renameDisabled} onSelect={handleRenameSelect}>
                  <Pencil />{t('admin.ai_rename_conversation')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void copySessionId()}>
                  <Copy />{t('admin.ai_copy_session_id')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" disabled={deleteDisabled} onSelect={event => {
                  event.preventDefault()
                  onDeleteClick()
                }}>
                  {deleting ? <Loader2 className="animate-spin" /> : deleteArmed ? <Check /> : <Trash2 />}{deleteLabel}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </motion.div>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-44" onCloseAutoFocus={restoreRenameFocus}>
        <ContextMenuItem disabled={generateTitleDisabled} onSelect={onGenerateTitle}>
          {generatingTitle ? <Loader2 className="animate-spin" /> : <Sparkles />}{t('admin.ai_generate_title')}
        </ContextMenuItem>
        <ContextMenuItem disabled={renameDisabled} onSelect={handleRenameSelect}>
          <Pencil />{t('admin.ai_rename_conversation')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void copySessionId()}>
          <Copy />{t('admin.ai_copy_session_id')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" disabled={deleteDisabled} onSelect={event => {
          event.preventDefault()
          onDeleteClick()
        }}>
          {deleting ? <Loader2 className="animate-spin" /> : deleteArmed ? <Check /> : <Trash2 />}{deleteLabel}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}