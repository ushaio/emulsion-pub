import { Database, HardDrive, Sparkles } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { ComponentType } from 'react'
import { WechatIcon } from '@/components/icons/WechatIcon'
import { t } from '@/lib/i18n'
import { FadeIn, SlideUp } from '@/lib/ui/motion-presets'

// 图标沿用 `LibraryEmptyState` / `LibraryDetailsPanel` 的同一约定（lucide 图标，
// 或任何只吃 `size` / `className` 的组件）：这里要混用 lucide 与自绘的 WechatIcon
// （lucide 没有微信 glyph），不写成裸数组才不会在渲染处因联合类型报错。
interface BrandPoint {
  icon: LucideIcon | ComponentType<{ size?: number | string; className?: string }>
  text: string
}

// 与官网现行定位保持一致：本地优先的创作与排版工作台（见 mo-gallery-offical 的
// site-i18n 字典：hero / home.platforms.desktop / download / pricing.client）。
const BRAND_POINTS: Record<'zh' | 'en', BrandPoint[]> = {
  zh: [
    { icon: HardDrive, text: '本地优先：原片与文稿留在磁盘，离线可用' },
    { icon: Sparkles, text: '创作与出版：故事、Zine 画册，AI 可选辅助' },
    { icon: Database, text: '云端发布：挂载 S3 / WebDAV，一键发布到站点' },
    { icon: WechatIcon, text: '公众号素材：绑定后上传与管理永久 / 临时素材' },
  ],
  en: [
    { icon: HardDrive, text: 'Local-first: originals and drafts stay on your own disk' },
    { icon: Sparkles, text: 'Creation: stories and Zine spreads, optional AI help' },
    { icon: Database, text: 'Publishing: mount S3 / WebDAV, publish in one click' },
    { icon: WechatIcon, text: 'Official account assets: upload and manage WeChat assets' },
  ],
}

interface AuthBrandPanelProps {
  language: 'zh' | 'en'
}

export function AuthBrandPanel({ language }: AuthBrandPanelProps) {
  return (
    <aside className="relative hidden w-[44%] xl:w-[46%] shrink-0 flex-col justify-between overflow-hidden bg-[#0c0d11] p-10 xl:p-12 text-white select-none lg:flex">
      {/* 纯净克制的暗色柔光背景 */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage:
            'radial-gradient(55% 45% at 85% 10%, rgba(212,175,55,0.12), transparent 70%), radial-gradient(50% 50% at 10% 90%, rgba(212,175,55,0.06), transparent 70%)',
        }}
      />

      {/* 顶部 Logo 标识 */}
      <FadeIn className="relative flex items-center gap-3">
        {/* 直接露出 logo 本体，不再套外部方框（边框 + 半透明底板） */}
        <img
          src="/logo.png"
          alt="Emulsion"
          className="h-10 w-10 shrink-0 object-contain"
        />
        <div>
          <p className="font-serif text-lg font-medium tracking-wide text-white/90">Emulsion</p>
          <p className="text-[10px] uppercase tracking-[0.25em] text-white/40">Desktop</p>
        </div>
      </FadeIn>

      {/* 核心标语与要点列表（保持原版简洁纯粹的结构） */}
      <SlideUp className="relative max-w-sm xl:max-w-md">
        <h2 className="mb-6 font-serif text-3xl xl:text-[34px] font-light leading-snug tracking-tight text-white/90">
          {t('admin.brand_tagline', language)}
        </h2>
        <ul className="space-y-4 text-sm text-white/60">
          {BRAND_POINTS[language].map(({ icon: Icon, text }) => (
            <li key={text} className="group flex items-center gap-3.5 transition-colors duration-200 hover:text-white/90">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[#d4af37]/20 bg-[#d4af37]/10 text-[#d4af37] transition-all duration-200 group-hover:border-[#d4af37]/40 group-hover:bg-[#d4af37]/15">
                <Icon className="h-3.5 w-3.5" />
              </span>
              <span className="leading-normal">{text}</span>
            </li>
          ))}
        </ul>
      </SlideUp>

      {/* 底部简洁标记 */}
      <FadeIn className="relative flex items-center justify-between text-[11px] text-white/30">
        <span className="tracking-[0.2em] uppercase">Emulsion Desktop</span>
      </FadeIn>
    </aside>
  )
}
