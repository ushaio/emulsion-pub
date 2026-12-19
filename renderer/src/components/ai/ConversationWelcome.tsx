import type { RefObject } from 'react'
import { FileText, Images, PenLine, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLanguage } from '@/contexts/LanguageContext'
import type { ComposerInputHandle } from '@/lib/ai-assistant/chat/composer-editable'
import { SCENE_EMPTY_STATE_COPY, SCENE_MARK_ICON, type EmptyStateScene } from './conversation-scene-copy'

export function ConversationWelcome({ scene, userName }: { scene?: EmptyStateScene | null; userName?: string } = {}) {
  const { locale } = useLanguage()
  const copy = scene ? SCENE_EMPTY_STATE_COPY[scene][locale] : undefined
  const Icon = scene ? SCENE_MARK_ICON[scene] : Sparkles
  const hour = new Date().getHours()
  const greeting = locale === 'zh'
    ? hour < 6 ? '夜深了' : hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好'
    : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const greetingLine = copy
    ? copy.eyebrow
    : userName
      ? (locale === 'zh' ? `${greeting}，${userName}` : `${greeting}, ${userName}`)
      : greeting
  return (
    <header className="ai-conversation-welcome" data-ai-no-select="">
      <span className="ai-conversation-welcome__mark" aria-hidden="true"><Icon size={22} /></span>
      <span className="ai-conversation-welcome__eyebrow">{greetingLine}</span>
      <h2>{copy ? copy.title : (locale === 'zh' ? '今天想创作些什么？' : 'What would you like to create today?')}</h2>
      {!copy && (
        <p className="ai-conversation-welcome__sub">
          {locale === 'zh'
            ? '调用应用与资源库，让 Agent 把想法变成作品。'
            : 'Call on your apps and library — let the Agent turn ideas into work.'}
        </p>
      )}
    </header>
  )
}

export function ConversationStarters({ inputRef, setInput, scene }: {
  inputRef: RefObject<ComposerInputHandle | null>
  setInput: (value: string) => void
  scene?: EmptyStateScene | null
}) {
  const { locale } = useLanguage()
  const prompts = scene ? SCENE_EMPTY_STATE_COPY[scene][locale].prompts.map(prompt => ({
    icon: SCENE_MARK_ICON[scene], label: prompt.tag, text: prompt.text,
  })) : locale === 'zh' ? [
    { icon: Images, label: '查找最近上传的照片', text: '帮我查找最近一天上传的照片。' },
    { icon: PenLine, label: '为照片写介绍', text: '我想为一组照片写一段介绍，请先了解我要表达的内容。' },
    { icon: FileText, label: '整理文章要点', text: '帮我整理一篇文章的要点，请先让我选择文章。' },
  ] : [
    { icon: Images, label: 'Find recent photos', text: 'Find the photos I uploaded in the last day.' },
    { icon: PenLine, label: 'Write a photo introduction', text: 'Help me introduce a set of photos. First ask what I want to convey.' },
    { icon: FileText, label: 'Summarize an article', text: 'Help me summarize an article. First let me choose the article.' },
  ]
  return (
    <div className="ai-conversation-starters-wrap" data-ai-no-select="">
      <p className="ai-conversation-starters-label">{locale === 'zh' ? '可以试试' : 'Try these'}</p>
      <nav className="ai-conversation-starters" aria-label={locale === 'zh' ? '可以这样开始' : 'Try a starting point'}>
        {prompts.map(({ icon: Icon, label, text }) => (
          <Button key={label} type="button" variant="ghost" className="ai-conversation-starter" onClick={() => {
            setInput(text)
            requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
          }}>
            <span className="ai-conversation-starter__icon" aria-hidden="true"><Icon size={15} /></span>
            <span className="ai-conversation-starter__title">{label}</span>
            <span className="ai-conversation-starter__desc">{text}</span>
          </Button>
        ))}
      </nav>
    </div>
  )
}