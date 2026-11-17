'use client'

/**
 * 小红书笔记预览：**笔记预览**（笔记详情页）与**封面预览**（「发现」页信息流）两种视图。
 *
 * 结构、层级与**文字**全部照小红书创作服务平台「预览效果」的组件 DOM 复刻，不自造内容：
 *   - 切换项文案：`笔记预览` / `封面预览`；
 *   - 笔记预览：`.note-preview-header`（`.phone-top` + `.phone-nav` 头像 / 昵称）→ `.image-area`
 *     → 轮播（圆点在**图下方**）+ `.index`「1/3」+ 左右箭头 → `.title` → `.info > p`（正文）→
 *     `.cmts`（「编辑于 …」）→ `.input`（头像 + 空胶囊）→ `.comment` → `.image-footer`。
 *     参考里没有「关注」按钮、也没有「赞 / 收藏 / 评论」底栏、没有「说点什么」文案，本组件不再添加。
 *   - 封面预览：`.cover > .topbar + .content(.left / .right) + .bottom`；两列共 6 张卡，卡片是
 *     `.single-note > .cover + .info-container(.title > .ellipsis / .info > .left1 + .like)`，
 *     封面比例由行内变量给出（0.75 = 3:4、1 = 1:1），示例卡片的封面是 `.blank`（无图）；
 *     示例卡片标题原样为 `示例笔记标题1` / `2` / `3` / `4`（**不带空格**），作者 `用户名`，
 *     点赞数 `0`。
 *
 * 唯一的数据替换：参考里的「本文」那张卡用的是创作页正在编辑的笔记（标题 `1231`、作者
 * `momo`、正文 `312312312`），这里换成发布助手里选中的草稿标题、正文与当前账号昵称/头像 ——
 * 结构、类名、比例、其余文案一字不改。
 *
 * 拿不到、也不编造的部分（已登记 D-X1）：
 *   - `.topbar` / `.bottom` 在参考 DOM 里是空 div（手机状态条、分类「关注/发现/附近」、频道
 *     「推荐/穿搭/…」与底部 tab 全部来自样式表背景图），因此本组件只留同高度的空条，不画假文字。
 *   - 参考 CSS 尚未取得，尺寸/间距/色值按截图实测与参考结构给近似值，全部集中在
 *     index.css 的 `.xhs-*` 区块；拿到原样式后可逐条替换而不动组件。
 *   - 详情页按图片原始比例显示，预览统一 3:4，保证轮播箭头/圆点的几何稳定。
 *
 * 主题：根节点挂 `data-xhs-theme`，变量在 `[data-xhs-theme]` 上（与公众号预览的
 * `data-wechat-theme` 同一套机制）。
 */
import { useState, type CSSProperties } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Heart,
  Home,
  Image as ImageIcon,
  MessageCircle,
  ShoppingBag,
  User,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import { useTheme } from '@/contexts/ThemeContext'
import { cn } from '@/lib/utils'

/** 小红书图文的平台上限；超出部分在创作页会被截断，复制粘贴前就该看到。 */
export const XHS_TITLE_LIMIT = 20
export const XHS_BODY_LIMIT = 1000
export const XHS_IMAGE_LIMIT = 18

/** `note` = 笔记详情页；`cover` = 「发现」页信息流。 */
export type XhsPreviewView = 'note' | 'cover'

