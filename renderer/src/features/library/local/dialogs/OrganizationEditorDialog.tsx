import { useEffect, useMemo, useRef, useState } from 'react'
import { FolderPlus, Loader2, Tags } from 'lucide-react'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { CollectionGroup, LocalCollection, LocalTag } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

type EditorKind = 'tag' | 'collection' | 'group'

type EditorTarget =
  | { kind: 'tag', item?: LocalTag }
  | { kind: 'collection', item?: LocalCollection, parentId?: string }
  | { kind: 'group', item: CollectionGroup }

/** Radix Select 不接受空字符串作为选项值，所以「集合根」用哨兵值代表空 parentId。 */
const ROOT_PARENT = '__root__'

interface Props {
  target: EditorTarget
  groups: CollectionGroup[]
  copy: LocalLibraryCopy
  busy: boolean
  onClose: () => void
  onSubmit: (value: { name: string, notes: string, parentId?: string, color: string }) => void
}

function descendants(groups: CollectionGroup[], id: string) {
  const result = new Set<string>([id])
  let changed = true
  while (changed) {
    changed = false
    for (const group of groups) {
      if (group.parentId && result.has(group.parentId) && !result.has(group.id)) {
        result.add(group.id)
        changed = true
      }
    }
  }
  return result
}

export function OrganizationEditorDialog({ target, groups, copy, busy, onClose, onSubmit }: Props) {
  const item = target.item
  const [name, setName] = useState(item?.name || '')
  const [notes, setNotes] = useState(target.kind === 'collection' ? target.item?.notes || '' : '')
  const [color, setColor] = useState(target.kind === 'tag' ? target.item?.color || '' : '')
  const currentParent = target.kind === 'collection'
    ? target.item?.groupId
    : target.kind === 'group'
      ? target.item?.parentId
      : undefined
  const [parentId, setParentId] = useState(currentParent || (target.kind === 'collection' ? target.parentId : undefined) || '')
  const inputRef = useRef<HTMLInputElement>(null)
  // Dialog 的初始焦点默认落在关闭按钮上，这里保留原先「打开即聚焦名称输入框」的行为。
  useEffect(() => { inputRef.current?.focus() }, [])
  const excluded = useMemo(() => target.kind === 'group' && target.item ? descendants(groups, target.item.id) : new Set<string>(), [groups, target])
  const title = target.kind === 'tag'
    ? (item ? copy.renameTag : copy.newTag)
    : target.kind === 'collection'
      ? (item ? copy.renameCollection : copy.newCollection)
      : copy.renameCollectionGroup
  const icon = target.kind === 'tag' ? <Tags size={17} /> : <FolderPlus size={17} />
  const submit = () => {
    if (!busy && name.trim()) onSubmit({ name: name.trim(), notes: notes.trim(), parentId: parentId || undefined, color })
  }
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <DialogContent className="z-[130]">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary">{icon}</span>
            <DialogTitle className="min-w-0 flex-1 text-sm font-semibold">{title}</DialogTitle>
          </div>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); submit() }}>
          <div className="space-y-2">
            <Label htmlFor="local-library-organization-name" className="text-[11px] font-medium">{copy.organizationName}</Label>
            <Input ref={inputRef} id="local-library-organization-name" value={name} onChange={(event) => setName(event.target.value)} disabled={busy} className="text-xs" />
          </div>
          {target.kind !== 'tag' && (
            <div className="space-y-2">
              <Label className="text-[11px] font-medium">{copy.collectionParent}</Label>
              <Select value={parentId || ROOT_PARENT} disabled={busy}
                onValueChange={(value) => setParentId(value === ROOT_PARENT ? '' : value)}>
                <SelectTrigger className="w-full text-xs" aria-label={copy.collectionParent}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ROOT_PARENT}>{copy.collectionRoot}</SelectItem>
                  {groups.filter((group) => !excluded.has(group.id)).map((group) => (
                    <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {target.kind === 'collection' && (
            <div className="space-y-2">
              <Label htmlFor="local-library-organization-notes" className="text-[11px] font-medium">{copy.notes}</Label>
              <Textarea id="local-library-organization-notes" value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} disabled={busy} className="resize-none text-xs" />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>{copy.cancelAction}</Button>
            <Button type="submit" size="sm" className="min-w-20" disabled={busy || !name.trim()}>{busy && <Loader2 className="animate-spin" />}{copy.save}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export type { EditorTarget as OrganizationEditorTarget }
