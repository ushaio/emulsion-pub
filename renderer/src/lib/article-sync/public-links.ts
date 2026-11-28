import type { RemoteRefs, RemoteTarget } from './types'

export type ArticlePublicSites = Partial<Record<RemoteTarget, string>>
export type ArticlePublicLink = { target: RemoteTarget; url: string | null }

export function publishedArticleLinks(refs: RemoteRefs, sites: ArticlePublicSites): ArticlePublicLink[] {
  return (['site', 'mo'] as const).flatMap(target => {
    const ref = refs[target]
    if (!ref) return []
    const base = sites[target]?.trim()
    const id = ref.resourceId.trim()
    let url: string | null = null
    if (base && id) {
      try {
        const parsed = new URL(base)
        if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) {
          parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/${ref.kind}/${encodeURIComponent(id)}`
          parsed.search = ''
          parsed.hash = ''
          url = parsed.href
        }
      } catch {
        url = null
      }
    }
    return [{ target, url }]
  })
}
