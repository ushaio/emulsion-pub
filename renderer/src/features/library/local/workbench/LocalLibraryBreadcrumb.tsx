import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function LocalLibraryBreadcrumb({ segments, rootCount, sourcePath, label, onOpen }: {
  segments: string[]
  rootCount: number
  sourcePath: boolean
  label: string
  onOpen: (relativePath: string) => void
}) {
  return (
    <nav aria-label={label} title={segments.join(' > ')} className="min-w-0">
      <ol className="flex min-w-0 items-center whitespace-nowrap">
        {segments.map((segment, index) => {
          const last = index === segments.length - 1
          const navigable = index >= rootCount - 1 && (!last || sourcePath)
          const relativePath = segments.slice(rootCount, index + 1).join('/')
          return (
            <li key={`${index}-${segment}`} className="flex min-w-0 items-center">
              {index > 0 && <ChevronRight aria-hidden="true" size={10} className="shrink-0 opacity-45" />}
              {navigable ? (
                <Button type="button" variant="ghost" size="none" title={segment}
                  onClick={() => onOpen(relativePath)}
                  className={`h-6 min-w-0 shrink truncate rounded-sm px-0.5 text-left text-[length:inherit] text-inherit underline-offset-2 hover:underline focus-visible:underline focus-visible:ring-1 focus-visible:ring-inset ${last ? 'font-medium text-foreground' : 'font-normal'}`}>
                  <span className="truncate">{segment}</span>
                </Button>
              ) : (
                <span aria-current={last ? 'location' : undefined} className={`min-w-0 truncate ${last ? 'font-medium text-foreground' : ''}`}>{segment}</span>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
