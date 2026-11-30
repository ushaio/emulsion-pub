import { ChevronRight, CheckCircle2, EyeOff, PawPrint, UserRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/utils'
import type { PersonGroupDTO } from './api'
import { peopleText, type PeopleCopy } from './copy'

interface Props {
  group: PersonGroupDTO
  copy: PeopleCopy
  selected: boolean
  focused: boolean
  busy: boolean
  onSelect: (intent?: { toggle?: boolean; range?: boolean }) => void
  onOpen: () => void
}

export function RecognitionGroupCard({ group, copy, selected, focused, busy, onSelect, onOpen }: Props) {
  const label = group.name?.trim() || copy.unnamed
  const animal = group.kind === 'cat' || group.kind === 'dog'
  const Icon = animal ? PawPrint : UserRound
  const state = group.state === 'confirmed' ? copy.filterConfirmed : group.state === 'hidden' ? copy.filterHidden : copy.filterCandidate
  return (
    <div className={cn('group relative min-w-0 rounded-xl bg-card outline-1 -outline-offset-1 outline-transparent transition-colors', focused && 'outline-primary', selected && 'bg-primary/5 outline-2 outline-primary')}>
      <Button
        variant="ghost"
        disabled={busy}
        aria-label={peopleText(copy.openInfo, { name: label })}
        aria-describedby={`recognition-${group.personId}-state`}
        onClick={(event) => onSelect({ toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })}
        onDoubleClick={onOpen}
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); onOpen() }
          if (event.key === ' ') { event.preventDefault(); onSelect({ toggle: true }) }
        }}
        title={copy.openPhotosHint}
        className="h-auto w-full flex-col items-stretch gap-0 overflow-hidden rounded-[inherit] p-0 text-left hover:bg-muted/40 focus-visible:ring-2"
      >
        <span className="relative block aspect-square w-full bg-muted">
          {group.coverUrl ? <img src={group.coverUrl} alt="" loading="lazy" draggable={false} className="size-full object-cover" /> : <span className="flex size-full items-center justify-center text-muted-foreground"><Icon className="size-8" /></span>}
          {animal && <span className="absolute right-2 top-2 rounded-md bg-background/90 px-2 py-1 text-xs font-medium text-foreground">{group.kind === 'cat' ? copy.cat : copy.dog}</span>}
        </span>
        <span className="flex min-w-0 flex-col gap-1 px-3 pb-2 pt-3">
          <span className="truncate text-sm font-medium">{label}</span>
          <span className="truncate text-xs text-muted-foreground">{peopleText(copy.faceCount, { count: group.faceCount })}</span>
        </span>
      </Button>
      <Checkbox
        checked={selected}
        disabled={busy}
        onCheckedChange={() => onSelect({ toggle: true })}
        aria-label={peopleText(copy.selectPersonLabel, { name: label })}
        className="absolute left-2 top-2 size-5 border-border bg-background shadow-sm"
      />
      <div className="flex min-w-0 items-center justify-between gap-1 px-3 pb-2">
        <span id={`recognition-${group.personId}-state`} className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          {group.state === 'confirmed' && <CheckCircle2 className="size-3.5 shrink-0" />}
          {group.state === 'hidden' && <EyeOff className="size-3.5 shrink-0" />}
          <span className="truncate">{state}</span>
        </span>
        <Button variant="ghost" size="icon-sm" aria-label={`${copy.openPhotos} · ${label}`} title={copy.openPhotos} disabled={busy} onClick={onOpen} className="shrink-0 text-muted-foreground hover:text-foreground">
          <ChevronRight />
        </Button>
      </div>
    </div>
  )
}
