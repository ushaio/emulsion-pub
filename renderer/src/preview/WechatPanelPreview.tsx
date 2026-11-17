/**
 * 临时预览：把公众号素材信息栏的几种状态并排摆出来，便于人工核对布局与文案。
 * 仅使用组件本身（不触碰 Wails 绑定）；核对完成后整个 src/preview 目录与
 * wechat-panel-preview.html 一起删除。
 */
import { useEffect } from 'react'
import { WeChatMaterialItem } from '@/types/service-models'
import { usePreferences } from '@/store/preferences'
import { MaterialDetailsPanel } from '@/features/library/wechat/MaterialDetailsPanel'
import { Button } from '@/components/ui/button'

const permanent = Object.assign(new WeChatMaterialItem(), {
  mediaId: 'Kk7hPQ_2BKQ9vYwLx0TzR4nA1sD5fG8hJ3mN6pQ9',
  kind: 'permanent',
  type: 'image',
  name: '01-封面-横版.jpg',
  title: '公众号封面',
  description: '用于文章头图的横版封面素材',
  updateTime: '2026-09-18 10:24:00',
  uploadedAt: '2026-09-18 10:24:00',
  expired: false,
  size: 2_486_240,
  hasContent: true,
}) as WeChatMaterialItem

const temporary = Object.assign(new WeChatMaterialItem(), {
  mediaId: 'tmp_bV7xY2cR4mK9pQ1sT6wZ8nL3hD5fG0jA',
  kind: 'temporary',
  type: 'video',
  name: '宣传片-竖版.mp4',
  uploadedAt: '2026-10-02 09:05:00',
  updateTime: '2026-10-02 09:05:00',
  expiresAt: new Date(Date.now() + 42 * 3_600_000).toISOString(),
  expired: false,
  size: 18_874_368,
  hasContent: true,
}) as WeChatMaterialItem

const expired = Object.assign(new WeChatMaterialItem(), {
  mediaId: 'tmp_expired_1a2b3c4d5e6f7g8h9i0j',
  kind: 'temporary',
  type: 'voice',
  name: '口播-版本三.mp3',
  uploadedAt: '2026-09-20 18:40:00',
  expiresAt: new Date(Date.now() - 6 * 3_600_000).toISOString(),
  expired: true,
  size: 3_145_728,
  hasContent: true,
}) as WeChatMaterialItem

const noop = () => undefined

const SCENARIOS = [
  { key: 'permanent', item: permanent },
  { key: 'temporary', item: temporary },
  { key: 'expired', item: expired },
  { key: 'empty', item: null as WeChatMaterialItem | null },
]

export function WechatPanelPreview() {
  const language = usePreferences((state) => state.language)
  const setLanguage = usePreferences((state) => state.setLanguage)

  /* 预览固定先给中文，便于核对；语言存档在当前列表里可直接切换。 */
  useEffect(() => {
    if (usePreferences.getState().language !== 'zh') setLanguage('zh')
  }, [setLanguage])

  return (
    <div
      className="min-h-screen"
      style={{ backgroundColor: 'var(--background)', color: 'var(--foreground)' }}
    >
      <div className="flex items-center gap-2 p-4">
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')}
        >
          {language === 'zh' ? '切到英文' : 'Switch to Chinese'}
        </Button>
        <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
          公众号素材信息栏预览（永久 / 临时 / 已过期 / 未选中）
        </span>
      </div>
      <div className="flex items-start gap-6 px-4 pb-8">
        {SCENARIOS.map((scenario) => (
          <div
            key={scenario.key}
            className="flex h-[820px] overflow-hidden rounded-xl border"
            style={{ borderColor: 'var(--border)' }}
          >
            <MaterialDetailsPanel
              item={scenario.item}
              uploading={false}
              saving={false}
              deleting={false}
              onUpload={noop}
              onSave={noop}
              onDelete={noop}
            />
          </div>
        ))}
      </div>
    </div>
  )
}
