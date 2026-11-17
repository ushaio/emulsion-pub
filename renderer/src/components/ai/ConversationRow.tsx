import { Check, Loader2, Pencil, Trash2 } from 'lucide-react'
import { motion } from 'motion/react'

import type { EditorAiConversationDto } from '@/lib/api/types'
import { formatConversationDate } from '@/lib/ai-assistant/chat/utils'
import { useRiseIn } from '@/lib/ui/motion-presets'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import './ai-workspace.css'

/**
 * 左栏里的一行对话。
 *
 * 左栏有两种排法 —— 悬浮球/设计助手的平铺列表，和 AI 对话页的同一条扁平列表 ——
 * 行本身的行为只有这一份：改名、删除、右键菜单、键盘可达全在这里，排法只决定它被放进哪个容器。
 *
 * 删除是「两次点击」而不是弹窗：第一次点把图标换成确认态（`deleteArmed`，行描边同时转成
 * destructive），再点一次才真删；期间点别处 / 切换会话 / 超时都会自动撤回，不需要额外交互。
 *
 * 回复中的禁用是「按会话」的：`replying` 只锁这条会话名下的操作（改名 / 删除 / 右键菜单），
 * 切换、新建、加载更多、以及别的会话的操作都不受影响。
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
  deleteDisabled: boolean
  t: (key: string) => string
  onSwitch: () => void
  onStartRename: () => void
  onCommitTitle: () => void
  onTitleDraftChange: (value: string) => void
  onCancelRename: () => void
  onDeleteClick: () => void
  onMenu: (menu: { id: string; x: number; y: number }) => void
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
  deleteDisabled,
  t,
  onSwitch,
  onStartRename,
  onCommitTitle,
  onTitleDraftChange,
  onCancelRename,
  onDeleteClick,
  onMenu,
}: ConversationRowProps) {
  // 会话行首次出现时淡入 + 上移 4px（原 CSS 的 ai-workspace-enter，220ms）。
  const rise = useRiseIn(0.22)
  const deleteLabel = deleteArmed ? t('admin.ai_delete_confirm_again') : t('common.delete')
  return (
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
      onContextMenu={event => {
        event.preventDefault()
        // 菜单里只有改名 / 生成标题 —— 都是这条会话自己的操作，回复中不给用。
        if (busy || replying) return
        onMenu({
          id: conversation.id,
          x: Math.max(8, Math.min(event.clientX, window.innerWidth - 168)),
          y: Math.max(8, Math.min(event.clientY, window.innerHeight - 82)),
        })
      }}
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
            <div className="ai-conversation-item__title">
              {conversation.title || t('admin.ai_new_chat')}
            </div>
            <div className="ai-conversation-item__date">
              {formatConversationDate(conversation.updatedAt)}
            </div>
          </>
        )}
      </div>

      <div className="ai-conversation-actions">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={renameDisabled}
          onKeyDown={event => event.stopPropagation()}
          onClick={event => {
            event.stopPropagation()
            onStartRename()
          }}
          className="ai-conversation-icon-button"
          aria-label={t('admin.ai_rename_conversation')}
          title={t('admin.ai_rename_conversation')}
        >
          <Pencil aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={deleteDisabled}
          data-danger={deleteArmed}
          onKeyDown={event => event.stopPropagation()}
          onClick={event => {
            event.stopPropagation()
            onDeleteClick()
          }}
          className="ai-conversation-icon-button"
          aria-label={deleteLabel}
          title={deleteLabel}
        >
          {deleting ? (
            <Loader2 className="animate-spin" aria-hidden="true" />
          ) : deleteArmed ? (
            <Check aria-hidden="true" />
          ) : (
            <Trash2 aria-hidden="true" />
          )}
        </Button>
      </div>
    </motion.div>
  )
}
