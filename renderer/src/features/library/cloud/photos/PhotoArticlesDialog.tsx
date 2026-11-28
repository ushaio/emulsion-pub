import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { FileText, Loader2 } from 'lucide-react'
import { t, type Locale } from '@/lib/i18n'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  findPhotoArticles,
  type LocalArticleRef,
  type PhotoArticles,
  type SiteArticleRef,
} from '@/lib/photo/articles'
import type { Photo } from '@/types/index'

/** 一条关联文章：标题 + 类型/发布状态；点击由调用方去打开对应编辑器。 */
function ArticleRow({ title, meta, onOpen }: { title: string; meta: ReactNode; onOpen: () => void }) {
  return (
    <Button
      variant="outline"
      onClick={onOpen}
      className="h-auto w-full items-start justify-start gap-2 p-3 text-left font-normal whitespace-normal"
    >
      <FileText className="mt-0.5 size-3.5 shrink-0 opacity-70" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{title}</span>
        <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] opacity-70">{meta}</span>
      </span>
    </Button>
  )
}

/**
 * 「云端资源库」照片右键菜单「信息」打开的弹窗：这张照片被哪些文章用到。
 *
 * 按来源分两组 —— 本机文章（文章工作区里的本地草稿）与站点叙事；点条目直接打开
 * 对应编辑器（本地草稿 → 文章工作区的草稿编辑器；站点叙事 → 站点叙事编辑）。
 * 两组各读各的：站点那一路失败（未连接 / 未登录 / 断网）只提示这一组，本机照常显示。
 */
export function PhotoArticlesDialog({
  photo,
  language,
  onClose,
}: {
  photo: Photo
  language: Locale
  onClose: () => void
}) {
  const navigate = useNavigate()
  const [data, setData] = useState<PhotoArticles | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setData(null)
    findPhotoArticles(photo.id).then(
      (result) => {
        if (!alive) return
        setData(result)
        setLoading(false)
      },
      () => {
        if (!alive) return
        setData({ local: [], site: [] })
        setLoading(false)
      },
    )
    return () => {
      alive = false
    }
  }, [photo.id])

  // 本机文章：交给文章工作区按草稿键打开（前缀区分叙事/博客，见 PhotoJournalPage）。
  const openLocal = (ref: LocalArticleRef) => {
    onClose()
    navigate(`/photo-journal?localDraftKey=${encodeURIComponent(ref.draftKey)}`)
  }

  // 站点叙事：走既有的自动化入口 —— 首页照片流「写叙事」用的是同一套 URL 契约。
  const openSite = (ref: SiteArticleRef) => {
    onClose()
    navigate(
      `/photo-journal?automationDocument=${encodeURIComponent(ref.id)}&automationKind=story&automationSource=database`,
    )
  }

  const unpublishedTag = (isPublished: boolean) =>
    isPublished ? null : (
      <Badge variant="outline" className="h-4 rounded px-1 text-[9px] font-normal">
        {t('admin.cloud_photo_articles_unpublished', language)}
      </Badge>
    )

  const kindLabel = (kind: LocalArticleRef['kind']) =>
    t(
      kind === 'blog' ? 'admin.cloud_photo_articles_kind_blog' : 'admin.cloud_photo_articles_kind_story',
      language,
    )

  return (
    // 显隐由调用方的 infoPhoto 控制：Dialog 始终 open，关闭（Esc / 遮罩 / 右上角）一律回调 onClose。
    // z-[90] 沿用原弹窗层级（Radix 自带的焦点陷阱、Esc 与点遮罩关闭替代了手写的 keydown 监听）。
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent className="z-[90] flex max-h-[80vh] w-full sm:max-w-md flex-col gap-0 p-5">
        <DialogHeader className="relative gap-1 pr-8">
          <DialogTitle>
            {t('admin.cloud_photo_articles', language)}
          </DialogTitle>
          <DialogDescription className="truncate">
            {photo.title || t('admin.cloud_photo_untitled', language)}
          </DialogDescription>
        </DialogHeader>
        <ScrollArea className="mt-4 min-h-0 flex-1" contentClassName="space-y-4">
          {loading ? (
            <div className="flex items-center gap-2 py-6 text-sm opacity-70">
              <Loader2 className="size-3.5 animate-spin" />
              {t('admin.cloud_photo_articles_loading', language)}
            </div>
          ) : (
            <>
              <section>
                <h3 className="mb-2 text-xs font-medium opacity-70">
                  {t('admin.cloud_photo_articles_local', language)} ({data?.local.length ?? 0})
                </h3>
                {data?.local.length ? (
                  <div className="space-y-2">
                    {data.local.map((ref) => (
                      <ArticleRow
                        key={ref.draftKey}
                        title={ref.title || t('admin.cloud_photo_untitled_article', language)}
                        meta={
                          <>
                            <span>{kindLabel(ref.kind)}</span>
                            {unpublishedTag(ref.isPublished)}
                          </>
                        }
                        onOpen={() => openLocal(ref)}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="text-xs opacity-60">
                    {t('admin.cloud_photo_articles_no_local', language)}
                  </p>
                )}
              </section>
              <section>
                <h3 className="mb-2 text-xs font-medium opacity-70">
                  {t('admin.cloud_photo_articles_site', language)} ({data?.site.length ?? 0})
                </h3>
                {data?.siteError ? (
                  <p className="text-xs opacity-60">
                    {t('admin.cloud_photo_articles_site_failed', language)}
                    {language === 'zh' ? '：' : ': '}
                    {data.siteError}
                  </p>
                ) : data?.site.length ? (
                  <div className="space-y-2">
                    {data.site.map((ref) => (
                      <ArticleRow
                        key={ref.id}
                        title={ref.title || t('admin.cloud_photo_untitled_article', language)}
                        meta={unpublishedTag(ref.isPublished)}
                        onOpen={() => openSite(ref)}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="text-xs opacity-60">
                    {t('admin.cloud_photo_articles_no_site', language)}
                  </p>
                )}
              </section>
            </>
          )}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  )
}
