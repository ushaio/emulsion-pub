'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle, ChevronRight, Folder, FolderOpen, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { FolderItem } from '@/features/library/local/types'

/* ─── Tree types ─── */

interface TreeNode {
  id: string
  parentId?: string
  relativePath: string
  name: string
  depth: number
  children: TreeNode[]
}

/* ─── Tree builder ─── */

function buildTree(folders: FolderItem[]): TreeNode[] {
  const all = new Map<string, TreeNode>()
  for (const f of folders) {
    all.set(f.id, { ...f, depth: 0, children: [] })
  }

  const roots: TreeNode[] = []
  for (const node of all.values()) {
    if (node.parentId && all.has(node.parentId)) {
      const parent = all.get(node.parentId)!
      node.depth = parent.depth + 1
      parent.children.push(node)
    } else {
      roots.push(node)
    }
  }

  const sortByName = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => a.name.localeCompare(b.name))
    nodes.forEach((n) => { if (n.children.length > 0) sortByName(n.children) })
  }
  sortByName(roots)

  return roots
}

/* ─── Flatten tree for rendering ─── */

interface FlatEntry {
  node: TreeNode
  hasChildren: boolean
  isExpanded: boolean
}

function flattenTree(roots: TreeNode[], expandedSet: Set<string>, depth = 0): FlatEntry[] {
  const result: FlatEntry[] = []
  for (const node of roots) {
    const hasChildren = node.children.length > 0
    const isExpanded = expandedSet.has(node.id)
    result.push({ node, hasChildren, isExpanded })
    if (hasChildren && isExpanded) {
      result.push(...flattenTree(node.children, expandedSet, depth + 1))
    }
  }
  return result
}

/* ─── Props ─── */

interface FolderTreeSelectProps {
  value: string
  folders: FolderItem[]
  placeholder?: string
  searchPlaceholder?: string
  searchEmpty?: string
  emptyText?: string
  disabled?: boolean
  ariaLabel?: string
  onChange: (relativePath: string) => void
}

/* ─── Component ─── */

