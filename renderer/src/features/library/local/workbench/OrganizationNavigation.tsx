import { useMemo, useState } from 'react'
import type { DragEvent, ReactElement, ReactNode } from 'react'
import { ChevronRight, Folder, FolderHeart, Pencil, Plus, Trash2 } from 'lucide-react'

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/ContextMenu'
import { Button } from '@/components/ui/button'
import { LibrarySidebarSection } from '@/components/ui/library/LibrarySidebarSection'
import { cn } from '@/lib/utils'

import { useLibrarySections } from '@/store/preferences'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import type { OrganizationEditorTarget } from '@/features/library/local/dialogs/OrganizationEditorDialog'
import type { CollectionGroup, LocalCollection, LocalTag } from '@/features/library/local/types'

interface DeleteTarget { kind: 'tag' | 'collection' | 'group'; id: string; name: string; nonEmpty?: boolean }
interface Props {
  copy: LocalLibraryCopy
  tags: LocalTag[]
  groups: CollectionGroup[]
  collections: LocalCollection[]
  selectedTagNames: string[]
  selectedCollectionIds: string[]
  onSelectTags: (names: string[]) => void
  onSelectCollections: (ids: string[]) => void
  onEdit: (target: OrganizationEditorTarget) => void
  onDelete: (target: DeleteTarget) => void
  onDropAssets: (assetIds: string[], target: { kind: 'tag' | 'collection'; id: string }) => void
}

