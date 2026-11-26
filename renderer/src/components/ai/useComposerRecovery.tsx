import { RotateCcw } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { useLanguage } from '@/contexts/LanguageContext'
import { Button } from '@/components/ui/button'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

/** UI-only, bounded failed-send snapshots. Never persists messages or base64 preferences. */
export function useComposerRecovery<T extends { input: string }>(options: {
  conversationKey: string | null
  readDraft: () => T
  restoreDraft: (draft: T) => void
  isEmpty: (draft: T) => boolean
  blocked: boolean
}) {
  const { locale } = useLanguage()
  const text = (zh: string, en: string) => locale === 'zh' ? zh : en
  const latest = useRef(options)
  latest.current = options
  const [snapshots, setSnapshots] = useState(new Map<string | null, T>())
  const snapshotsRef = useRef(snapshots)
  snapshotsRef.current = snapshots
  const [confirmKey, setConfirmKey] = useState<{ key: string | null } | null>(null)

  const restore = (key: string | null, confirmed = false) => {
    const current = latest.current
    const snapshot = snapshotsRef.current.get(key)
    if (!snapshot || current.blocked) return
    if (current.conversationKey !== key) {
      toast.info(text('请回到原对话恢复草稿', 'Return to the original conversation to restore this draft'))
      return
    }
    if (!confirmed && !current.isEmpty(current.readDraft())) {
      setConfirmKey({ key })
      return
    }
    current.restoreDraft(snapshot)
    setSnapshots(previous => {
      const next = new Map(previous)
      next.delete(key)
      snapshotsRef.current = next
      return next
    })
    setConfirmKey(null)
  }

  const fail = (key: string | null, snapshot: T, message: string) => {
    const next = new Map(snapshotsRef.current)
    next.delete(key)
    next.set(key, snapshot)
    while (next.size > 4) next.delete(next.keys().next().value!)
    snapshotsRef.current = next
    setSnapshots(next)
    const current = latest.current
    if (current.conversationKey === key && current.isEmpty(current.readDraft())) {
      // Restoring an empty draft is safe even while the failing request settles.
      current.restoreDraft(snapshot)
      next.delete(key)
      setSnapshots(new Map(next))
      toast.error(message)
    } else {
      toast.error(message, { action: { label: text('恢复草稿', 'Restore draft'), onClick: () => restore(key) } })
    }
  }

  const recovery = <>
    {snapshots.has(options.conversationKey) && <Button type="button" variant="ghost" size="sm" disabled={options.blocked}
      onClick={() => restore(options.conversationKey)} className="text-ui-sm">
      {text('恢复上次发送的草稿', 'Restore the last failed draft')}
    </Button>}
    <AlertDialog open={confirmKey !== null} onOpenChange={open => { if (!open) setConfirmKey(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader icon={RotateCcw}>
          <AlertDialogTitle>{text('替换当前草稿？', 'Replace the current draft?')}</AlertDialogTitle>
          <AlertDialogDescription>{text('恢复上次发送的内容会替换你现在正在编辑的草稿，不会自动发送。', 'Restoring the failed message replaces the draft you are editing. Nothing will be sent automatically.')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{text('取消', 'Cancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={options.blocked || confirmKey?.key !== options.conversationKey}
            onClick={() => { if (confirmKey) restore(confirmKey.key, true) }}>{text('替换草稿', 'Replace draft')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
  return { fail, recovery }
}
