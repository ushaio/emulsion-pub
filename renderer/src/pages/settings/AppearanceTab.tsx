import { Monitor, Moon, Sun } from 'lucide-react'
import { usePreferences, type NightPalette } from '@/store/preferences'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Section, SettingRow } from './shared'

/**
 * 外观：明暗模式 + 配色风格。
 *
 * 强调色选择器已随 shadcn Nova 迁移废弃，现在由 nightPalette 提供三套配色：
 * neutral 是 Nova 默认黑白；gold 对齐 web 端夜间「Midnight Vernissage」的金色
 * 文字与强调色（仅深色生效）；color 是浅色与深色模式都生效的彩色主题。
 */
export function AppearanceTab() {
  const { theme, setTheme, nightPalette, setNightPalette, language } = usePreferences()
  const zh = language === 'zh'

  const themeChoices = [
    { value: 'light' as const, label: zh ? '浅色' : 'Light', icon: Sun },
    { value: 'dark' as const, label: zh ? '深色' : 'Dark', icon: Moon },
    { value: 'system' as const, label: zh ? '跟随系统' : 'System', icon: Monitor },
  ]

  const nightChoices: { value: NightPalette; label: string }[] = [
    { value: 'neutral', label: zh ? '黑白' : 'Mono' },
    { value: 'gold', label: zh ? '金色' : 'Gold' },
    { value: 'color', label: zh ? '彩色' : 'Color' },
  ]

  return (
    <Section title={zh ? '外观' : 'Appearance'} description={zh ? '明暗模式与配色风格。' : 'Light/dark mode and color palette.'}>
      <SettingRow title={zh ? '明暗外观' : 'Appearance'}>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={theme}
          onValueChange={(next) => {
            if (next) setTheme(next as 'light' | 'dark' | 'system')
          }}
          aria-label={zh ? '明暗外观' : 'Appearance'}
          className="gap-1"
        >
          {themeChoices.map(({ value, label, icon: Icon }) => (
            <ToggleGroupItem key={value} value={value} aria-label={label} className="gap-1.5 px-2.5">
              <Icon className="size-3.5" aria-hidden="true" />
              <span className="text-ui-sm">{label}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </SettingRow>
      <SettingRow
        title={zh ? '配色风格' : 'Color palette'}
        description={zh ? '黑白保持纯灰阶；金色在深色模式使用暖金强调；彩色在浅色与深色模式下都生效。' : 'Mono stays grayscale; gold adds warm gold accents in dark mode; color tints both light and dark mode.'}
      >
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={nightPalette}
          onValueChange={(next) => {
            if (next) setNightPalette(next as NightPalette)
          }}
          aria-label={zh ? '配色风格' : 'Color palette'}
          className="gap-1"
        >
          {nightChoices.map(({ value, label }) => (
            <ToggleGroupItem key={value} value={value} aria-label={label} className="px-2.5">
              <span className="text-ui-sm">{label}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </SettingRow>
    </Section>
  )
}
