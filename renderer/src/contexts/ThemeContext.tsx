/**
 * ThemeContext 适配器 — 对齐 web 端 useTheme() 接口。
 * 实际主题状态来自 desktop usePreferences。
 *
 * ThemeAppearance 把主题状态写到 <html> 上：
 *
 * - `class="dark"`：明暗模式，index.css 的两套 Nova token 由它切换。
 * - `data-night-palette`：深色模式下的配色族。`neutral` = 默认黑白；`gold` =
 *   index.css 里 `.dark[data-night-palette='gold']` 的金色夜间配色（逐值对齐 web 端
 *   「Midnight Vernissage」：近黑底 + 金色强调 + 浅灰正文）。只对深色生效，浅色下由 CSS 选择器忽略。
 * - 配色族（data-accent）已在 2026-10 的 shadcn Nova 迁移中废弃：
 *   全站改为 Nova 默认 neutral，明暗之外不再有强调色维度。
 */
import { usePreferences } from '@/store/preferences'
import { useLayoutEffect, useSyncExternalStore } from 'react'

function subscribeSystemTheme(callback: () => void) {
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  media.addEventListener('change', callback)
  return () => media.removeEventListener('change', callback)
}

export function useTheme() {
  const theme = usePreferences(state => state.theme)
  const systemTheme = useSyncExternalStore<'light' | 'dark'>(
    subscribeSystemTheme,
    () => window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    () => 'light',
  )
  const resolvedTheme = theme === 'system' ? systemTheme : theme

  return { theme, resolvedTheme }
}

export function ThemeAppearance() {
  const { resolvedTheme } = useTheme()
  const nightPalette = usePreferences((state) => state.nightPalette)

  useLayoutEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', resolvedTheme === 'dark')
    root.classList.toggle('light', resolvedTheme === 'light')
    root.dataset.nightPalette = nightPalette
  }, [resolvedTheme, nightPalette])

  return null
}
