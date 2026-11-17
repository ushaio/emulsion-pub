import { Aperture, ArrowUpRight, BookMarked, Compass, Image as ImageIcon, Images, LayoutTemplate, Sparkles, TrendingUp } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { ImageInspiration } from './ImageInspiration'
import { Button } from '@/components/ui/button'
import { motion } from 'motion/react'
import { useRiseIn } from '@/lib/ui/motion-presets'
import type { OfficialAiSkill } from '@/lib/official/ai'
import type { ComposerInputHandle } from '@/lib/ai-assistant/chat/composer-editable'
import './ai-workspace.css'

interface PromptItem {
  tag: string
  text: string
}

/**
 * 空态挂在哪个宿主上。两处宿主的语境完全不同，文案不能共用：
 * - `page`：整页对话（叙事 / 生图），开场就该是「从一张照片开始」的暗房叙事；
 * - `floating`：悬浮球浮窗 —— 用户是在任意页面上随手叫出来问一句，讲「叙事暗房」
 *   对不上；浮窗也只有 420px 宽，引导卡得短到一两行读完。
 */
export type EmptyStateContext = 'page' | 'floating'

/**
 * 浮窗按场景换说法：球长在页面上，用户点开时问的几乎总是眼前那一屏
 * （「这个 / 这批 / 这里」）。场景判定与提示注入共用 `lib/ai-assistant/scene.ts`，
 * 这里只是把它翻译成开场文案，不再自己写一套路由匹配。
 */
export type EmptyStateScene = 'article' | 'ops' | 'zine' | 'library'

interface EmptyStateCopy {
  eyebrow: string
  title: string
  promptsLabel: string
  prompts: PromptItem[]
}

/** 浮窗空态的标记图标：跟着场景换，用户一眼就知道助手此刻在看哪一屏。 */
const SCENE_MARK_ICON: Record<EmptyStateScene, typeof Sparkles> = {
  article: BookMarked,
  library: Images,
  zine: LayoutTemplate,
  ops: TrendingUp,
}

const EMPTY_STATE_COPY: Record<EmptyStateContext, Record<'zh' | 'en', EmptyStateCopy>> = {
  page: {
    zh: {
      eyebrow: '叙事暗房',
      title: '从一张照片开始',
      promptsLabel: '创作出发点',
      prompts: [
        { tag: '纸刊编排', text: '把这组旅行照片编成一段有起承转合的纸刊叙事' },
        { tag: '照片图注', text: '为一张日落照片写一段克制、具体的图注' },
        { tag: '街头摄影', text: '为一组街头摄影设计标题与三段式编排' },
      ],
    },
    en: {
      eyebrow: 'Darkroom',
      title: 'Begin with a photograph',
      promptsLabel: 'Starting Points',
      prompts: [
        { tag: 'Narrative', text: 'Shape this travel series into a paced photo-zine narrative' },
        { tag: 'Caption', text: 'Write a restrained, specific caption for a sunset photograph' },
        { tag: 'Series', text: 'Title and sequence a street photography series in three parts' },
      ],
    },
  },
  floating: {
    zh: {
      eyebrow: '随手一问',
      title: '想聊点什么？',
      promptsLabel: '可以这样开头',
      prompts: [
        { tag: '看图', text: '看看我刚贴的这张照片，适合当封面吗' },
        { tag: '改稿', text: '把这段文字改得更紧一些，保留原来的语气' },
        { tag: '起名', text: '给这组照片想三个克制的标题' },
      ],
    },
    en: {
      eyebrow: 'Quick ask',
      title: 'What is on your mind?',
      promptsLabel: 'Try starting with',
      prompts: [
        { tag: 'Look', text: 'Is the photo I just attached strong enough for a cover?' },
        { tag: 'Tighten', text: 'Tighten this paragraph without changing its voice' },
        { tag: 'Title', text: 'Give me three restrained titles for this series' },
      ],
    },
  },
}

/**
 * 浮窗在各场景下的开场：说的是「眼前这一屏能问什么」。
 *
 * 为什么不用「随手一问」那套通用文案：用户点开球是因为看见了具体的东西 ——
 * 一张照片、一个跨页、一篇写了一半的稿子。开场直接把那一屏的可能性摆出来，
 * 比「想聊点什么？」有用得多。四组提示都与该场景真正可用的工具对得上
 * （见 `lib/ai-assistant/scene.ts` 的 `primaryTools`），不承诺做不到的事。
 */
