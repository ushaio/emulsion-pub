import { useMemo } from 'react'
import { Browser } from '@wailsio/runtime'
import { Edit3, ExternalLink, Eye, FileText, Folder, FolderOpen, Trash2, UploadCloud } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu'
import type { ArticlePublicLink } from '@/lib/article-sync/public-links'
import { useLocalArticleFolders, type LocalArticleFolder } from '@/store/local-article-folders'

/**
 * 本地文章的操作菜单内容：文章列表行与写作时间线共用同一份，
 * 「编辑 / 发布 / 查看 / 移动到文件夹 / 在文件夹中显示 / 删除」两边保持一致。
 */
export interface ArticleMenuTarget {
  key: string
  title: string
  /** 只读行（快速叙事稿）没有编辑入口。 */
  openable: boolean
  onOpen?: () => void
  onPublish?: () => void
  publicLinks: ArticlePublicLink[]
  onDelete: () => void
  onRevealInFolder?: () => void
}

/** 逻辑文件夹 id → 展示路径与祖先；文件夹树与菜单里的「移动到文件夹」共用。 */
export function articleFolderPaths(folders: LocalArticleFolder[]): Map<string, { label: string; ancestors: string[] }> {
  const result = new Map<string, { label: string; ancestors: string[] }>()
  const visit = (parentId: string | undefined, names: string[], ancestors: string[]) => {
    for (const folder of folders.filter(item => item.parentId === parentId)) {
      const path = [...names, folder.name]
      result.set(folder.id, { label: path.join(' / '), ancestors })
      visit(folder.id, path, [...ancestors, folder.id])
    }
  }
  visit(undefined, [], [])
  return result
}

export function ArticleActionsMenuItems({ article, dropdown, onMoveToFolder, t }: {
  article: ArticleMenuTarget
  /** 文章列表的「⋯」用下拉菜单，右键用上下文菜单；两者内容同源。 */
  dropdown: boolean
  /** 移进逻辑文件夹；文章树传自己的版本（顺带展开目标文件夹），时间线直接用 store。 */
  onMoveToFolder?: (folderId: string | null) => void
  t: (key: string) => string
}) {
  const Item = dropdown ? DropdownMenuItem : ContextMenuItem
  const Label = dropdown ? DropdownMenuLabel : ContextMenuLabel
  const Separator = dropdown ? DropdownMenuSeparator : ContextMenuSeparator
  const Sub = dropdown ? DropdownMenuSub : ContextMenuSub
  const SubTrigger = dropdown ? DropdownMenuSubTrigger : ContextMenuSubTrigger
  const SubContent = dropdown ? DropdownMenuSubContent : ContextMenuSubContent
  const folders = useLocalArticleFolders(state => state.folders)
  const assignments = useLocalArticleFolders(state => state.assignments)
  const assignDraft = useLocalArticleFolders(state => state.assignDraft)
  const folderPaths = useMemo(() => articleFolderPaths(folders), [folders])
  const moveTo = onMoveToFolder ?? ((folderId: string | null) => { assignDraft(article.key, folderId) })
  return <>
    <Label className="max-w-56 truncate">{article.title}</Label>
    <Separator />
    {article.openable && article.onOpen && <Item onSelect={article.onOpen}><Edit3 />{t('common.edit')}</Item>}
    {article.onPublish && <Item onSelect={article.onPublish}><UploadCloud />{t('admin.articleSync.publish')}</Item>}
    <Sub>
      <SubTrigger disabled={article.publicLinks.length === 0}><Eye />{t('admin.articleSync.view')}</SubTrigger>
      <SubContent className="min-w-40">
        {article.publicLinks.map(link => <Item
          key={link.target}
          disabled={!link.url}
          title={link.url || t('admin.articleSync.view_unavailable')}
          onSelect={() => {
            if (link.url) void Browser.OpenURL(link.url).catch(() => toast.error(t('admin.articleSync.view_failed')))
          }}
        ><ExternalLink />{t(link.target === 'site' ? 'admin.articleSync.view_site' : 'admin.articleSync.node_mo')}</Item>)}
      </SubContent>
    </Sub>
    {folders.length > 0 && <Sub>
      <SubTrigger><Folder />{t('admin.local_folder_move')}</SubTrigger>
      <SubContent className="w-64">
        <Item disabled={!assignments[article.key]} onSelect={() => moveTo(null)}>
          <FileText />{t('admin.local_root')}
        </Item>
        <Separator />
        {[...folderPaths].map(([id, path]) => <Item key={id} disabled={assignments[article.key] === id} onSelect={() => moveTo(id)}>
          <Folder /><span className="truncate" title={path.label}>{path.label}</span>
        </Item>)}
      </SubContent>
    </Sub>}
    {article.onRevealInFolder && <Item onSelect={article.onRevealInFolder}><FolderOpen />{t('common.open_in_folder')}</Item>}
    <Separator />
    <Item variant="destructive" onSelect={article.onDelete}><Trash2 />{t('common.delete')}</Item>
  </>
}