function SectionContextTarget({ label, actionLabel, onAction, children }: {
  label: string
  actionLabel: string
  onAction: () => void
  children: ReactElement
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuLabel className="max-w-56 truncate">{label}</ContextMenuLabel>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={onAction}><Plus size={14} />{actionLabel}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function OrganizationContextTarget({ label, editLabel, deleteLabel, onEdit, onDelete, createLabel, onCreate, children }: {
  label: string
  editLabel: string
  deleteLabel: string
  onEdit: () => void
  onDelete: () => void
  createLabel?: string
  onCreate?: () => void
  children: ReactElement
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuLabel className="max-w-56 truncate">{label}</ContextMenuLabel>
        <ContextMenuSeparator />
        {createLabel && onCreate ? <ContextMenuItem onSelect={onCreate}><Plus size={14} />{createLabel}</ContextMenuItem> : null}
        <ContextMenuItem onSelect={onEdit}><Pencil size={14} />{editLabel}</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={onDelete}><Trash2 size={14} />{deleteLabel}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function OrganizationNavigation({ copy, tags, groups, collections, selectedTagNames, selectedCollectionIds, onSelectTags, onSelectCollections, onEdit, onDelete, onDropAssets }: Props) {
  const collectionsOpen = useLibrarySections((state) => state.sections.localCollections)
  const tagsOpen = useLibrarySections((state) => state.sections.localTags)
  const toggleSection = useLibrarySections((state) => state.toggleSection)
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set())
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const byParent = useMemo(() => {
    const map = new Map<string, CollectionGroup[]>()
    for (const group of groups) {
      const key = group.parentId || ''
      map.set(key, [...(map.get(key) || []), group])
    }
    return map
  }, [groups])
  const collectionsByGroup = useMemo(() => {
    const map = new Map<string, LocalCollection[]>()
    for (const collection of collections) {
      const key = collection.groupId || ''
      map.set(key, [...(map.get(key) || []), collection])
    }
    return map
  }, [collections])
  const selectCollection = (id: string) => onSelectCollections(selectedCollectionIds.includes(id) ? [] : [id])
  /**
   * 标签是**多选切换**而不是单选：点一下加入筛选、再点一下摘掉，多枚标签之间取交集。
   * 顺序按点击先后保留，与搜索框里的胶囊顺序一致。
   */
  const selectTag = (name: string) => {
    const chosen = selectedTagNames.includes(name)
    onSelectTags(chosen ? selectedTagNames.filter((item) => item !== name) : [...selectedTagNames, name])
  }
  const dropHandlers = (target: { kind: 'tag' | 'collection'; id: string }) => ({
    onDragEnter: (event: DragEvent) => {
      if (!event.dataTransfer.types.includes('application/x-mo-gallery-asset-ids')) return
      event.preventDefault()
      setDragOverId(target.id)
    },
    onDragOver: (event: DragEvent) => {
      if (!event.dataTransfer.types.includes('application/x-mo-gallery-asset-ids')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'link'
    },
    onDragLeave: (event: DragEvent) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
      setDragOverId((current) => current === target.id ? null : current)
    },
    onDrop: (event: DragEvent) => {
      setDragOverId(null)
      const raw = event.dataTransfer.getData('application/x-mo-gallery-asset-ids')
      if (!raw) return
      event.preventDefault()
      event.stopPropagation()
      try {
        const ids = JSON.parse(raw) as unknown
        if (Array.isArray(ids) && ids.every((id): id is string => typeof id === 'string')) onDropAssets(ids, target)
      } catch { /* ignore malformed drag payload */ }
    },
  })
  const renderCollections = (parentId = '', depth = 0): ReactNode => (
    <>
      {(collectionsByGroup.get(parentId) || []).map((collection) => {
        const isSelected = selectedCollectionIds.includes(collection.id)
        const isDragOver = dragOverId === collection.id
        return (
          <div
            key={collection.id}
            {...dropHandlers({ kind: 'collection', id: collection.id })}
            data-local-library-logical-target
            className="rounded-lg"
          >
            <OrganizationContextTarget
              label={collection.name}
              editLabel={copy.renameCollection}
              deleteLabel={copy.deleteCollection}
              onEdit={() => onEdit({ kind: 'collection', item: collection })}
              onDelete={() => onDelete({ kind: 'collection', id: collection.id, name: collection.name })}
            >
              <button
                type="button"
                onClick={() => selectCollection(collection.id)}
                className={cn(
                  "group relative flex min-h-[32px] w-full items-center gap-2.5 rounded-lg py-1.5 pr-2.5 text-left text-xs transition-all duration-150 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  isDragOver
                    ? "bg-primary text-primary-foreground shadow-xs"
                    : isSelected
                      ? "bg-primary/10 text-primary font-medium dark:bg-primary/15"
                      : "text-foreground/80 hover:bg-secondary/70 hover:text-foreground"
                )}
                style={{
                  paddingLeft: `${10 + Math.min(5, depth) * 12}px`,
                }}
              >
                <FolderHeart
                  size={16}
                  className={cn(
                    "shrink-0 transition-colors",
                    isDragOver
                      ? "text-primary-foreground"
                      : isSelected
                        ? "text-primary"
                        : "text-muted-foreground/80 group-hover:text-foreground"
                  )}
                />
                <span className="min-w-0 flex-1 truncate text-left">{collection.name}</span>
                <span
                  className={cn(
                    "shrink-0 h-4 min-w-4 px-1.5 inline-flex items-center justify-center rounded-full text-[10px] font-mono tabular-nums leading-none tracking-tight transition-colors",
                    isDragOver
                      ? "bg-primary-foreground/20 text-primary-foreground font-semibold"
                      : isSelected
                        ? "bg-primary/15 text-primary font-semibold dark:bg-primary/25"
                        : "bg-muted/70 text-muted-foreground group-hover:bg-muted group-hover:text-foreground"
                  )}
                >
                  {collection.assetCount}
                </span>
              </button>
            </OrganizationContextTarget>
          </div>
        )
      })}
      {(byParent.get(parentId) || []).map((group) => {
        const expanded = expandedGroups.has(group.id)
        const nonEmpty = (byParent.get(group.id)?.length || 0) + (collectionsByGroup.get(group.id)?.length || 0) > 0
        return (
          <div key={group.id}>
            <OrganizationContextTarget
              label={group.name}
              createLabel={copy.newCollection}
              editLabel={copy.renameCollectionGroup}
              deleteLabel={copy.deleteCollectionGroup}
              onCreate={() => onEdit({ kind: 'collection', parentId: group.id })}
              onEdit={() => onEdit({ kind: 'group', item: group })}
              onDelete={() => onDelete({ kind: 'group', id: group.id, name: group.name, nonEmpty })}
            >
              <button
                type="button"
                onClick={() => setExpandedGroups((current) => {
                  const next = new Set(current)
                  if (expanded) next.delete(group.id)
                  else next.add(group.id)
                  return next
                })}
                className="group relative flex min-h-[32px] w-full items-center gap-1.5 rounded-lg py-1.5 pr-2.5 text-left text-xs font-normal text-foreground/80 hover:bg-secondary/70 hover:text-foreground transition-all duration-150 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                style={{ paddingLeft: `${8 + Math.min(5, depth) * 12}px` }}
              >
                <ChevronRight
                  size={12}
                  className={cn(
                    "shrink-0 text-muted-foreground/60 transition-transform duration-200",
                    expanded && "rotate-90 text-foreground/75"
                  )}
                />
                <Folder size={16} className="shrink-0 text-muted-foreground/80 group-hover:text-foreground transition-colors" />
                <span className="min-w-0 flex-1 truncate text-left font-medium">{group.name}</span>
              </button>
            </OrganizationContextTarget>
            {expanded && renderCollections(group.id, depth + 1)}
          </div>
        )
      })}
    </>
  )

  return (
    <>
      {/* 标签在前、集合在后：与云端资源库的「标签 → 相册」次序一致（设计文档
          《Desktop-资源库》的打标筛选栏也是先标签、再合集），两端的侧栏从左往右
          读下来应当是同一种排法。 */}
      <LibrarySidebarSection
        open={tagsOpen}
        onToggle={() => toggleSection('localTags')}
        label={copy.tags}
        count={tags.length > 0 ? tags.length : undefined}
        titleWrapper={(trigger) => (
          <SectionContextTarget
            label={copy.tags}
            actionLabel={copy.newTag}
            onAction={() => onEdit({ kind: 'tag' })}
          >
            {trigger}
          </SectionContextTarget>
        )}
        action={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title={copy.newTag}
            aria-label={copy.newTag}
            onClick={(e) => {
              e.stopPropagation()
              onEdit({ kind: 'tag' })
            }}
            className="size-5 shrink-0 rounded text-muted-foreground/60 hover:bg-secondary hover:text-foreground"
          >
            <Plus className="size-3" />
          </Button>
        }
      >
        <div>
          {tags.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 px-1 py-1">
              {tags.map((tag) => {
                const isSelected = selectedTagNames.includes(tag.name)
                const isDragOver = dragOverId === tag.id
                return (
                  <div key={tag.id} {...dropHandlers({ kind: 'tag', id: tag.id })} data-local-library-logical-target className="max-w-full">
                    <OrganizationContextTarget
                      label={tag.name}
                      editLabel={copy.renameTag}
                      deleteLabel={copy.deleteTag}
                      onEdit={() => onEdit({ kind: 'tag', item: tag })}
                      onDelete={() => onDelete({ kind: 'tag', id: tag.id, name: tag.name })}
                    >
                      <button
                        type="button"
                        onClick={() => selectTag(tag.name)}
                        title={`${tag.name} · ${tag.assetCount}`}
                        className={cn(
                          "inline-flex h-6 max-w-full items-center gap-1.5 rounded-md px-2 py-0 text-xs font-normal transition-all duration-150 cursor-pointer select-none border border-transparent",
                          isDragOver
                            ? "bg-primary text-primary-foreground shadow-xs"
                            : isSelected
                              ? "bg-primary text-primary-foreground font-medium shadow-xs"
                              : "bg-secondary/70 text-secondary-foreground/80 hover:bg-secondary hover:text-foreground"
                        )}
                        style={{
                          borderColor: !isDragOver && !isSelected && tag.color ? tag.color : undefined,
                        }}
                      >
                        {tag.color && !isSelected && (
                          <span
                            className="size-1.5 rounded-full shrink-0"
                            style={{ backgroundColor: tag.color }}
                          />
                        )}
                        <span className="min-w-0 truncate">{tag.name}</span>
                        {tag.assetCount > 0 && (
                          <span
                            className={cn(
                              "text-[10px] font-mono tabular-nums leading-none",
                              isSelected || isDragOver ? "text-primary-foreground/80" : "text-muted-foreground/70"
                            )}
                          >
                            {tag.assetCount}
                          </span>
                        )}
                      </button>
                    </OrganizationContextTarget>
                  </div>
                )
              })}
            </div>
          ) : <p className="px-2.5 py-1.5 text-xs text-muted-foreground/70">{copy.noTags}</p>}
        </div>
      </LibrarySidebarSection>

      <LibrarySidebarSection
        open={collectionsOpen}
        onToggle={() => toggleSection('localCollections')}
        label={copy.collections}
        count={collections.length > 0 ? collections.length : undefined}
        titleWrapper={(trigger) => (
          <SectionContextTarget
            label={copy.collections}
            actionLabel={copy.newCollection}
            onAction={() => onEdit({ kind: 'collection' })}
          >
            {trigger}
          </SectionContextTarget>
        )}
        action={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title={copy.newCollection}
            aria-label={copy.newCollection}
            onClick={(e) => {
              e.stopPropagation()
              onEdit({ kind: 'collection' })
            }}
            className="size-5 shrink-0 rounded text-muted-foreground/60 hover:bg-secondary hover:text-foreground"
          >
            <Plus className="size-3" />
          </Button>
        }
      >
        <div className="space-y-0.5">
          {collections.length > 0 || groups.length > 0
            ? renderCollections()
            : <p className="px-2.5 py-1.5 text-xs text-muted-foreground/70">{copy.noCollections}</p>}
        </div>
      </LibrarySidebarSection>
    </>
  )
}

export type { DeleteTarget as OrganizationDeleteTarget }
