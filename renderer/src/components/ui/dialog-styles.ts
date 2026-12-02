export const dialogSurface = 'rounded-2xl border border-border/60 bg-popover text-popover-foreground shadow-xl ring-1 ring-foreground/5'

export const dialogContentLayout = 'fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-5 p-5 text-sm outline-none'

export const dialogMotion = 'duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:animate-none'

export const overlayScrim = 'desktop-modal-scrim fixed inset-0 isolate z-50 bg-black/15 duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 motion-reduce:animate-none'

export const dialogScrim = `${overlayScrim} backdrop-blur-[3px]`

export const dialogHeader = 'flex flex-col gap-1.5 text-left'

export const dialogTitle = 'cn-font-heading text-base font-semibold tracking-tight text-foreground'

export const dialogDescription = 'text-ui-sm leading-relaxed text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground'

export const dialogFooter = 'flex flex-wrap items-center justify-end gap-2 [&>button]:h-9 [&>button]:px-4'

export const dialogMedia = 'inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary [&>svg]:size-5'

export const dialogMediaTones = {
  default: '',
  destructive: 'bg-destructive/10 text-destructive',
} as const
