import { ArrowDown, ArrowUp } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { t, type Locale } from '@/lib/i18n'
import {
  useCloudLibrarySidebar,
  type CloudLibrarySidebarEntryKey,
} from '@/store/preferences'

// 扩展项在侧栏里的名字：与侧栏导航项同一份文案（胶卷管理 / Film Rolls）。
function entryLabel(key: CloudLibrarySidebarEntryKey, lang: Locale) {
  return key === 'filmRolls' ? t('admin.film_rolls', lang) : key
}

/**
 * 「全部资源」右键菜单「管理」打开的侧栏管理弹窗：决定胶卷管理这个
 * 扩展选项是否显示在左侧栏，以及它的先后顺序（全部落在
 * useCloudLibrarySidebar 里持久化）。全部资源 / 精选是固定项，不在这里管理。
 * 它默认不启用，和本地资源库的扩展项同一套口径。
 */
export function CloudLibrarySidebarDialog({ language, onClose }: { language: Locale; onClose: () => void }) {
  const order = useCloudLibrarySidebar((state) => state.order)
  const hidden = useCloudLibrarySidebar((state) => state.hidden)
  const setEntryHidden = useCloudLibrarySidebar((state) => state.setEntryHidden)
  const moveEntry = useCloudLibrarySidebar((state) => state.moveEntry)

  return (
    // 受控 Dialog：原手写遮罩点击 / 关闭按钮 / Escape 由 Radix 提供，保留原来的 z-[80] 层级。
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-md gap-0 p-5 z-[80]">
        <DialogHeader>
          <DialogTitle>{t('admin.sidebar_manage_title', language)}</DialogTitle>
          <DialogDescription className="sr-only">
            {t('admin.sidebar_manage_title', language)}
          </DialogDescription>
        </DialogHeader>
        <div className="mt-5 space-y-2">
          {order.map((key, index) => (
            <div key={key} className="flex items-center gap-3 rounded-lg border p-3" style={{ borderColor: 'var(--border)' }}>
              <label className="flex min-w-0 flex-1 items-center gap-3 cursor-pointer">
                <Checkbox
                  checked={!hidden.includes(key)}
                  onCheckedChange={(checked) => setEntryHidden(key, checked !== true)}
                />
                <span className="min-w-0">
                  <span className="block truncate text-sm">{entryLabel(key, language)}</span>
                </span>
              </label>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title={t('admin.sidebar_move_up', language)}
                  aria-label={t('admin.sidebar_move_up', language)}
                  disabled={index === 0}
                  onClick={() => moveEntry(key, -1)}
                >
                  <ArrowUp />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title={t('admin.sidebar_move_down', language)}
                  aria-label={t('admin.sidebar_move_down', language)}
                  disabled={index === order.length - 1}
                  onClick={() => moveEntry(key, 1)}
                >
                  <ArrowDown />
                </Button>
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