export function FolderTreeSelect({
  value,
  folders,
  placeholder = 'Root',
  searchPlaceholder = placeholder,
  searchEmpty = 'No matching folders',
  emptyText = 'No folders',
  disabled = false,
  ariaLabel,
  onChange,
}: FolderTreeSelectProps) {
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)

  const roots = useMemo(() => buildTree(folders), [folders])

  const flatItems = useMemo(() => flattenTree(roots, expanded), [roots, expanded])

  // Search: flatten the whole tree (ignoring expansion) and filter by name/path
  const normalizedQuery = query.trim().toLowerCase()
  const filteredItems = useMemo<FlatEntry[]>(() => {
    if (!normalizedQuery) return flatItems
    const allNodes: TreeNode[] = []
    const walk = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        allNodes.push(node)
        if (node.children.length > 0) walk(node.children)
      }
    }
    walk(roots)
    return allNodes
      .filter((node) => (
        node.name.toLowerCase().includes(normalizedQuery)
        || node.relativePath.toLowerCase().includes(normalizedQuery)
      ))
      .map((node) => ({ node, hasChildren: node.children.length > 0, isExpanded: false }))
  }, [normalizedQuery, roots, flatItems])

  // Auto-expand ancestors of the selected value when opening
  useEffect(() => {
    if (!open) return

    const selected = folders.find((f) => f.relativePath === value)
    if (!selected) return

    const toExpand = new Set(expanded)
    let current = selected
    const ancestors: string[] = []
    while (current.parentId) {
      ancestors.push(current.parentId)
      const parent = folders.find((f) => f.id === current.parentId)
      if (!parent) break
      current = parent
    }
    ancestors.reverse().forEach((id) => toExpand.add(id))
    setExpanded(toExpand)
    // Only run once when opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // 点击外部关闭 / Esc 关闭原本是手写的 document 监听，现在由 Nova Popover 的 DismissableLayer 负责。

  const toggleExpand = useCallback((id: string, event: React.MouseEvent) => {
    event.stopPropagation()
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const select = useCallback(
    (relativePath: string) => {
      onChange(relativePath)
      setOpen(false)
    },
    [onChange],
  )

  const selectedLabel = value === '' ? placeholder : value

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setQuery('')
          // 面板挂载后搜索框才存在，等一帧再把焦点交过去
          setTimeout(() => searchRef.current?.focus(), 0)
        }
      }}
    >
      {/* ── Trigger ── */}
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          aria-label={ariaLabel}
          className={`w-full justify-between gap-2 px-2.5 text-xs font-normal ${value ? 'text-foreground' : 'text-muted-foreground'}`}
        >
          <span className="truncate">{selectedLabel}</span>
          <ChevronRight
            size={12}
            className={`shrink-0 text-muted-foreground transition-transform duration-200 ${open ? 'rotate-90' : ''}`}
          />
        </Button>
      </PopoverTrigger>

      {/* ── Dropdown panel ── */}
      <PopoverContent scrollable
        align="start"
        sideOffset={4}
        className="max-h-72 w-(--radix-popover-trigger-width) p-0" scrollContentClassName="gap-0"
      >
        <div role="tree">
          {/* Search box */}
          <div className="border-b border-border px-2.5 py-2">
            <div className="relative">
              <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => event.stopPropagation()}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                className="h-8 bg-input pl-7 pr-2.5 text-xs md:text-xs"
              />
            </div>
          </div>

          {/* Root option */}
          <Button
            type="button"
            variant="ghost"
            role="treeitem"
            aria-selected={value === ''}
            onClick={() => select('')}
            className={`h-auto w-full justify-start gap-2 rounded-none px-3 py-2 text-xs font-normal ${value === '' ? 'text-primary' : 'text-foreground'}`}
          >
            <FolderOpen size={13} className="shrink-0 text-muted-foreground" />
            <span className="flex-1 text-left">{placeholder}</span>
            {value === '' && <CheckCircle size={12} className="shrink-0 text-primary" />}
          </Button>

          {/* Tree items */}
          {filteredItems.map(({ node, hasChildren, isExpanded }) => {
            const isSelected = node.relativePath === value
            return (
              <div
                key={node.id}
                role="none"
                className="flex items-stretch"
              >
                {/* Indentation + tree connector line */}
                {node.depth > 0 && (
                  <>
                    <div className="shrink-0" style={{ width: node.depth * 20 }} />
                    <div className="relative shrink-0" style={{ width: 16 }}>
                      <span
                        className="absolute left-0 top-0 block h-full"
                        style={{ width: 1, backgroundColor: 'var(--border)' }}
                      />
                      <span
                        className="absolute left-0 top-1/2 block h-px"
                        style={{ width: 10, backgroundColor: 'var(--border)' }}
                      />
                    </div>
                  </>
                )}

                <div
                  role="treeitem"
                  aria-selected={isSelected}
                  aria-expanded={hasChildren ? isExpanded : undefined}
                  onClick={() => select(node.relativePath)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      select(node.relativePath)
                    }
                  }}
                  tabIndex={0}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-2 pr-3 text-xs text-left outline-none hover:bg-muted/50 focus-visible:bg-muted/50"
                  style={{ color: isSelected ? 'var(--primary)' : 'var(--foreground)' }}
                >
                  {/* Expand/collapse toggle (hidden while searching) */}
                  {hasChildren && !normalizedQuery ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={isExpanded ? 'Collapse' : 'Expand'}
                      onClick={(e) => toggleExpand(node.id, e)}
                      className="size-5 shrink-0 rounded"
                    >
                      <ChevronRight
                        size={12}
                        className={`text-muted-foreground transition-transform duration-150 ${isExpanded ? 'rotate-90' : ''}`}
                      />
                    </Button>
                  ) : (
                    <span className="size-5 shrink-0" />
                  )}

                  <Folder size={12} className="shrink-0" style={{ color: 'var(--muted-foreground)' }} />
                  <span className="truncate">{node.name}</span>

                  {isSelected && (
                    <CheckCircle size={12} className="ml-auto shrink-0" style={{ color: 'var(--primary)' }} />
                  )}
                </div>
              </div>
            )
          })}

          {filteredItems.length === 0 && (
            <div className="px-3 py-2 text-xs text-muted-foreground">
              {normalizedQuery ? searchEmpty : emptyText}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}