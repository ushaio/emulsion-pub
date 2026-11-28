import type { RefObject } from 'react'
import { ArrowUpRight, FileText, Images, PenLine, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLanguage } from '@/contexts/LanguageContext'
import type { ComposerInputHandle } from '@/lib/ai-assistant/chat/composer-editable'
import { SCENE_EMPTY_STATE_COPY, SCENE_MARK_ICON, type EmptyStateScene } from './conversation-scene-copy'

export function ConversationWelcome({ scene }: { scene?: EmptyStateScene | null } = {}) {
  const { locale } = useLanguage()
  const copy = scene ? SCENE_EMPTY_STATE_COPY[scene][locale] : undefined
  const Icon = scene ? SCENE_MARK_ICON[scene] : Sparkles
  return (
    <header className="ai-conversation-welcome" data-ai-no-select="">
      <span className="ai-conversation-welcome__eyebrow"><Icon size={16} aria-hidden="true" />{copy ? copy.eyebrow : (locale === 'zh' ? 'AI 助手' : 'AI assistant')}</span>
      <h2>{copy ? copy.title : (locale === 'zh' ? '有什么可以帮你？' : 'What can I help with?')}</h2>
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
    <nav className="ai-conversation-starters" aria-label={locale === 'zh' ? '可以这样开始' : 'Try a starting point'} data-ai-no-select="">
      {prompts.map(({ icon: Icon, label, text }) => (
        <Button key={label} type="button" variant="ghost" className="ai-conversation-starter" onClick={() => {
          setInput(text)
          requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
        }}>
          <Icon size={15} aria-hidden="true" />
          <span>{label}</span>
          <ArrowUpRight size={13} aria-hidden="true" />
        </Button>
      ))}
    </nav>
  )
}
