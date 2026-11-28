// 系统设置 · AI · 提示词管理：左栏提示词列表 + 右栏提示词正文编辑
//
// 提示词目录（id / 标签 / 说明 / 默认文案）住在 `@/lib/ai/prompts`，这里只做界面。
// 默认文案不落盘：用户改回默认值时，保存阶段 normalizePrompts 会把该项从覆盖表里删掉，
// 所以「恢复默认」只是把输入框填回默认文案，剩下的交给保存。
//
// 输入框按内容撑高、不用固定 `rows`：提示词动辄十来行（「编辑器润色」那条默认文案就是
// 8 行），固定行数会把它截成半截、还得在框里再滚一次，看上去就像内容没显示完。
// 但下限抬高到 14rem 并把「恢复默认」「上限说明」做成常驻：切换条目时右栏的小节结构、
// 按钮与说明行都保持同一副骨架，变的只有正文本身。

import { ScrollArea } from '@/components/ui/scroll-area'
import { useLayoutEffect, useRef, useState } from 'react'
import { Braces, FileText, LoaderCircle, RotateCcw, Save } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { AI_PROMPTS, resolveAiPromptText } from '@/lib/ai/prompts'
import { inputStyle } from '@/pages/settings/shared'
import { AiViewTabs } from './AiViewTabs'
import { Chip, IconTile, Panel, Row } from './agent-ui'
import { AI_DETAIL_HEADER } from './detailHeader'
import type { AiConfig, AiSettingsView } from './config'

