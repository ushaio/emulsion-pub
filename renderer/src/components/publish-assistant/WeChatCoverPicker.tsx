import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'

export function WeChatCoverPicker({ value, candidates, onChange }: {
  value: string
  candidates: string[]
  onChange: (url: string) => void
}) {
  return <div className="flex flex-wrap gap-2">
    {candidates.map((url, index) => (
      <button key={url} type="button" title={url} aria-pressed={value === url}
        aria-label={`选择第 ${index + 1} 张候选封面`}
        className={cn('relative size-12 overflow-hidden rounded-md border bg-muted', value === url && 'border-primary ring-2 ring-primary/30')}
        onClick={() => onChange(url)}>
        <img src={url} alt="" loading="lazy" className="size-full object-cover" />
        {value === url && <Check className="absolute bottom-0 right-0 size-4 rounded-tl bg-primary p-0.5 text-primary-foreground" aria-hidden />}
      </button>
    ))}
  </div>
}
