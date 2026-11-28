import { ArrowUpRight, Compass, Image as ImageIcon, Sparkles } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { ImageInspiration } from './ImageInspiration'
import { Button } from '@/components/ui/button'
import { motion } from 'motion/react'
import { useRiseIn } from '@/lib/ui/motion-presets'
import type { OfficialAiSkill } from '@/lib/official/ai'
import type { ComposerInputHandle } from '@/lib/ai-assistant/chat/composer-editable'
import { SCENE_EMPTY_STATE_COPY, SCENE_MARK_ICON, type EmptyStateCopy, type EmptyStateScene } from './conversation-scene-copy'
import './ai-workspace.css'

/**
 * 空态挂在哪个宿主上。两处宿主的语境完全不同，文案不能共用：
 * - `page`：整页对话 —— 这里是一个**通用助手**（写作、整理、查资料、跑工具都能干），
 *   开场不能写成暗房口诀：用户第一次打开不该被当成摄影师，更不该被暗示「先给我一张照片」；
 * - `floating`：悬浮球浮窗 —— 用户是在任意页面上随手叫出来问一句，讲的要短。
 */
export type EmptyStateContext = 'page' | 'floating'

const EMPTY_STATE_COPY: Record<EmptyStateContext, Record<'zh' | 'en', EmptyStateCopy>> = {
  page: {
    zh: {
      eyebrow: 'AI 助手',
      title: '有什么可以帮你？',
      promptsLabel: '可以这样开始',
      prompts: [
        { tag: '写作', text: '写一段 200 字以内的介绍，把一件事讲清楚' },
        { tag: '选题', text: '给一个主题想五个不同角度，说明各自适合谁看' },
        { tag: '整理', text: '把一堆零散的信息整理成结论和待办' },
      ],
    },
    en: {
      eyebrow: 'Assistant',
      title: 'What can I help with?',
      promptsLabel: 'Try starting with',
      prompts: [
        { tag: 'Write', text: 'Write a 200-word introduction that explains one thing clearly' },
        { tag: 'Angles', text: 'Give me five angles on a topic, and who each one suits' },
        { tag: 'Organize', text: 'Turn scattered notes into conclusions and next steps' },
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
  // 标记图标：生图 > 浮窗场景 > 通用星点。整页空态用星点而不是暗房光圈 ——
  // 这一屏是通用助手，光圈会先把人往「摄影」上带。
  const MarkIcon = imageMode
    ? ImageIcon
    : context === 'floating' && scene
      ? SCENE_MARK_ICON[scene]
      : Sparkles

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
            {/* 浮窗认得出场景时换成那一屏的图标（文章 / 资源库 / 影集 / 雷达），
                用户一眼就知道助手在看哪儿；其余一律星点。 */}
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