const SCENE_EMPTY_STATE_COPY: Record<EmptyStateScene, Record<'zh' | 'en', EmptyStateCopy>> = {
  article: {
    zh: {
      eyebrow: '文章编辑',
      title: '这篇稿子，想怎么改？',
      promptsLabel: '就着当前正文',
      prompts: [
        { tag: '通读', text: '读一遍当前这篇正文，指出三处最该改的地方' },
        { tag: '重写', text: '把开头一段改得更具体，别加形容词' },
        { tag: '配图', text: '看看正文里的配图位置，建议哪几处该补图' },
      ],
    },
    en: {
      eyebrow: 'Article editor',
      title: 'What needs work here?',
      promptsLabel: 'Against the open draft',
      prompts: [
        { tag: 'Read', text: 'Read the open draft and point out the three weakest passages' },
        { tag: 'Rewrite', text: 'Rewrite the opening paragraph to be more concrete, no adjectives' },
        { tag: 'Images', text: 'Look at where images sit in the draft and suggest gaps' },
      ],
    },
  },
  library: {
    zh: {
      eyebrow: '本地资源库',
      title: '就着这一屏，做点什么？',
      promptsLabel: '当前文件夹与筛选',
      prompts: [
        { tag: '筛选', text: '这一屏里哪些照片适合当封面？说说理由' },
        { tag: '整理', text: '按拍摄地点把这一屏的照片分个组' },
        { tag: '成组', text: '从这一屏里挑九张，凑一组有节奏的九宫格' },
      ],
    },
    en: {
      eyebrow: 'Resource library',
      title: 'Work with what is on screen?',
      promptsLabel: 'Current folder and filters',
      prompts: [
        { tag: 'Pick', text: 'Which photos in this view would carry a cover? Say why' },
        { tag: 'Group', text: 'Group the photos in this view by where they were shot' },
        { tag: 'Grid', text: 'Choose nine from this view for a paced nine-grid set' },
      ],
    },
  },
  zine: {
    zh: {
      eyebrow: '影集编辑',
      title: '这一跨页，怎么排更好？',
      promptsLabel: '当前跨页',
      prompts: [
        { tag: '诊断', text: '看看当前这一跨页的排版，指出最明显的问题' },
        { tag: '文案', text: '给这一跨页写一段图注，克制一点' },
        { tag: '节奏', text: '前后几页的节奏读起来怎么样？给个调整建议' },
      ],
    },
    en: {
      eyebrow: 'Zine editor',
      title: 'How should this spread read?',
      promptsLabel: 'The open spread',
      prompts: [
        { tag: 'Critique', text: 'Look at the open spread and name the most obvious layout problem' },
        { tag: 'Caption', text: 'Write a restrained caption for this spread' },
        { tag: 'Pacing', text: 'How does the pacing read across the surrounding spreads?' },
      ],
    },
  },
  ops: {
    zh: {
      eyebrow: '运营雷达',
      title: '这批素材，怎么用？',
      promptsLabel: '当前批次',
      prompts: [
        { tag: '提炼', text: '把这批素材里最有价值的三个点提炼出来' },
        { tag: '选题', text: '就这批素材，给五个能落地的选题' },
        { tag: '补充', text: '这批素材还缺什么角度？我可以补链接' },
      ],
    },
    en: {
      eyebrow: 'Ops radar',
      title: 'What is in this batch?',
      promptsLabel: 'Current batch',
      prompts: [
        { tag: 'Extract', text: 'Pull the three most valuable points out of this batch' },
        { tag: 'Angles', text: 'Give me five workable story angles from this batch' },
        { tag: 'Gaps', text: 'What angle is missing here? I can add links' },
      ],
    },
  },
}

