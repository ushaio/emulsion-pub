/**
 * ThemeContext 适配器 — 对齐 web 端 useTheme() 接口。
 * 实际主题状态来自 desktop usePreferences。
 *
 * ThemeAppearance 把主题状态写到 <html> 上：
 *
 * - `class="dark"`：明暗模式，index.css 的两套 Nova token 由它切换。
 * - `data-night-palette`：配色风格。`neutral` = 默认黑白；`gold` =
 *   index.css 里 `.dark[data-night-palette='gold']` 的金色夜间配色（逐值对齐 web 端
 *   「Midnight Vernissage」：近黑底 + 金色强调 + 浅灰正文），只对深色生效；`color` =
 *   彩色主题，`:root[data-night-palette='color']` 与 `.dark[data-night-palette='color']`
 *   两套值在浅色与深色下都生效。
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
