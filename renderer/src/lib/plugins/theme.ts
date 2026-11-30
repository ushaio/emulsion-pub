const HOST_TOKEN_NAMES = [
  'background',
  'foreground',
  'card',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'scrollbar-thumb',
  'scrollbar-thumb-hover',
  'font-mono',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'border',
  'input',
  'ring',
  'destructive',
  'radius',
] as const

export function readHostTokens(): Record<string, string> {
  const styles = getComputedStyle(document.documentElement)
  const tokens: Record<string, string> = {}
  for (const name of HOST_TOKEN_NAMES) {
    const value = styles.getPropertyValue(`--${name}`).trim()
    if (value) tokens[name] = value
  }
  // Tailwind 的 `@theme inline` 会把字体栈直接内联进 utility，`--font-sans` 不一定
  // 留在 `:root` 上，所以字体以根元素当下真正生效的 font-family 为准。
  const fontFamily = styles.fontFamily.trim()
  if (fontFamily) tokens['font-sans'] = fontFamily
  return tokens
}

