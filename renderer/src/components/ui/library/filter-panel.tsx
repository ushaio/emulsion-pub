import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useState, type ReactNode } from 'react'
import { Check, ChevronDown, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Toggle } from '@/components/ui/toggle'
import './filter-panel.css'

export function LibraryFilterPanel({ title, hint, count, chips, clearLabel, closeLabel, doneLabel, onClear, onClose, children }: {
  title: string
  hint: string
  count: number
  chips: { key: string; label: string; remove: () => void }[]
  clearLabel: string
  closeLabel: string
  doneLabel: string
  onClear: () => void
  onClose: () => void
  children: ReactNode
}) {
  return <>
    <header className="library-filter-header">
      <div>
        <h2>{title}{count > 0 && <span className="library-filter-count">{count}</span>}</h2>
        <p>{hint}</p>
      </div>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={closeLabel} onClick={onClose}><X /></Button>
    </header>
    {chips.length > 0 && <ScrollArea className="max-h-[78px] shrink-0" contentClassName="library-filter-selected" aria-live="polite">
      {chips.map(chip => <Button key={chip.key} type="button" variant="secondary" size="xs" title={chip.label}
        aria-label={`${clearLabel}: ${chip.label}`} onClick={chip.remove}>
        <span>{chip.label}</span><X aria-hidden="true" />
      </Button>)}
    </ScrollArea>}
    <ScrollArea className="min-h-0 flex-1" contentClassName="px-4 pb-2.5" viewportClassName="overscroll-contain">{children}</ScrollArea>
    <footer className="library-filter-footer">
      <Button type="button" variant="ghost" size="sm" disabled={count === 0} onClick={onClear}>{clearLabel}</Button>
      <Button type="button" size="sm" onClick={onClose}>{doneLabel}</Button>
    </footer>
  </>
}

export function LibraryFilterSection({ title, children }: { title: string; children: ReactNode }) {
  return <section className="library-filter-row" aria-label={title}>
    <h3>{title}</h3><div className="library-filter-controls">{children}</div>
  </section>
}

export function LibraryFilterOption({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return <Toggle type="button" size="sm" pressed={active} onPressedChange={onClick} title={typeof children === 'string' ? children : undefined} className="library-filter-option">
    <span>{children}</span><Check aria-hidden="true" className={active ? 'size-3' : 'invisible size-3'} />
  </Toggle>
}

export function LibraryFilterDisclosure({ title, hint, active, children }: { title: string; hint: string; active: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(active)
  useEffect(() => { if (active) setOpen(true) }, [active])
  return <details className="library-filter-disclosure" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <span>{title}{active && <span className="library-filter-active-dot" />}</span>
      <span className="library-filter-disclosure-hint">{hint}</span>
      <ChevronDown className="size-3.5" aria-hidden="true" />
    </summary>
    <div>{children}</div>
  </details>
}
