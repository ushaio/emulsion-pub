import io

def rw(p, pairs, imports=None):
    s = io.open(p, encoding='utf-8').read()
    if imports:
        old, new = imports
        assert old in s, (p, 'import')
        s = s.replace(old, new, 1)
    for old, new in pairs:
        assert old in s, (p, old[:70])
        s = s.replace(old, new, 1)
    io.open(p, 'w', encoding='utf-8', newline='').write(s)
    print('ok', p)

rw('src/components/ai/ImageInspiration.tsx', [
("""            <button type="button" className="ai-inspiration__control" disabled={!edges.start}
              aria-label={isChinese ? '\u5f80\u524d\u7ffb' : 'Scroll back'} onClick={() => nudge(-1)}>
              <ChevronLeft size={14} />
            </button>
            <button type="button" className="ai-inspiration__control" disabled={!edges.end}
              aria-label={isChinese ? '\u5f80\u540e\u7ffb' : 'Scroll forward'} onClick={() => nudge(1)}>
              <ChevronRight size={14} />
            </button>""",
"""            <Button type="button" variant="ghost" size="icon-xs" className="ai-inspiration__control" disabled={!edges.start}
              aria-label={isChinese ? '\u5f80\u524d\u7ffb' : 'Scroll back'} onClick={() => nudge(-1)}>
              <ChevronLeft className="size-3.5" />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" className="ai-inspiration__control" disabled={!edges.end}
              aria-label={isChinese ? '\u5f80\u540e\u7ffb' : 'Scroll forward'} onClick={() => nudge(1)}>
              <ChevronRight className="size-3.5" />
            </Button>"""),
("""            <button
              key={skill.id}
              type="button"
              className="ai-inspiration-card\"""",
"""            <Button
              key={skill.id}
              type="button"
              variant="ghost"
              className="ai-inspiration-card h-auto w-[186px] justify-start whitespace-normal\""""),
("""                  : <span className="ai-inspiration-card__empty" aria-hidden="true"><Sparkles size={22} strokeWidth={1.2} /></span>}""",
"""                  : <span className="ai-inspiration-card__empty" aria-hidden="true"><Sparkles className="size-[22px]" strokeWidth={1.2} /></span>}"""),
("""                <ArrowUpRight size={12} strokeWidth={2} />
              </span>
            </button>""",
"""                <ArrowUpRight className="size-3" strokeWidth={2} />
              </span>
            </Button>"""),
], ("import type { OfficialAiSkill } from '@/lib/official-ai'",
    "import type { OfficialAiSkill } from '@/lib/official-ai'\nimport { Button } from '@/components/ui/button'"))

rw('src/components/ai/message/ProcessTimeline.tsx', [
("""  if (status === 'running') return <Loader2 size={13} className="process-timeline-spin" aria-hidden="true" />
  if (status === 'failed') return <OctagonX size={13} aria-hidden="true" />
  if (status === 'stopped') return <Circle size={11} aria-hidden="true" />
  return tool ? <Wrench size={12} aria-hidden="true" /> : <Check size={13} aria-hidden="true" />""",
"""  // \u56fe\u6807\u6539\u7528 className \u5b9a\u5c3a\u5bf8\uff1aNova Button \u4f1a\u7ed9\u5185\u90e8\u6ca1\u6709 size-* \u7684 svg \u5957 16px\uff0c\u6570\u5b57 size \u4f1a\u88ab\u538b\u5e73
  if (status === 'running') return <Loader2 className="process-timeline-spin size-[13px]" aria-hidden="true" />
  if (status === 'failed') return <OctagonX className="size-[13px]" aria-hidden="true" />
  if (status === 'stopped') return <Circle className="size-[11px]" aria-hidden="true" />
  return tool ? <Wrench className="size-3" aria-hidden="true" /> : <Check className="size-[13px]" aria-hidden="true" />"""),
("""<ChevronRight size={12} className={open ? 'process-timeline-chevron is-open' : 'process-timeline-chevron'} aria-hidden="true" />""",
"""<ChevronRight className={open ? 'process-timeline-chevron is-open size-3' : 'process-timeline-chevron size-3'} aria-hidden="true" />"""),
("""        <ChevronRight size={13} className={open ? 'process-timeline-chevron is-open' : 'process-timeline-chevron'} aria-hidden="true" />""",
"""        <ChevronRight className={open ? 'process-timeline-chevron is-open size-[13px]' : 'process-timeline-chevron size-[13px]'} aria-hidden="true" />"""),
("""    {hasDetails ? <button type="button" className="process-timeline-row" aria-expanded={open} aria-controls={id} onClick={() => setExpanded(!open)}>{row}</button> : <div className="process-timeline-row">{row}</div>}""",
"""    {hasDetails ? <Button type="button" variant="ghost" size="sm" className="process-timeline-row h-auto w-full justify-start px-0 py-0 text-left font-normal" aria-expanded={open} aria-controls={id} onClick={() => setExpanded(!open)}>{row}</Button> : <div className="process-timeline-row">{row}</div>}"""),
("""    <button type="button" className="process-timeline-summary" aria-expanded={open} aria-controls={id} onClick={() => setExpanded(!open)}>""",
"""    <Button type="button" variant="ghost" size="sm" className="process-timeline-summary h-auto w-full justify-start px-0 py-0 text-left font-normal" aria-expanded={open} aria-controls={id} onClick={() => setExpanded(!open)}>"""),
("""      </span>
    </button>""",
"""      </span>
    </Button>"""),
], ("import type { ProcessStatus, ProcessStep } from '@/lib/ai-assistant/process'",
    "import type { ProcessStatus, ProcessStep } from '@/lib/ai-assistant/process'\nimport { Button } from '@/components/ui/button'"))

