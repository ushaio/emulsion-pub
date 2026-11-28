/**
 * 临时预览：「大图浏览」两种占位范围的版式核对。
 *
 * 套真实的 `PhotoPreviewFrame`（大图浮层）与 `LibraryPersonalizationTab`（设置项），
 * 外围按资源库的真实骨架搭一份：236px 来源栏 + 浏览区 `<main class="relative">` +
 * 右侧信息栏。浏览区用真实的 `data-library-browse-region` 标记 —— 浮层是否收进
 * 这一列，判据就是这个标记（见 components/ui/browse-area.tsx）。
 *
 * URL 参数：
 *   ?scope=window|browse-area   预置设置值
 *   &open=1                     进页面就打开大图
 *   &panel=settings             改为渲染设置页那一栏
 *
 * 核对完成后本文件与 lightbox-scope-preview.html 一起删除。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import React from 'react'
import { createRoot } from 'react-dom/client'

import { ThemeAppearance } from '@/contexts/ThemeContext'
import { PhotoPreviewFrame } from '@/components/admin/PhotoPreviewFrame'
import { LibraryPersonalizationTab } from '@/pages/settings/LibraryPersonalizationTab'
import { usePreferences } from '@/store/preferences'
import '../index.css'

usePreferences.persist.setOptions({ name: 'mo-gallery-lightbox-scope-preview' })

const params = new URLSearchParams(window.location.search)
const OPEN = params.get('open') === '1'
const PANEL = params.get('panel') === 'settings'

usePreferences.setState({
  theme: params.get('theme') === 'dark' ? 'dark' : 'light',
  libraryLightboxScope: params.get('scope') === 'browse-area' ? 'browse-area' : 'window',
})

const IMAGE = 'https://www.bing.com/th?id=OHR.MumblesSwansea2026_ZH-CN5419531039_480x360.jpg'

const copy = {
  zoomOut: '缩小',
  resetZoom: '适应窗口',
  zoomIn: '放大',
  close: '关闭',
  previous: '上一张',
  next: '下一张',
  loading: '加载中…',
}

function MockGrid() {
  return (
    <div className="grid grid-cols-4 gap-2 p-3">
      {Array.from({ length: 16 }, (_, index) => (
        <div key={index} className="aspect-square rounded-lg" style={{ backgroundColor: 'var(--muted)' }} />
      ))}
    </div>
  )
}

function LibraryMock() {
  return (
    <div className="flex h-screen min-h-0" style={{ backgroundColor: 'var(--background)' }}>
      <aside className="flex w-[236px] shrink-0 flex-col gap-2 border-r border-border/70 bg-card/75 p-3">
        <div className="text-xs font-medium">来源栏</div>
        <MockGrid />
      </aside>

      <div className="flex min-h-0 flex-1">
        <main data-library-browse-region="" className="relative flex min-w-0 flex-1 flex-col">
          <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border/60 px-3 text-xs text-muted-foreground">
            筛选条（浏览区的一部分）
          </div>
          <ScrollArea className="min-h-0 flex-1" orientation="both">
            <MockGrid />
          </ScrollArea>
          <div className="flex h-8 shrink-0 items-center border-t border-border/60 px-3 text-[11px] text-muted-foreground">
            状态栏 · 16 张
          </div>

          {OPEN && (
            <PhotoPreviewFrame
              title="Mumbles · 示例照片"
              subtitle="preview / lightbox-scope"
              originalSrc={IMAGE}
              alt="示例照片"
              copy={copy}
              onClose={() => undefined}
              preferOriginal
              hasPrevious
              hasNext
            />
          )}
        </main>

        <aside className="flex w-[300px] shrink-0 flex-col border-l border-border/70 bg-card/60 p-3">
          <div className="text-xs font-medium">信息栏</div>
          <MockGrid />
        </aside>
      </div>
    </div>
  )
}

function SettingsMock() {
  return (
    <ScrollArea className="h-screen" contentClassName="p-8" orientation="both" style={{ backgroundColor: 'var(--background)' }}>
      <LibraryPersonalizationTab />
    </ScrollArea>
  )
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeAppearance />
    {PANEL ? <SettingsMock /> : <LibraryMock />}
  </React.StrictMode>,
)
