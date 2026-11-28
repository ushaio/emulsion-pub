/**
 * LanguageContext 适配器 — 对齐 web 端 useLanguage() 接口（locale + setLocale + t）。
 * 语言状态来自 desktop usePreferences，翻译用 web 的 dictionaries。
 */
'use client'

import { createContext, useContext, useCallback, useEffect, useMemo } from 'react'
import { usePreferences } from '@/store/preferences'
import { syncUiLanguageToNative } from '@/lib/desktop/app-close-guard'
import { dictionaries, detectSystemLocale, t as tFn, type Locale } from '@/lib/i18n'
import type { TranslationTree } from '@/lib/i18n/types'

function resolveTranslation(source: TranslationTree, path: string): string | undefined {
  let current: TranslationTree | string = source
  for (const key of path.split('.')) {
    if (typeof current === 'string') return undefined
    if (!(key in current)) return undefined
    const nextValue: TranslationTree[string] = current[key]
    if (typeof nextValue !== 'string' && typeof nextValue !== 'object') return undefined
    current = nextValue
  }
  return typeof current === 'string' ? current : undefined
}

type LanguageContextType = {
  locale: Locale
  setLocale: (locale: Locale) => void
  lang: Locale
  t: (key: string) => string
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined)

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const language = usePreferences(state => state.language)
  const setLanguage = usePreferences(state => state.setLanguage)
  // 偏好尚未落盘时跟随系统语言（非中文系统一律英文）。
  const locale = (language || detectSystemLocale()) as Locale

  // 托盘菜单与 tooltip 长在 Go 侧，语言变化时推过去更新一次（见 app_tray.go）。
  useEffect(() => {
    syncUiLanguageToNative(locale)
  }, [locale])

  const setLocale = useCallback((next: Locale) => {
    setLanguage(next)
  }, [setLanguage])

  const t = useCallback((path: string): string => {
    const localized = resolveTranslation(dictionaries[locale], path)
    if (localized !== undefined) return localized
    const fallback = resolveTranslation(dictionaries.en, path)
    return fallback ?? path
  }, [locale])

  const value = useMemo(() => ({ locale, setLocale, lang: locale, t }), [locale, setLocale, t])

  return (
    <LanguageContext.Provider value={value}>
      {children}
    </LanguageContext.Provider>
  )
}

export function useLanguage() {
  const context = useContext(LanguageContext)
  if (context === undefined) {
    // 兜底：未包裹 Provider 时直接用系统语言 + preferences 之外的单机翻译函数
    const fallbackLocale = detectSystemLocale()
    return { locale: fallbackLocale, setLocale: () => {}, lang: fallbackLocale, t: (k: string) => tFn(k, fallbackLocale) }
  }
  return context
}
