import { Monitor, Moon, Sun } from 'lucide-react'
import { usePreferences, type NightPalette } from '@/store/preferences'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Section, SettingRow } from './shared'

/**
 * 外观：明暗模式 + 深色配色族。
 *
 * 强调色（accent）已随 shadcn Nova 迁移整体废弃，这里不再有配色选择器；
 * 「深色配色」只是切换 nightPalette —— neutral 是 Nova 默认黑白，gold 对齐 web 端
 * 夜间「Midnight Vernissage」的金色文字与强调色，浅色模式不受影响。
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
  ]

  return (
    <Section title={zh ? '外观' : 'Appearance'} description={zh ? '明暗模式与深色配色。' : 'Light/dark mode and dark palette.'}>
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
        title={zh ? '深色配色' : 'Dark palette'}
        description={zh ? '深色模式下强调色与底色的配色（强调转金、正文浅灰）；浅色模式恒为黑白。' : 'Accent and surface colors in dark mode (gold accents, light-grey text). Light mode is always monochrome.'}
      >
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={nightPalette}
          onValueChange={(next) => {
            if (next) setNightPalette(next as NightPalette)
          }}
          aria-label={zh ? '深色配色' : 'Dark palette'}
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
