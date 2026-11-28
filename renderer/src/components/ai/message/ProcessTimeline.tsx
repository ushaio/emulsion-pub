import { ScrollArea } from '@/components/ui/scroll-area'
import { useId, useState } from 'react'
import { Check, ChevronRight, Circle, Loader2, OctagonX, Wrench } from 'lucide-react'
import type { ProcessStatus, ProcessStep } from '@/lib/ai-assistant/chat/process'
import { Button } from '@/components/ui/button'
import './ProcessTimeline.css'

function StepIcon({ status, tool = false }: { status: ProcessStatus; tool?: boolean }) {
  // 图标改用 className 定尺寸：Nova Button 会给内部没有 size-* 的 svg 套 16px，数字 size 会被压平
  if (status === 'running') return <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
  if (status === 'failed') return <OctagonX className="size-4" aria-hidden="true" />
  if (status === 'stopped') return <Circle className="size-3.5" aria-hidden="true" />
  return tool ? <Wrench className="size-3" aria-hidden="true" /> : <Check className="size-4" aria-hidden="true" />
}

function stateLabel(status: ProcessStatus, zh: boolean) {
  return { running: zh ? '进行中' : 'Running', completed: zh ? '完成' : 'Done', failed: zh ? '失败' : 'Failed', stopped: zh ? '已停止' : 'Stopped' }[status]
}

function ProcessRow({ step, language }: { step: ProcessStep; language: 'zh' | 'en' }) {
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const id = useId()
  const zh = language === 'zh'
  const open = expanded ?? (step.kind === 'reasoning' && step.status === 'running')
  const hasDetails = Boolean(step.detail || step.input || step.output)
  const row = <><span className="process-timeline-icon"><StepIcon status={step.status} tool={step.kind === 'tool'} /></span><span className={step.summary ? 'process-timeline-label has-hint' : 'process-timeline-label'}>{step.label}</span>{step.summary && <span className="process-timeline-hint" title={step.summary}>{step.summary}</span>}<span className="process-timeline-meta"><span className="process-timeline-state">{stateLabel(step.status, zh)}</span>{hasDetails && <ChevronRight className={open ? 'process-timeline-chevron is-open size-3' : 'process-timeline-chevron size-3'} aria-hidden="true" />}</span></>
  return <li className="process-timeline-item" data-state={step.status}>
    {hasDetails ? <Button type="button" variant="ghost" size="sm" className="process-timeline-row h-auto w-full justify-start px-0 py-0 text-left font-normal" aria-expanded={open} aria-controls={id} onClick={() => setExpanded(!open)}>{row}</Button> : <div className="process-timeline-row">{row}</div>}
    {hasDetails && open && <div id={id} className="process-timeline-detail">
      {step.detail && <ScrollArea className="process-timeline-text">{step.detail}</ScrollArea>}
      {step.input && <><span className="process-timeline-detail-label">{zh ? '输入' : 'Input'}</span><ScrollArea tabIndex={0} className="process-timeline-data" contentAs="pre">{step.input}</ScrollArea></>}
      {step.output && <><span className="process-timeline-detail-label">{zh ? '结果' : 'Result'}</span><ScrollArea tabIndex={0} className="process-timeline-data" contentAs="pre">{step.output}</ScrollArea></>}
    </div>}
  </li>
}

/** One borderless disclosure; no nested cards or forced scrolling. */
export function ProcessTimeline({ steps, status, language }: { steps: ProcessStep[]; status: ProcessStatus; language: 'zh' | 'en' }) {
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const id = useId()
  if (!steps.length) return null
  const zh = language === 'zh'
  const running = status === 'running'
  const open = expanded ?? running
  // A stream can end without a final tool event; never leave historical rows spinning.
  const visible = steps.map(step => !running && step.status === 'running' ? { ...step, status: status === 'completed' ? 'stopped' as const : status } : step)
  const active = visible.findLast(step => step.status === 'running')
  const failed = visible.some(step => step.status === 'failed')
  // 展开时看得到每一步，摘要就不必再复述当前步骤；收起时才把「正在做什么」提到摘要上，
  // 并带上这一步的预览：不必展开就知道它在跑哪条命令。
  const activeLabel = active ? [active.label, active.summary].filter(Boolean).join(' · ') : ''
  // 标题跟着内容走：AI 页把思考拆到 ThinkingBlock 之后，这一列只剩应用侧的动作（工具 / 等待
  // 模型），叫「调用链」；zine 的成刊流程仍把思考摘在一起报，那种混合列叫「执行过程」才对。
  const mixed = visible.some(step => step.kind === 'reasoning')
  const chain = mixed ? (zh ? '执行过程' : 'Process') : (zh ? '调用链' : 'Tool chain')
  const label = running
    ? open
      ? chain
      : (activeLabel || (zh ? (mixed ? '正在执行' : '正在调用工具') : (mixed ? 'Working' : 'Calling tools')))
    : status === 'failed' || failed ? `${chain}${zh ? ' · 有失败步骤' : ' · contains errors'}`
      : status === 'stopped' ? `${chain}${zh ? ' · 已停止' : ' · stopped'}`
        : chain
  return <section className="process-timeline" aria-label={chain}>
    <Button type="button" variant="ghost" size="sm" className="process-timeline-summary h-auto w-full justify-start px-0 py-0 text-left font-normal" aria-expanded={open} aria-controls={id} onClick={() => setExpanded(!open)}>
      <StepIcon status={running ? 'running' : status === 'failed' || failed ? 'failed' : status} />
      <span className="process-timeline-summary-label">{label}</span>
      <span className="process-timeline-meta">
        <span className="process-timeline-count">{steps.length} {zh ? '步' : 'steps'}</span>
        {running && <span className="process-timeline-state">{stateLabel('running', zh)}</span>}
        <ChevronRight className={open ? 'process-timeline-chevron is-open size-4' : 'process-timeline-chevron size-4'} aria-hidden="true" />
      </span>
    </Button>
    {open && <ol id={id} className="process-timeline-list">{visible.map(step => <ProcessRow key={step.id} step={step} language={language} />)}</ol>}
  </section>
}
