import { hasLocalChangesOn, type RemoteRefs, type RemoteTarget } from '@/lib/article-sync/index'

export type LocalDraftStatusTone = 'local' | 'synced' | 'published' | 'invisible' | 'conflict' | 'modified' | 'readonly'

/**
 * 「本地」tab 的文章状态（R4）：从 remoteRefs 派生，冲突优先于发布状态。
 * 冲突状态由 `conflictKeys`（article-sync store 的待裁决队列）决定，其余来自本地
 * 文章的每目标基线 —— 不在这里做任何远端请求。
 *
 * 已推到远端但 `isPublished === false` 的文章（发布时选了「不可见」）不再笼统
 * 显示成「已缓存」：它确实已经在线上，只是访客看不到 —— 两个目标的可见性可能不同，
 * 因此逐个目标分别标「已发布·X」或「不可见·X」。
 *
 * 已发布且本地保存时间晚于该目标基线（`hasLocalChangesOn`）时标为「本地有改动」，
 * 提示需要再次发布；判断规则与冲突检测的 localChanged 同源。
 */
export function deriveStatus(
  draft: unknown,
  refs: RemoteRefs,
  isConflict: boolean,
  t: (key: string) => string,
): { label: string; tone: LocalDraftStatusTone } {
  if (isConflict) return { label: t('admin.articleSync.status_conflict'), tone: 'conflict' }
  const targets = Object.keys(refs) as RemoteTarget[]
  const modifiedTargets = targets.filter((target) => refs[target] && hasLocalChangesOn(draft, target))
  if (modifiedTargets.length > 0) {
    const label = [
      ...targets.map((target) => {
        const ref = refs[target]
        if (!ref) return null
        if (target === 'mo') return ref.isPublished ? t('admin.articleSync.status_published_mo') : t('admin.articleSync.status_invisible_mo')
        return ref.isPublished ? t('admin.articleSync.status_published_site') : t('admin.articleSync.status_invisible_site')
      }).filter(Boolean),
      t('admin.articleSync.local_modified'),
    ].join(' · ')
    return { label, tone: 'modified' }
  }
  const publishedTargets = targets.filter((target) => refs[target]?.isPublished)
  const invisibleTargets = targets.filter((target) => refs[target] && !refs[target]?.isPublished)
  if (publishedTargets.length > 0 || invisibleTargets.length > 0) {
    const label = [
      ...publishedTargets.map((target) => target === 'mo' ? t('admin.articleSync.status_published_mo') : t('admin.articleSync.status_published_site')),
      ...invisibleTargets.map((target) => target === 'mo' ? t('admin.articleSync.status_invisible_mo') : t('admin.articleSync.status_invisible_site')),
    ].join(' · ')
    return { label, tone: publishedTargets.length > 0 ? 'published' : 'invisible' }
  }
  const cachedTargets = targets.filter((target) => refs[target])
  if (cachedTargets.length > 0) return { label: t('admin.articleSync.status_cached'), tone: 'synced' }
  return { label: t('admin.articleSync.status_local'), tone: 'local' }
}
