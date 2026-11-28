import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useState } from 'react'
import { FolderHeart, RotateCcw, Star, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PlatformMark } from '@/components/ui/PlatformMark'
import { platformBrowser, type PlatformBrowserOpenResult } from '@/lib/desktop/platform-browser'
import { usePlatformBrowser } from '@/store/platform-browser'

function reportError(error: unknown) {
  toast.error(error instanceof Error ? error.message : String(error))
}

export function PlatformBookmarkButton({ instanceKey, isZh }: { instanceKey: string; isZh: boolean }) {
  const page = usePlatformBrowser(state => state.snapshot.pages.find(item => item.key === instanceKey))
  const saved = usePlatformBrowser(state => state.snapshot.bookmarks.some(item => item.page.accountKey === page?.accountKey && item.page.url === page?.url))
  const busy = usePlatformBrowser(state => state.busy)
  const label = saved ? (isZh ? '取消收藏' : 'Remove bookmark') : (isZh ? '收藏网页' : 'Bookmark page')
  return <Button type="button" variant="ghost" size="icon-xs"
    aria-label={label} title={label} aria-pressed={saved} disabled={!page || busy}
    className={saved ? 'text-primary' : undefined}
    onClick={() => void usePlatformBrowser.getState().run(async () => {
      usePlatformBrowser.getState().receive(await platformBrowser().toggleBookmark(instanceKey))
    }).catch(reportError)}>
    <Star aria-hidden fill={saved ? 'currentColor' : 'none'} />
  </Button>
}

export function PlatformBrowserActions({ isZh, accountNames, onOpen }: {
  isZh: boolean
  accountNames: Map<string, string>
  onOpen: (result: PlatformBrowserOpenResult) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const snapshot = usePlatformBrowser(state => state.snapshot)
  const loaded = usePlatformBrowser(state => state.loaded)
  const busy = usePlatformBrowser(state => state.busy)

  useEffect(() => {
    if (!window.__EMULSION__?.pane) return
    const bridge = platformBrowser()
    const off = bridge.onLibraryChanged(usePlatformBrowser.getState().receive)
    void usePlatformBrowser.getState().load().catch(reportError)
    return () => { off(); setOpen(false) }
  }, [])

  const restoreLabel = !snapshot.restore
    ? (isZh ? '暂无可恢复的网页' : 'No pages to restore')
    : snapshot.restore.kind === 'session'
      ? (isZh ? `恢复上次会话（${snapshot.restore.count} 个网页）` : `Restore previous session (${snapshot.restore.count} pages)`)
      : (isZh ? `恢复最近关闭（${snapshot.restore.count} 个网页）` : `Restore recently closed (${snapshot.restore.count} pages)`)
  const search = query.trim().toLocaleLowerCase()
  const bookmarks = snapshot.bookmarks.filter(item => `${item.page.title} ${item.page.url} ${accountNames.get(item.page.accountKey) || ''}`.toLocaleLowerCase().includes(search))

  const openBookmark = (id: string) => void usePlatformBrowser.getState().run(async () => {
    const result = await platformBrowser().openBookmark(id)
    onOpen(result)
    setOpen(false)
  }).catch(reportError)

  return <div className="flex shrink-0 items-center gap-0.5">
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={isZh ? '收藏夹' : 'Bookmarks'} title={isZh ? '收藏夹' : 'Bookmarks'} disabled={!loaded}>
          <FolderHeart aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="right" align="end" className="w-80" instantClose aria-label={isZh ? '网页收藏夹' : 'Page bookmarks'}>
        <div className="flex items-center gap-2 px-1 text-ui-sm font-medium">
          <FolderHeart size={16} aria-hidden />
          <span>{isZh ? '收藏夹' : 'Bookmarks'}</span>
          <span className="ml-auto text-label text-muted-foreground tabular-nums">{snapshot.bookmarks.length}</span>
        </div>
        <Input value={query} onChange={event => setQuery(event.target.value)} placeholder={isZh ? '搜索收藏…' : 'Search bookmarks…'} aria-label={isZh ? '搜索收藏' : 'Search bookmarks'} />
        <ScrollArea className="max-h-80">
          {bookmarks.length === 0 ? <p className="px-2 py-5 text-center text-label text-muted-foreground">
            {search ? (isZh ? '没有匹配的收藏' : 'No matching bookmarks') : (isZh ? '点击网页旁的星标，收藏常用网页' : 'Star a page to save it here')}
          </p> : bookmarks.map(bookmark => <div key={bookmark.id} className="flex items-center gap-0.5 rounded-md hover:bg-accent/50">
            <Button type="button" variant="unstyled" size="none" className="min-w-0 flex-1 justify-start gap-2 px-2 py-2 text-left" disabled={busy}
              onClick={() => openBookmark(bookmark.id)} title={bookmark.page.url}>
              <PlatformMark platform={bookmark.page.accountKey.split('#')[0]} size={16} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui-sm">{bookmark.page.title || bookmark.page.url}</span>
                <span className="block truncate text-label-sm text-muted-foreground">{accountNames.get(bookmark.page.accountKey)} · {new URL(bookmark.page.url).hostname}</span>
              </span>
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" disabled={busy} aria-label={isZh ? `移除收藏 ${bookmark.page.title}` : `Remove bookmark ${bookmark.page.title}`} title={isZh ? '移除收藏' : 'Remove bookmark'}
              onClick={() => void usePlatformBrowser.getState().run(async () => {
                usePlatformBrowser.getState().receive(await platformBrowser().removeBookmark(bookmark.id))
              }).catch(reportError)}><Trash2 aria-hidden /></Button>
          </div>)}
        </ScrollArea>
      </PopoverContent>
    </Popover>
    <Button type="button" variant="ghost" size="icon-xs" aria-label={restoreLabel} title={restoreLabel} disabled={!loaded || !snapshot.restore || busy}
      onClick={() => void usePlatformBrowser.getState().run(async () => {
        onOpen(await platformBrowser().restore())
      }).catch(reportError)}>
      <RotateCcw aria-hidden />
    </Button>
  </div>
}
