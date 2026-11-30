import { UserMinus, X } from 'lucide-react'
import { Toolbar } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { LibrarySelectionBar } from '@/components/ui/library'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { PersonGroupDTO } from './api'
import { peopleText, type PeopleCopy } from './copy'

export function FaceSelectionToolbar({ copy, count, busy, targets, onRemove, onAssign, onClear }: {
  copy: PeopleCopy
  count: number
  busy: boolean
  targets: PersonGroupDTO[]
  onRemove: () => void
  onAssign: (personId: string) => void
  onClear: () => void
}) {
  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-4 z-30 flex justify-center" data-face-selection-toolbar="">
      <LibrarySelectionBar className="max-w-full">
        <Toolbar.Root aria-label={peopleText(copy.selectedCount, { count })} className="flex min-w-0 flex-wrap items-center gap-2" loop
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || busy || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return
            event.preventDefault()
            onClear()
          }}>
          <span className="px-1.5 text-xs font-medium">{peopleText(copy.selectedCount, { count })}</span>
          <Toolbar.Separator className="h-4 border-l border-border" />
          <Toolbar.Button asChild>
            <Button variant="ghost" size="sm" disabled={busy} onClick={onRemove} className="h-8 text-xs">
              <UserMinus className="size-3.5" />{copy.removeFace}
            </Button>
          </Toolbar.Button>
          {targets.length > 0 && (
            <Select value="" disabled={busy} onValueChange={onAssign}>
              <Toolbar.Button asChild>
                <SelectTrigger size="sm" aria-label={copy.assignTo} className="h-8 w-36 text-xs">
                  <SelectValue placeholder={copy.assignPlaceholder} />
                </SelectTrigger>
              </Toolbar.Button>
              <SelectContent>{targets.map((group) => <SelectItem key={group.personId} value={group.personId}>{group.name?.trim() || copy.unnamed}</SelectItem>)}</SelectContent>
            </Select>
          )}
          <Toolbar.Button asChild>
            <Button variant="ghost" size="icon-sm" disabled={busy} onClick={onClear} title={copy.clearSelection} aria-label={copy.clearSelection}><X /></Button>
          </Toolbar.Button>
        </Toolbar.Root>
      </LibrarySelectionBar>
    </div>
  )
}
