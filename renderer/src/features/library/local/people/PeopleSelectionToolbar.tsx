/**
 * 一级人物列表的批量操作工具栏。形态与资源库的 LocalAssetSelectionToolbar 完全一致
 * （同一个 LibrarySelectionBar/Button 壳体、同样是浮在浏览区底部那一行），
 * 所以「勾选 → 出现工具栏」这套手感在两个视图里是同一个。
 *
 * 只放批量安全的动作：合并 / 标记已确认 / 隐藏 / 删除分组。改名与设封面需要「某一个
 * 人物 + 某一张脸」，留在一级双击进入的详情页与右栏信息栏里，不在这里重复一套。
 */
import { CheckCircle2, EyeOff, Loader2, Merge, Trash2, X } from 'lucide-react'
import { LibrarySelectionBar, LibrarySelectionButton } from '@/components/ui/library/index'
import { peopleText, type PeopleCopy } from './copy'

interface Props {
  copy: PeopleCopy
  selectedCount: number
  busy: boolean
  canMerge: boolean
  onMerge: () => void
  onConfirm: () => void
  onHide: () => void
  onDelete: () => void
  onClear: () => void
}

export function PeopleSelectionToolbar({
  copy,
  selectedCount,
  busy,
  canMerge,
  onMerge,
  onConfirm,
  onHide,
  onDelete,
  onClear,
}: Props) {
  return (
    <div className="pointer-events-none absolute bottom-16 left-1/2 z-30 -translate-x-1/2">
      <LibrarySelectionBar countLabel={peopleText(copy.groupSelectedCount, { count: selectedCount })}>
        <LibrarySelectionButton
          icon={busy ? Loader2 : Merge}
          label={copy.mergeSelected}
          title={canMerge ? copy.mergeSelected : copy.mergeNoTarget}
          disabled={busy || !canMerge}
          onClick={onMerge}
        />
        <LibrarySelectionButton
          icon={CheckCircle2}
          label={copy.confirmGroup}
          title={copy.confirmGroup}
          disabled={busy}
          onClick={onConfirm}
        />
        <LibrarySelectionButton
          icon={EyeOff}
          label={copy.hideGroup}
          title={copy.hideGroup}
          disabled={busy}
          onClick={onHide}
        />
        <LibrarySelectionButton
          icon={Trash2}
          label={copy.deleteGroup}
          title={copy.deleteGroup}
          intent="destructive"
          disabled={busy}
          onClick={onDelete}
        />
        <div className="mx-0.5 h-4 w-px" style={{ backgroundColor: 'var(--border)' }} />
        <LibrarySelectionButton
          icon={X}
          label={`${copy.clearSelection} (Esc)`}
          title={`${copy.clearSelection} (Esc)`}
          disabled={busy}
          onClick={onClear}
        />
      </LibrarySelectionBar>
    </div>
  )
}