export function PromptProfiles({ aiConfig, onUpdatePrompt, onRestorePrompts, dirty, saving, onSave, view, onViewChange }: {
  aiConfig: AiConfig
  onUpdatePrompt: (id: string, text: string) => void
  /** 切换条目时还原未保存的提示词改动（草稿只有一份，切到哪条就该显示哪条的已存值） */
  onRestorePrompts: () => void
  dirty: boolean
  saving: boolean
  onSave: () => void
  view: AiSettingsView
  onViewChange: (view: AiSettingsView) => void
}) {
  const [selectedId, setSelectedId] = useState<string>(AI_PROMPTS[0]?.id ?? '')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const definition = AI_PROMPTS.find(prompt => prompt.id === selectedId) ?? AI_PROMPTS[0]
  const text = definition ? resolveAiPromptText(aiConfig.prompts, definition.id) : ''

  /** 换条目：先把草稿还原成已存值，再切到新条目，避免上一条的未保存正文跟过来 */
  const selectPrompt = (id: string) => {
    if (id === definition?.id) return
    onRestorePrompts()
    setSelectedId(id)
  }

  /**
   * 撑到内容高度：换条目、改字都要重算；窗口一换宽就要重新折行、行数跟着变，
   * 所以顺带挂一个 resize 监听（设置页是可拉伸的桌面窗口，不是固定尺寸的弹窗）。
   */
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    const sync = () => {
      el.style.height = 'auto'
      // scrollHeight 含内边距但不含边框；border-box 下上下各补 1px，否则末行会被裁掉半截。
      el.style.height = `${el.scrollHeight + 2}px`
    }
    sync()
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [text, definition?.id])

  if (!definition) return null

  const isOverridden = (id: string) => {
    const stored = aiConfig.prompts?.[id]?.trim()
    return Boolean(stored) && stored !== AI_PROMPTS.find(prompt => prompt.id === id)?.defaultText.trim()
  }
  const overridden = isOverridden(definition.id)
  const placeholders = definition.placeholders ?? []

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-64 shrink-0 flex-col overflow-hidden border-r bg-card" style={{ borderColor: 'var(--border)' }}>
        <div className="shrink-0 border-b p-3" style={{ borderColor: 'var(--border)' }}>
          <AiViewTabs view={view} onViewChange={onViewChange} />
        </div>
        <ScrollArea className="min-h-0 flex-1" contentClassName="p-2">
          <div className="space-y-0.5">
            {AI_PROMPTS.map(prompt => {
              const active = prompt.id === definition.id
              return (
                <Button
                  key={prompt.id}
                  type="button"
                  variant="ghost"
                  size="default"
                  onClick={() => selectPrompt(prompt.id)}
                  className="h-auto w-full items-start justify-start gap-2.5 rounded-lg px-2 py-2 text-left"
                  style={active ? { backgroundColor: 'var(--accent)' } : undefined}
                >
                  <IconTile icon={FileText} size="sm" active={active} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium">{prompt.label}</span>
                      {isOverridden(prompt.id) ? <Chip tone="warning">已改</Chip> : null}
                    </span>
                    <span className="mt-0.5 block line-clamp-2 text-[10px] leading-4" style={{ color: 'var(--muted-foreground)' }}>
                      {prompt.description}
                    </span>
                  </span>
                </Button>
              )
            })}
          </div>
        </ScrollArea>
      </aside>

      <div className="flex min-h-0 flex-1 flex-col">
        <div
          className={`${AI_DETAIL_HEADER} gap-2.5`}
          style={{
            borderColor: 'var(--border)',
            backgroundImage: 'linear-gradient(180deg, color-mix(in srgb, var(--primary) 7%, transparent), transparent 82%)',
          }}
        >
          <IconTile icon={FileText} size="lg" tone="primary" />
          <div className="min-w-0 flex-1">
            {/* 标题栏只留名字与状态：说明属于正文语境，挪到内容区顶部（见下方 lead 段落）。 */}
            <h2 className="truncate text-sm font-semibold" style={{ color: 'var(--foreground)' }}>{definition.label}</h2>
          </div>
          {overridden ? <Chip tone="warning">已修改</Chip> : <Chip tone="neutral">默认</Chip>}
          {dirty ? <span className="shrink-0 text-[10px]" style={{ color: '#b45309' }}>未保存</span> : null}
          <Button variant="default" size="sm" onClick={onSave} disabled={!dirty || saving} className="px-3.5 text-xs bg-primary text-primary-foreground">
            {saving ? <LoaderCircle size={13} className="animate-spin" /> : <Save size={13} />} 保存
          </Button>
        </div>

        <ScrollArea className="min-h-0 flex-1" orientation="both">
          <div className="space-y-4 px-6 py-6">
            {/* 说明从标题栏挪到这里：顶部只回答「我在哪」，用途与影响跟着正文一起读 */}
            <p className="text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>{definition.description}</p>

            <Panel
              icon={FileText}
              title="提示词正文"
              // 恢复默认常驻：所有条目右栏顶部结构一致，只在「已回到默认」时置灰，
              // 不再出现「改过的条目多一颗按钮、没改过的条目没有」的版式跳变。
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={!overridden}
                  onClick={() => onUpdatePrompt(definition.id, definition.defaultText)}
                  className="gap-1 px-2 py-1 text-[10px] font-medium"
                  style={inputStyle}
                >
                  <RotateCcw size={11} /> 恢复默认
                </Button>
              }
            >
              <Row
                label="内容"
                // 字数与上限分两段固定呈现：没有上限的条目也写明「不限」，不让 meta 行忽长忽短。
                meta={`${text.length} 字 · ${definition.maxChars ? `建议 ≤ ${definition.maxChars} 字` : '不限字数'}`}
              >
                <Textarea
                  ref={textareaRef}
                  value={text}
                  onChange={event => onUpdatePrompt(definition.id, event.target.value)}
                  rows={1}
                  spellCheck={false}
                  aria-label={definition.label}
                  className="min-h-[14rem] w-full resize-none overflow-hidden rounded-md border bg-input px-3 py-2 text-xs leading-relaxed outline-none transition-all placeholder:text-muted-foreground/60 focus:border-ring"
                  style={inputStyle}
                />
                {/* 这句原先只藏在 Panel 的 ⓘ 里，要悬停才读得到；提示词怎么用、留空会怎样，属于必读信息。 */}
                <p className="mt-2 text-[10px] leading-4" style={{ color: 'var(--muted-foreground)' }}>
                  {definition.usage ?? '这段文字会作为 system 提示词发给模型。'} 留空或改回默认文案等于使用默认值，不会写入配置。
                  {definition.maxChars ? ` 超过 ${definition.maxChars} 字的部分会被截断。` : ' 这条没有字数上限，整段都会发给模型。'}
                </p>
              </Row>
            </Panel>

            {/* 参数区只回答「正文里能用哪些传参、各自换成什么」，不放输入框：
                这些值由调用侧在发送时填好，用户在这里要的是清单与语义，不是试值。 */}
            <Panel
              icon={Braces}
              title="参数"
              subtitle="正文里可以写下列占位符，发送时由应用替换成实际值；写其他 {…} 会原样发给模型。"
            >
              {placeholders.length === 0 ? (
                <p className="text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>
                  这条提示词不支持占位符，正文会原样发给模型。
                </p>
              ) : (
                <ul className="space-y-2.5">
                  {placeholders.map(placeholder => (
                    <li key={placeholder.token} className="flex items-start gap-2.5">
                      <code
                        className="mt-px shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px]"
                        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--muted)', color: 'var(--foreground)' }}
                      >
                        {placeholder.token}
                      </code>
                      <div className="min-w-0">
                        <p className="text-[11px] font-medium" style={{ color: 'var(--foreground)' }}>{placeholder.label}</p>
                        <p className="mt-0.5 text-[10px] leading-4" style={{ color: 'var(--muted-foreground)' }}>{placeholder.description}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </ScrollArea>
      </div>
    </div>
  )
}
