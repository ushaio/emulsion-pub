import { Fragment, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { EditorAiMessageDto } from '@/lib/api/types'

export function ConversationMessageList({
  messages,
  renderMessage,
  hasMoreMessages,
  loadingEarlierMessages,
  onLoadEarlier,
  loadEarlierLabel,
  footer,
  error,
}: {
  messages: readonly EditorAiMessageDto[]
  renderMessage: (message: EditorAiMessageDto) => ReactNode
  hasMoreMessages: boolean
  loadingEarlierMessages: boolean
  onLoadEarlier: () => void
  loadEarlierLabel: string
  footer?: ReactNode
  error?: string
}) {
  return (
    <div className="ai-message-list mx-auto w-full max-w-[55rem] px-3 sm:px-6 py-5">
      {hasMoreMessages && (
        <Button
          type="button"
          variant="ghost"
          disabled={loadingEarlierMessages}
          onClick={onLoadEarlier}
          className="mb-4 h-7 w-full gap-1.5 text-[11px] text-muted-foreground hover:bg-accent disabled:opacity-50"
        >
          {loadingEarlierMessages && <Loader2 className="size-3 animate-spin" />}
          {loadEarlierLabel}
        </Button>
      )}
      {messages.map(message => <Fragment key={message.id}>{renderMessage(message)}</Fragment>)}
      {footer}
      {error && <p role="alert" className="ai-message__error mt-3 text-ui-sm">{error}</p>}
    </div>
  )
}
