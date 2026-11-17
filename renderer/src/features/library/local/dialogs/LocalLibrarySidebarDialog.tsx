import { ArrowDown, ArrowUp } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { InfoTip } from '@/components/ui/HoverTip'
import { useLanguage } from '@/contexts/LanguageContext'
import { useLocalLibrarySidebar, type LocalLibrarySidebarEntryKey } from '@/store/preferences'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import { peopleCopy } from '@/features/library/local/people/copy'
import type { FacesPluginStatus } from '@/features/library/local/people/api'

// 扩展项在侧栏里的名字：与工作台左栏同一份 copy（实况图 / Live Photos），
// 「人物」沿用人物面板自己的导航文案，「相似图检查」直接取工作台自己的 copy，
// 避免两处各写一份。
function entryLabel(key: LocalLibrarySidebarEntryKey, lang: 'zh' | 'en', copy: LocalLibraryCopy) {
  if (key === 'videos') return copy.videos
  if (key === 'livePhoto') return copy.livePhoto
  if (key === 'nearDuplicates') return copy.nearDuplicates
  return peopleCopy[lang].navLabel
}

/**
 * 扩展项的说明文本。这里必须如实写明「人物」是插件提供的：它不是内置功能，
 * 插件没装好时连勾选框都不该可点（见 docs/library-extensions.md 的验收条款）。
 * 也正因如此，禁用态照常显示角标 —— 那时候它正是「为什么勾不上」的唯一解释。
 * 「相似图检查」补一句它靠什么判定：用户要能一眼知道这不是 AI 语义检索。
 */
function entryHint(key: LocalLibrarySidebarEntryKey, lang: 'zh' | 'en', facePlugin: FacesPluginStatus | null, copy: LocalLibraryCopy): string | null {
  if (key === 'nearDuplicates') return copy.nearDuplicatesHint
  if (key !== 'people') return null
  return facePlugin?.available ? peopleCopy[lang].pluginProvided : peopleCopy[lang].pluginMissing
}

/**
 * 「全部资源」右键菜单「管理侧栏」打开的弹窗：决定 视频 / Live Photo / 人物 / 相似图检查这几个
 * 扩展选项是否显示在左侧栏，以及它们的先后顺序（全部落在 useLocalLibrarySidebar 里持久化）。
 * 它们都默认不进侧栏（「人物」例外：装了 faces@1 插件就默认显示），要用户在这里手动加。
 * 全部资源 / 收藏 是固定项，不在这里管理。
 *
 * 「人物」还多一层门禁：它由 faces@1 插件提供，插件不可用时勾选框禁用（勾了也不会显示）。
 */
export function LocalLibrarySidebarDialog({ copy, facePlugin, onClose }: { copy: LocalLibraryCopy; facePlugin: FacesPluginStatus | null; onClose: () => void }) {
  const { lang } = useLanguage()
  const order = useLocalLibrarySidebar((state) => state.order)
  const hidden = useLocalLibrarySidebar((state) => state.hidden)
  const setEntryHidden = useLocalLibrarySidebar((state) => state.setEntryHidden)
  const moveEntry = useLocalLibrarySidebar((state) => state.moveEntry)
  const peopleAvailable = facePlugin?.available === true

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent className="z-[80] sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-base font-medium">{copy.sidebarManageTitle}</DialogTitle>
          <DialogDescription className="sr-only">{copy.sidebarManageTitle}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {order.map((key, index) => {
            const disabled = key === 'people' && !peopleAvailable
            const hint = entryHint(key, lang, facePlugin, copy)
            return (
              <div key={key} className="flex items-center gap-3 rounded-lg border p-3">
                <Label className={`flex min-w-0 flex-1 items-center gap-3 ${disabled ? 'cursor-not-allowed opacity-60' : ''}`}>
                  <Checkbox
                    checked={!hidden.includes(key) && !disabled}
                    disabled={disabled}
                    onCheckedChange={(value) => setEntryHidden(key, value !== true)}
                  />
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span className="min-w-0 truncate text-sm">{entryLabel(key, lang, copy)}</span>
                    {hint ? <InfoTip text={hint} /> : null}
                  </span>
                </Label>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    title={copy.sidebarMoveUp}
                    aria-label={copy.sidebarMoveUp}
                    disabled={index === 0}
                    onClick={() => moveEntry(key, -1)}
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    title={copy.sidebarMoveDown}
                    aria-label={copy.sidebarMoveDown}
                    disabled={index === order.length - 1}
                    onClick={() => moveEntry(key, 1)}
                  >
                    <ArrowDown />
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}
