import { Clock } from 'lucide-react'
import type { WeChatMaterialItem } from '@/types/service-models'
import { Button } from '@/components/ui/button'
import { LibraryCardBadge, LibraryStatusPill } from '@/components/ui/library/index'
import type { WeChatMaterialKind } from '@/lib/api/wechat-materials'
import { t } from '@/lib/i18n'
import type { Locale } from '@/lib/i18n'
import { MaterialThumb } from './MaterialThumb'
import {
  formatLibrarySize,
  formatMaterialTime,
  formatRemaining,
  isMaterialExpired,
  materialTypeIcon,
  materialTypeLabel,
} from './shared'

interface MaterialListRowProps {
  item: WeChatMaterialItem
  kind: WeChatMaterialKind
  language: Locale
  now: number
  selected: boolean
  onSelect: (item: WeChatMaterialItem) => void
}

/**
 * 列表视图的单行素材（永久 / 临时共用一个骨架）：缩略图 + 名称 + 元信息一行，
 * 外加过期角标；临时素材未过期时再挂剩余有效期胶囊（与瓦片上的标记同一套）。
 * 骨架与胶卷列表行（RollRow）同款 —— 小缩略图盒 + 两行文字、hover / 选中底色。
 * 元信息的时间位按来源取舍：临时的关键信息是剩余有效期，永久是更新时间。
 */
export function MaterialListRow({ item, kind, language, now, selected, onSelect }: MaterialListRowProps) {
  const expired = isMaterialExpired(item, now)
  const size = formatLibrarySize(item.size)
  const metaParts = [
    materialTypeLabel(item.type, language),
    size,
    kind === 'temporary' && item.expiresAt
      ? formatRemaining(item.expiresAt, now, language)
      : formatMaterialTime(item.updateTime || item.uploadedAt, language),
  ].filter((part): part is string => Boolean(part))

  return (
    // 整行即点击目标（铺满列表行、内部有块级子元素）：ghost 变体 + h-auto/p-0 覆写掉
    // Button 的固定高度与内边距，选中底色仍走 style，悬停底色用 hover:bg-secondary 压掉 ghost 的灰底。
    <Button
      type="button"
      variant="ghost"
      title={item.name}
      onClick={() => onSelect(item)}
      className="h-auto w-full justify-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-secondary"
      style={{ backgroundColor: selected ? 'var(--accent)' : undefined }}
    >
      <span
        className="h-10 w-14 shrink-0 overflow-hidden rounded-md border"
        style={{ borderColor: 'var(--border)' }}
      >
        <MaterialThumb
          mediaId={item.mediaId}
          kind={kind}
          materialType={item.type}
          label={item.name}
          icon={materialTypeIcon(item.type)}
          className="h-full w-full"
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-medium" style={{ color: 'var(--foreground)' }}>
          {item.name}
        </span>
        <span className="mt-0.5 block truncate text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
          {metaParts.join(' · ')}
        </span>
      </span>
      {expired && <LibraryCardBadge warn>{t('admin.wechat_materials_expired', language)}</LibraryCardBadge>}
      {kind === 'temporary' && !expired && item.expiresAt && (
        <LibraryStatusPill
          icon={Clock}
          tone="warning"
          label={formatRemaining(item.expiresAt, now, language)}
          title={t('admin.wechat_materials_details_period', language)}
        />
      )}
    </Button>
  )
}
