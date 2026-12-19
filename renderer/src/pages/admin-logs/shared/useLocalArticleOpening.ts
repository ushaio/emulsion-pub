import { useCallback, useEffect, useRef, useState } from 'react'
import { getStoryEditorDraftFromDB } from '@/lib/db/client-db'
import { getErrorMessage } from '@/lib/session/auth-errors'

type ArticleKind = 'story'

export function useLocalArticleOpening(missingMessage: string) {
  const requestId = useRef(0)
  const [opening, setOpening] = useState<{
    key: string; kind: ArticleKind; title?: string; phase: 'reading' | 'preparing'; error?: string
  } | null>(null)

  const cancel = useCallback(() => {
    requestId.current++
    setOpening(null)
  }, [])

  useEffect(() => () => { requestId.current++ }, [])

  const open = useCallback(async (key: string, _kind: ArticleKind, title?: string) => {
    const request = ++requestId.current
    setOpening({ key, kind: 'story', title, phase: 'reading' })
    try {
      const draft = await getStoryEditorDraftFromDB(key)
      if (request !== requestId.current) return null
      if (!draft) throw new Error(missingMessage)
      setOpening({ key, kind: 'story', title: draft.title, phase: 'preparing' })
      return { kind: 'story' as const, draft }
    } catch (error) {
      if (request === requestId.current) setOpening({ key, kind: 'story', title, phase: 'reading', error: getErrorMessage(error) })
      return null
    }
  }, [missingMessage])

  const finish = useCallback((key: string) => {
    setOpening((current) => current?.key === key ? null : current)
  }, [])

  return { opening, open, finish, cancel }
}