export function DesktopEmptyState({ inputRef, setInput, imageMode, context = 'page', scene = null, skills, onPickSkill }: {
  t?: (key: string) => string
  inputRef: React.RefObject<ComposerInputHandle | null>
  setInput: (value: string) => void
  /** 对话 composer 切到生图后，这里换成画面相关的引导与灵感卡 */
  imageMode?: boolean
  /** 哪个宿主在用这个空态（决定文案与引导卡，见 EmptyStateContext） */
  context?: EmptyStateContext
  /**
   * 浮窗里用户此刻站在哪一屏（`lib/ai-assistant/scene.ts` 的路由判定）。
   * 有值时用该场景的开场，没有就退回浮窗的通用文案。
   */
  scene?: EmptyStateScene | null
  /** 官方 AI 目录（设计台「AI 创作灵感」同一份数据） */
  skills?: OfficialAiSkill[]
  onPickSkill?: (skill: OfficialAiSkill) => void
}) {
  const { locale } = useLanguage()
  const isChinese = locale === 'zh'
  // 空态引导卡首次出现时淡入上移；逐张 40ms 错峰（原 CSS 用 animationDelay 实现）。
  const rise = useRiseIn(0.24)
  const copy = (context === 'floating' && scene ? SCENE_EMPTY_STATE_COPY[scene] : EMPTY_STATE_COPY[context])[isChinese ? 'zh' : 'en']
  // 生图模式（只在整页对话出现）单独一套说法：这时候开场是「念头」而不是「照片」。
  const eyebrow = imageMode ? (isChinese ? '视觉工坊' : 'Visual Studio') : copy.eyebrow
  const title = imageMode ? (isChinese ? '从一个念头开始' : 'Begin with an idea') : copy.title
  const inspiration = imageMode ? skills ?? [] : []
  const pickSkill = imageMode ? onPickSkill : undefined
  const showInspiration = inspiration.length > 0 && Boolean(pickSkill)
  // 标记图标：生图 > 浮窗场景 > 浮窗通用 > 整页暗房。写成变量而不是嵌套三元，
  // 免得在 JSX 里塞一层立即执行函数。
  const MarkIcon = imageMode
    ? ImageIcon
    : context === 'floating'
      ? (scene ? SCENE_MARK_ICON[scene] : Sparkles)
      : Aperture

  const selectPrompt = (promptText: string) => {
    setInput(promptText)
    requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
  }

  return (
    <section
      data-ai-no-select=""
      className={`ai-empty-state ${context === 'floating' ? 'ai-empty-state--floating' : ''} ${showInspiration ? 'ai-empty-state--image' : ''}`}
      aria-labelledby={showInspiration ? 'ai-inspiration-title' : 'ai-empty-title'}
    >
      {/* 空态是背景板：CSS 已经 user-select: none，这里再给消息区的剪藏工具栏一个
          显式依据（data-ai-no-select），免得双击或从外面拖进来凑出的选区还落在它身上；
          「创作出发点」与灵感卡都是按钮，照常可点。 */}
      <div className={`ai-empty-state__inner ${showInspiration ? 'ai-empty-state__inner--wide' : ''}`}>
        {/* 有灵感条时这段标题让位：一句「试试为你推荐的灵感吧」就是开场白，
            再压一颗大标、一个 eyebrow 就成了三层标题。目录没拉到时仍走这段。 */}
        {showInspiration ? null : (
          <header className="ai-empty-state__header">
            {/* 浮窗用闪点（「随手一问」），整页用暗房光圈；认得出场景时换成那一屏的
                图标（文章 / 资源库 / 影集 / 雷达），用户一眼就知道助手在看哪儿。 */}
            <div className="ai-empty-state__mark" aria-hidden="true">
              <MarkIcon size={20} strokeWidth={1.5} />
            </div>
            <span className="ai-empty-state__eyebrow">{eyebrow}</span>
            <h2 id="ai-empty-title" className="ai-empty-state__title">{title}</h2>
          </header>
        )}

        {showInspiration && pickSkill ? (
          <div className="ai-empty-state__inspiration-wrap">
            <ImageInspiration skills={inspiration} isChinese={isChinese} onPick={pickSkill} />
          </div>
        ) : null}

        {!imageMode ? (
          <div className="ai-empty-prompts-section">
            <div className="ai-empty-prompts-label">
              <Compass size={12} strokeWidth={1.5} aria-hidden="true" />
              <span>{copy.promptsLabel}</span>
            </div>
            <div className="ai-empty-prompts" role="list">
              {copy.prompts.map((p, idx) => (
                <motion.div
                  key={p.text}
                  role="listitem"
                  initial={rise.initial}
                  animate={rise.animate}
                  transition={{ ...rise.transition, delay: idx * 0.04 }}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => selectPrompt(p.text)}
                    className="ai-empty-prompt h-auto w-full whitespace-normal"
                  >
                    <span className="ai-empty-prompt__index" aria-hidden="true">
                      0{idx + 1}
                    </span>
                    <div className="ai-empty-prompt__body">
                      <span className="ai-empty-prompt__tag">{p.tag}</span>
                      <span className="ai-empty-prompt__text">{p.text}</span>
                    </div>
                    <span className="ai-empty-prompt__arrow-box" aria-hidden="true">
                      <ArrowUpRight className="size-[13px]" strokeWidth={1.75} />
                    </span>
                  </Button>
                </motion.div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}

