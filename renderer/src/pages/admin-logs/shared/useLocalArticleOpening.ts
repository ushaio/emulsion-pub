import { useCallback, useEffect, useRef, useState } from 'react'
import { getBlogDraftFromDB, getStoryEditorDraftFromDB } from '@/lib/db/client-db'
import { getErrorMessage } from '@/lib/session/auth-errors'

type ArticleKind = 'story' | 'blog'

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

  const open = useCallback(async (key: string, kind: ArticleKind, title?: string) => {
    const request = ++requestId.current
    setOpening({ key, kind, title, phase: 'reading' })
    try {
      const result = kind === 'story'
        ? { kind, draft: await getStoryEditorDraftFromDB(key) } as const
        : { kind, draft: await getBlogDraftFromDB(key.replace(/^blog_draft_/, '')) } as const
      if (request !== requestId.current) return null
      if (!result.draft) throw new Error(missingMessage)
      setOpening({ key, kind, title: result.draft.title, phase: 'preparing' })
      return result
    } catch (error) {
      if (request === requestId.current) setOpening({ key, kind, title, phase: 'reading', error: getErrorMessage(error) })
      return null
    }
  }, [missingMessage])

  const finish = useCallback((key: string) => {
    setOpening((current) => current?.key === key ? null : current)
  }, [])

  return { opening, open, finish, cancel }
}