rw('src/components/ai/EmptyState.tsx', [
("""                <button
                  type="button"
                  key={p.text}
                  onClick={() => selectPrompt(p.text)}
                  className="ai-empty-prompt"
                  role="listitem"
                  style={{ animationDelay: `${idx * 40}ms` }}
                >""",
"""                <Button
                  type="button"
                  key={p.text}
                  variant="ghost"
                  onClick={() => selectPrompt(p.text)}
                  className="ai-empty-prompt h-auto whitespace-normal"
                  role="listitem"
                  style={{ animationDelay: `${idx * 40}ms` }}
                >"""),
("""                    <ArrowUpRight size={13} strokeWidth={1.75} />
                  </span>
                </button>""",
"""                    <ArrowUpRight className="size-[13px]" strokeWidth={1.75} />
                  </span>
                </Button>"""),
], ("import { ImageInspiration } from './ImageInspiration'",
    "import { ImageInspiration } from './ImageInspiration'\nimport { Button } from '@/components/ui/button'"))

rw('src/components/ai/FloatingAiBall.tsx', [
("""      <button
        type="button"
        onPointerDown={onPointerDown}""",
"""      <Button
        type="button"
        variant="ghost"
        size="icon"
        onPointerDown={onPointerDown}"""),
("""        className="fixed z-[120] flex shrink-0 items-center justify-center rounded-full border shadow-lg transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2\"""",
"""        className="fixed z-[120] flex shrink-0 items-center justify-center rounded-full border shadow-lg transition-transform hover:scale-105 hover:bg-transparent focus-visible:outline-2 focus-visible:outline-offset-2\""""),
("""        <Sparkles size={20} strokeWidth={1.8} aria-hidden="true" />
      </button>""",
"""        <Sparkles className="size-5" strokeWidth={1.8} aria-hidden="true" />
      </Button>"""),
], ("import { useLanguage } from '@/contexts/LanguageContext'",
    "import { useLanguage } from '@/contexts/LanguageContext'\nimport { Button } from '@/components/ui/button'"))

rw('src/components/ai/message/ArticlePreview.tsx', [
("""        <button
          type="button"
          className="ai-article-preview__toggle"
          onClick={() => setShowSource((value) => !value)}
          aria-pressed={showSource}
        >
          {showSource ? <Eye size={12} aria-hidden="true" /> : <Code2 size={12} aria-hidden="true" />}
          {showSource ? (zh ? '\u9884\u89c8' : 'Preview') : (zh ? '\u6e90\u7801' : 'Source')}
        </button>""",
"""        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ai-article-preview__toggle"
          onClick={() => setShowSource((value) => !value)}
          aria-pressed={showSource}
        >
          {showSource ? <Eye className="size-3" aria-hidden="true" /> : <Code2 className="size-3" aria-hidden="true" />}
          {showSource ? (zh ? '\u9884\u89c8' : 'Preview') : (zh ? '\u6e90\u7801' : 'Source')}
        </Button>"""),
], ("import { readArticlePageContext, type ArticlePageContext } from '@/lib/ai-assistant/page-context'",
    "import { readArticlePageContext, type ArticlePageContext } from '@/lib/ai-assistant/page-context'\nimport { Button } from '@/components/ui/button'"))