/** `#话题` / `#话题[话题]#`：小红书正文里的话题是蓝色可点文本。 */
const TOPIC_RE = /(#[^\s#]+)/g

/**
 * 封面预览里的示例卡片（左列 2 张 + 右列 3 张，本文那张占左列首格）。
 * 标题与封面比例照参考 DOM 原样：0.75 = 3:4、1 = 1:1。
 */
const SAMPLE_LEFT = [
  { title: '示例笔记标题2', ratio: 0.75 },
  { title: '示例笔记标题4', ratio: 1 },
]
const SAMPLE_RIGHT = [
  { title: '示例笔记标题1', ratio: 1 },
  { title: '示例笔记标题3', ratio: 0.75 },
  { title: '示例笔记标题1', ratio: 1 },
]

/**
 * 手机外壳里的三条：顶部分类、二级频道、底部 tab（文案与顺序取自参考截图；
 * 参考实现里它们是样式表背景图，DOM 里只有空 div）。
 */
const FEED_TABS = ['关注', '发现', '附近']
const FEED_CHANNELS = ['推荐', '穿搭', '旅行', '动漫', '直播']
const FEED_BOTTOM_TABS = [
  { label: '首页', icon: Home },
  { label: '购物', icon: ShoppingBag },
  { label: '消息', icon: MessageCircle },
  { label: '我', icon: User },
]

/** 状态条：时间 + 信号 / 电量（装饰，对应参考里的手机系统条）。 */
function PhoneStatusBar() {
  return (
    <div className="xhs-cover__status" aria-hidden="true">
      <span className="xhs-cover__time">9:41</span>
      <span className="xhs-cover__signals">
        <i />
        <i />
        <i />
        <span className="xhs-cover__battery" />
      </span>
    </div>
  )
}

export interface XhsNotePreviewProps {
  title: string
  /** 正文纯文本（`\n` 分段）：小红书不渲染富文本，这里也按纯文本给。 */
  body: string
  /** 图片按发布顺序，第一张即封面 */
  images: string[]
  accountName: string
  accountAvatarUrl?: string
  /** 「编辑于」后面的时间文案（如「3 小时前」）；不传则不显示该行。仅笔记预览使用 */
  metaLabel?: string
  view?: XhsPreviewView
  className?: string
}

/** 正文一行：行内高亮话题，其余原样。 */
function BodyLine({ line }: { line: string }) {
  if (!line.trim()) return <div className="xhs-note__blank-line" aria-hidden="true" />
  return (
    <p>
      {line.split(TOPIC_RE).map((part, index) =>
        part.startsWith('#') ? (
          <span key={index} className="xhs-topic">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </p>
  )
}

/** 头像：有地址用图，没有就用昵称首字兜底。 */
function Avatar({ name, url, className }: { name: string; url?: string; className: string }) {
  if (url) return <img src={url} alt="" referrerPolicy="no-referrer" className={className} />
  return <span className={cn(className, 'xhs-avatar-fallback')}>{(name || '?').trim().slice(0, 1)}</span>
}

/**
 * 一张信息流卡片，对应参考 DOM 的 `.single-note`：
 * `.cover`（本文是图，示例是 `.blank`）→ `.info-container`（`.title` 单行省略 → `.info`
 * 里 `.left1`（头像 + 昵称）与 `.like`（♥ 0））。
 */
function SingleNote({
  title,
  name,
  ratio,
  imageUrl,
  avatarUrl,
  sample,
}: {
  title: string
  name: string
  ratio: number
  imageUrl?: string
  avatarUrl?: string
  sample?: boolean
}) {
  return (
    <article
      className="xhs-card"
      style={{ '--xhs-card-ratio': ratio } as CSSProperties}
      aria-hidden={sample || undefined}
    >
      <div className="xhs-card__cover">
        {imageUrl ? (
          <img src={imageUrl} alt="" className="xhs-card__img" />
        ) : (
          <span className="xhs-card__blank" />
        )}
      </div>
      <div className="xhs-card__title">{title}</div>
      <div className="xhs-card__meta">
        {avatarUrl ? (
          <img src={avatarUrl} alt="" className="xhs-card__avatar" />
        ) : (
          <span className={cn('xhs-card__avatar', sample && 'xhs-card__avatar--blank')}>
            {sample ? <User aria-hidden /> : null}
          </span>
        )}
        <span className="xhs-card__name">{name}</span>
        <span className="xhs-card__like">
          <Heart aria-hidden />
          0
        </span>
      </div>
    </article>
  )
}

export function XhsNotePreview({
  title,
  body,
  images,
  accountName,
  accountAvatarUrl,
  metaLabel,
  view = 'note',
  className,
}: XhsNotePreviewProps) {
  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === 'dark'
  const [index, setIndex] = useState(0)

  const count = images.length
  // 换文章时图片变少不该越界：取模比在 effect 里 setState 更省事，也不会闪一下。
  const current = count === 0 ? 0 : Math.min(index, count - 1) % count
  const themeAttrs = { 'data-xhs-theme': isDark ? 'dark' : 'light' }
  const lines = body.split('\n')
  const hasBody = body.trim().length > 0

  if (view === 'cover') {
    return (
      <div {...themeAttrs} className={cn('xhs-cover', className)}>
        {/* 手机外壳：参考实现里状态条 / 顶部分类 / 频道 / 底部 tab 都是样式表背景图（DOM 的
            `.topbar`、`.bottom` 是空 div），只留空条就剩一张白卡、看不出「在信息流里」的样子，
            所以这里按参考截图的同一份文案与顺序把它们画成静态结构（不可交互）。 */}
        <PhoneStatusBar />
        <div className="xhs-cover__tabs" aria-hidden="true">
          {FEED_TABS.map((tab) => (
            <span key={tab} className={cn('xhs-cover__tab', tab === '发现' && 'is-active')}>
              {tab}
            </span>
          ))}
        </div>
        <div className="xhs-cover__channels" aria-hidden="true">
          {FEED_CHANNELS.map((channel) => (
            <span key={channel} className={cn('xhs-cover__channel', channel === '推荐' && 'is-active')}>
              {channel}
            </span>
          ))}
        </div>

        <div className="xhs-cover__content custom-scrollbar">
          <div className="xhs-cover__col">
            {/* 本文（参考里左列首格就是正在编辑的这篇） */}
            <SingleNote
              title={title || '未命名'}
              name={accountName || '小红书账号'}
              ratio={0.75}
              imageUrl={images[0]}
              avatarUrl={accountAvatarUrl}
            />
            {SAMPLE_LEFT.map((sample) => (
              <SingleNote
                key={sample.title}
                title={sample.title}
                name="用户名"
                ratio={sample.ratio}
                sample
              />
            ))}
          </div>
          <div className="xhs-cover__col">
            {SAMPLE_RIGHT.map((sample, sampleIndex) => (
              <SingleNote
                key={`${sample.title}-${sampleIndex}`}
                title={sample.title}
                name="用户名"
                ratio={sample.ratio}
                sample
              />
            ))}
          </div>
        </div>

        <div className="xhs-cover__bottom" aria-hidden="true">
          {FEED_BOTTOM_TABS.map(({ label, icon: Icon }) => (
            <span key={label} className={cn('xhs-cover__bottom-item', label === '首页' && 'is-active')}>
              <Icon />
              {label}
            </span>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div {...themeAttrs} className={cn('xhs-note', className)}>
      {/* `.note-preview-header`：`.phone-top` 空条 + `.phone-nav` 头像与昵称 */}
      <div className="xhs-note__top" aria-hidden="true" />
      <div className="xhs-note__nav">
        <Avatar name={accountName} url={accountAvatarUrl} className="xhs-avatar" />
        <span className="xhs-note__nickname">{accountName || '小红书账号'}</span>
      </div>

      {/* 图片区 */}
      <div className="xhs-note__media">
        {count > 0 ? (
          <>
            <img src={images[current]} alt="" className="xhs-note__img" />
            {count > 1 ? (
              <>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="上一张"
                  className="xhs-note__arrow xhs-note__arrow--prev"
                  onClick={() => setIndex((prev) => (prev - 1 + count) % count)}
                >
                  <ChevronLeft aria-hidden />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="下一张"
                  className="xhs-note__arrow xhs-note__arrow--next"
                  onClick={() => setIndex((prev) => (prev + 1) % count)}
                >
                  <ChevronRight aria-hidden />
                </Button>
              </>
            ) : null}
          </>
        ) : (
          <div className="xhs-note__empty">
            <ImageIcon aria-hidden />
            <span>这篇正文里没有图片。</span>
          </div>
        )}
      </div>

      {/* 圆点在图片下方，再下面一行是「1/3」 */}
      {count > 1 ? (
        <>
          <div className="xhs-note__dots" aria-hidden="true">
            {images.map((image, dotIndex) => (
              <span
                key={`${image}-${dotIndex}`}
                className={cn('xhs-note__dot', dotIndex === current && 'xhs-note__dot--active')}
              />
            ))}
          </div>
          <span className="xhs-note__index">
            {current + 1}/{count}
          </span>
        </>
      ) : null}

      {/* `.title` → `.info > p` → `.cmts` 里的「编辑于 …」 */}
      <h2 className="xhs-note__title">{title || '未命名'}</h2>
      {hasBody ? (
        <div className="xhs-note__info">
          {lines.map((line, lineIndex) => (
            <BodyLine key={lineIndex} line={line} />
          ))}
        </div>
      ) : null}
      {metaLabel ? <div className="xhs-note__cmts">编辑于 {metaLabel}</div> : null}

      {/* `.input`：头像 + 空胶囊（参考 DOM 里胶囊中只有头像，文案由样式表给） */}
      <div className="xhs-note__input" aria-hidden="true">
        <Avatar name={accountName} url={accountAvatarUrl} className="xhs-avatar" />
        <span className="xhs-note__input-pill" />
      </div>
    </div>
  )
}
