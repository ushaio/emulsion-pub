import { ScrollArea } from '@/components/ui/scroll-area'
import type { ComposeMessage } from '@/lib/zine/ai/compose-message'
import type { QuickLayoutPlan } from '@/lib/zine/ai/quick-create'
import type { ZineAsset, ZineProject } from '@/lib/zine/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { PageThumb } from './PageThumb'
import './zine-assistant.css'

interface Props {
  data: ComposeMessage
  language: 'zh' | 'en'
  project: ZineProject | null
  readOnly: boolean
  /** No live session, but this card re-opens itself from the current project when used. */
  reopenable: boolean
  disabled: boolean
  assets?: ZineAsset[]
  selected?: string[]
  plan?: QuickLayoutPlan
  checked: boolean
  draft: boolean
  retry: boolean
  onRetry: () => void
  onToggle: (id: string) => void
  onReview: () => void
  onSelect: (id: string) => void
  onCheck: (value: boolean) => void
  onApply: () => void
  onUndo: () => void
}

export function ZineComposeMessageCard(p: Props) {
  const zh = p.language === 'zh'
  const t = (cn: string, en: string) => zh ? cn : en
  const selected = p.selected ?? p.data.assetIds
  const result = p.data.result
  // 结果阶段列全部方案，预览阶段只列被确认的那一条 —— 编号仍按结果里的顺序，便于和讨论对上。
  const proposals = result ? (p.data.stage === 'result' ? result.proposals : result.proposals.filter(item => item.id === p.data.proposalId)) : []
  // A card that can re-open itself stays operable even though its live session is gone; only a
  // closed card (or a busy editor) blocks its controls.
  const blocked = (p.readOnly && !p.reopenable) || p.disabled || (p.retry && p.data.stage !== 'materials')
  const name = (id: string) => p.project?.assets.find(asset => asset.id === id)?.fileName ?? id
  // 本地库素材的 fileName 是哈希存储名（7b4e566e…dee.jpeg），直接铺在卡片上等于把库的内部命名
  // 当成文案；回退文案统一截短，辨认靠缩略图与悬停提示。
  const readable = (fileName: string) => {
    const dot = fileName.lastIndexOf('.')
    const stem = dot > 0 ? fileName.slice(0, dot) : fileName
    return /^[0-9a-f]{16,}$/i.test(stem) ? `${stem.slice(0, 6)}…${stem.slice(-4)}${dot > 0 ? fileName.slice(dot) : ''}` : fileName
  }
  const thumbnails = (ids: string[]) => <div className="flex flex-wrap gap-1.5">{ids.map(id => {
    const asset = p.project?.assets.find(item => item.id === id)
    return <span key={id} title={name(id)} className="max-w-16 truncate">
      {asset?.previewUrl ? <img src={asset.previewUrl} alt={name(id)} loading="lazy" className="zine-compose-thumb h-12 w-12 object-cover" /> : <span className="zine-compose-thumb__name">{readable(name(id))}</span>}
    </span>
  })}</div>
  return <section className="zine-compose-message text-foreground">
    {p.readOnly && !p.reopenable && <p className="text-muted-foreground">{p.data.stage === 'applied'
      ? t('内页已追加；撤销记录已随会话结束失效。', 'The pages were appended; the undo history expired with the session.')
      : t('历史记录，不能在此继续操作。输入 /快速成刊 可重新开始。', 'Historical record; this card can no longer be used here. Enter /quick-compose to start again.')}</p>}
    {p.retry && !p.readOnly && <Button type="button" variant="outline" size="xs" className="w-full" disabled={p.disabled || p.draft} onClick={p.onRetry}>{t('重新审阅（保留反馈）', 'Retry review (keep feedback)')}</Button>}
    {p.data.stage === 'materials' && <>
      <p>{t('已选', 'Selected')}: {selected.length} / 40</p>
      {!selected.length && <p role="status" className="text-muted-foreground">{(p.assets ?? p.project?.assets ?? []).length ? t('请选择至少一张照片再开始审阅。', 'Select at least one photo to begin the review.') : t('请先从编辑器素材栏导入照片，再输入 /快速成刊。', 'Import photos from the editor materials panel, then enter /quick-compose.')}</p>}
      {selected.length > 40 && <p role="status">{t('不会自动截断，请自行减少到 40 张以内。', 'Nothing was truncated. Reduce the selection to 40 photos or fewer.')}</p>}
      <ScrollArea className="max-h-56" contentClassName="grid grid-cols-4 gap-2">
        {(p.assets ?? p.project?.assets.filter(asset => p.data.assetIds.includes(asset.id)) ?? []).map(asset => <label key={asset.id} className="min-w-0 space-y-1">
          <img src={asset.previewUrl || asset.fullUrl} alt={asset.fileName} loading="lazy" className="zine-compose-thumb aspect-square w-full object-cover" />
          <span className="flex min-w-0 items-center gap-1"><Checkbox disabled={blocked} checked={selected.includes(asset.id)} onCheckedChange={() => p.onToggle(asset.id)} aria-label={asset.fileName} /><span className="truncate">{asset.fileName}</span></span>
        </label>)}
      </ScrollArea>
      <Button type="button" variant="outline" size="xs" className="w-full" disabled={blocked || !selected.length || selected.length > 40} onClick={p.onReview}>{t('审阅所选照片', 'Review selected photos')}</Button>
    </>}
    {result && <>
      {p.data.stage === 'result' && <div className="zine-compose-block">
        <p className="zine-compose-block__title">{t('需要留意的照片', 'Worth a look')}</p>
        {result.concerns.length ? <div className="zine-compose-concerns">{result.concerns.map((concern, index) => <div key={index} className="zine-compose-concern">
          <p>{concern.observation}</p><p className="text-muted-foreground">{concern.reason}</p><p>{concern.question}</p>
          {thumbnails(concern.assetIds)}
        </div>)}</div> : <p className="text-muted-foreground">{t('没有需要单独提醒的照片。', 'Nothing needs a separate note.')}</p>}
      </div>}
      <div className="zine-compose-block">
        <p className="zine-compose-block__title">{p.data.stage === 'result' ? t('可选方案', 'Options') : t('排版方案', 'Layout')}</p>
        <div className="zine-compose-proposals">{proposals.map(proposal => <section key={proposal.id} className="zine-compose-proposal">
          <div className="zine-compose-proposal__head">
            <span className="zine-compose-proposal__index">{result.proposals.indexOf(proposal) + 1}</span>
            <h4 className="zine-compose-proposal__title">{proposal.title}</h4>
          </div>
          <p>{proposal.concept}</p><p className="text-muted-foreground">{proposal.tradeoff}</p>
          <p className="zine-compose-proposal__meta">
            <span className="zine-compose-chip">{t('分组', 'Groups')} {proposal.sections.length}</span>
            <span className="zine-compose-chip">{t('照片', 'Photos')} {proposal.sections.reduce((sum, section) => sum + section.assetIds.length, 0)}</span>
            {proposal.excludedAssets.length > 0 && <span className="zine-compose-chip">{t('排除', 'Excluded')} {proposal.excludedAssets.length}</span>}
          </p>
          <details><summary className="cursor-pointer">{t('分组、素材顺序及排除理由', 'Groups, photo order and exclusions')}</summary>
            <div className="mt-2 space-y-2">{proposal.sections.map((section, index) => <div key={index} className="zine-compose-section">
              <p className="zine-compose-section__label"><span className="zine-compose-section__index">{index + 1}</span>{section.title}<span className="zine-compose-section__style">{section.style === 'airy' ? t('留白', 'Airy') : t('紧凑', 'Compact')}</span></p>
              <p>{section.rationale}</p>
              {thumbnails(section.assetIds)}
            </div>)}
              {proposal.excludedAssets.map(item => <p key={item.assetId} className="zine-compose-excluded">{t('排除', 'Excluded')} {readable(name(item.assetId))} — {item.reason}</p>)}
            </div>
          </details>
          {p.data.stage === 'result' && <Button type="button" variant="outline" size="xs" className="w-full" disabled={blocked} onClick={() => p.onSelect(proposal.id)}>{t('查看排版', 'Preview layout')}</Button>}
        </section>)}</div>
      </div>
      {p.data.stage === 'result' && result.limitations.length > 0 && <div className="zine-compose-block">
        <p className="zine-compose-block__title">{t('说明', 'Notes')}</p>
        <ul className="zine-compose-notes">{result.limitations.map((line, index) => <li key={index}>{line}</li>)}</ul>
      </div>}
      {p.data.stage === 'result' && result.nextQuestions.length > 0 && <div className="zine-compose-block">
        <p className="zine-compose-block__title">{t('待你确认', 'Your call')}</p>
        <ul className="zine-compose-notes">{result.nextQuestions.map((line, index) => <li key={index}>{line}</li>)}</ul>
      </div>}
    </>}
    {p.data.stage === 'preview' && <>
      {p.plan && p.project && <ScrollArea className="max-h-72" contentClassName="space-y-2" role="region" aria-label={t('排版预览', 'Layout preview')} tabIndex={0}>
        {p.plan.spreads.filter(spread => p.plan!.changedSpreadIds.includes(spread.id)).map(spread => <PageThumb key={spread.id} project={p.project!} spread={spread} fluid />)}
      </ScrollArea>}
      <label className="flex items-start gap-2"><Checkbox checked={p.checked} disabled={blocked || p.draft} onCheckedChange={(value) => p.onCheck(value === true)} /><span>{t('已核对照片顺序和排除项，仅追加内页，保留原稿。', 'I checked photo order and exclusions. Append inner pages only; preserve existing work.')}</span></label>
      {p.draft && !p.readOnly && <p role="status">{t('输入框有未发送反馈，请先发送或清空后再确认。', 'Send or clear the feedback draft before confirming.')}</p>}
      <Button type="button" size="xs" className="w-full" disabled={blocked || !p.checked || p.draft || !p.plan} onClick={p.onApply}>{t('确认追加内页', 'Confirm and append pages')}</Button>
    </>}
    {p.data.stage === 'applied' && <Button type="button" variant="outline" size="xs" className="w-full" disabled={blocked} onClick={p.onUndo}>{t('撤销本次成刊', 'Undo this composition')}</Button>}
    {p.data.stage === 'undone' && <p>{t('已撤销', 'Undone')}</p>}
  </section>
}
