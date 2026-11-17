// 系统设置 · 资源库 · 以图搜图
//
// 这里只决定一件事：资源库里右键一张照片、点「以图搜索」时，默认用哪套方案找相似图。
// 两套方案并存、互不替代：
//   1. 语义向量（embedding）：把图像编成向量做最近邻，找「内容相似」的照片，需要本地模型
//      与索引，首次较慢，但能跨构图 / 色调命中同一主题（见 LocalEmbeddingSettings）。
//   2. 感知哈希（pHash）：只比较 64 位指纹的汉明距离，专治「同一张图的副本 / 再压缩 /
//      不同尺寸导出」，无需模型与索引、即时可用（见 local_library/near_duplicate.go）。
// 选择持久化在 preferences.libraryImageSearchScheme，资源库工作台读取它决定查询走
// semantic.assetId 还是 phashSimilar.assetId。

import { Check } from 'lucide-react'

import { usePreferences, type LibraryImageSearchScheme } from '@/store/preferences'
import { Section } from './shared'

interface SchemeOption {
  value: LibraryImageSearchScheme
  title: string
  subtitle: string
  points: string[]
}

const SCHEME_OPTIONS: SchemeOption[] = [
  {
    value: 'semantic',
    title: '语义向量（Embedding）',
    subtitle: '找「内容相似」的照片',
    points: [
      '用本地模型把图像编成向量做最近邻',
      '跨构图、跨色调也能找到同一主题',
      '需要先下载模型并建索引，首次较慢',
    ],
  },
  {
    value: 'phash',
    title: '感知哈希（pHash）',
    subtitle: '找「近乎同一张」的副本',
    points: [
      '只比较 64 位指纹的汉明距离',
      '专治重复导入 / 再压缩 / 不同尺寸导出',
      '无需模型与索引，即时可用',
    ],
  },
]

export function ImageSearchTab() {
  const scheme = usePreferences((state) => state.libraryImageSearchScheme)
  const setScheme = usePreferences((state) => state.setLibraryImageSearchScheme)

  return (
    <div className="space-y-6">
      <Section
        title="以图搜图方案"
        description="资源库里右键一张照片选择「以图搜索」时，用哪套方案找相似图。两种方案并存、互不替代，随时可切换。"
      >
        <div role="radiogroup" aria-label="以图搜图方案" className="grid gap-3 sm:grid-cols-2">
          {SCHEME_OPTIONS.map((option) => {
            const active = scheme === option.value
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setScheme(option.value)}
                className="group relative flex flex-col gap-2 rounded-xl border p-4 text-left transition-colors"
                style={{
                  borderColor: active ? 'var(--primary)' : 'var(--border)',
                  backgroundColor: active ? 'color-mix(in srgb, var(--primary) 6%, transparent)' : 'var(--background)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>{option.title}</span>
                  <span
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border"
                    style={{
                      borderColor: active ? 'var(--primary)' : 'var(--border)',
                      backgroundColor: active ? 'var(--primary)' : 'transparent',
                    }}
                  >
                    {active && <Check size={11} className="text-white" />}
                  </span>
                </div>
                <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{option.subtitle}</span>
                <ul className="mt-1 space-y-1">
                  {option.points.map((point) => (
                    <li key={point} className="flex gap-1.5 text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                      <span className="mt-[3px] h-1 w-1 shrink-0 rounded-full" style={{ backgroundColor: 'var(--muted-foreground)' }} />
                      {point}
                    </li>
                  ))}
                </ul>
              </button>
            )
          })}
        </div>
        <p className="text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
          当前：<span style={{ color: 'var(--foreground)' }}>{scheme === 'phash' ? '感知哈希（pHash）' : '语义向量（Embedding）'}</span>
          {scheme === 'phash'
            ? '。切换后无需等待索引，右键「以图搜索」立即按指纹找副本。'
            : '。需要先在「语义检索」里下载模型并建好索引，右键「以图搜索」才可用。'}
        </p>
      </Section>
    </div>
  )
}
