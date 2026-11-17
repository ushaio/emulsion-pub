import { useEffect, useState } from 'react'
import {
  Check,
  Clock,
  Copy,
  Download,
  FileText,
  Info,
  Trash2,
  Upload,
} from 'lucide-react'
import type { WeChatMaterialItem } from '@/types/service-models'
import { WechatIcon } from '@/components/icons/WechatIcon'
import {
  LibraryDetailsAction,
  LibraryDetailsEmpty,
  LibraryDetailsFooter,
  LibraryDetailsHeader,
  LibraryDetailsPanel,
  LibraryDetailsSection,
  LibraryDetailsSyncCard,
  LibraryKvItem,
  LibraryKvList,
  LibraryMetaRow,
  LibraryStatusPill,
} from '@/components/ui/library/index'
import { usePreferences } from '@/store/preferences'
import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { MaterialThumb } from './MaterialThumb'
import {
  formatLibrarySize,
  formatMaterialTime,
  formatRemaining,
  isMaterialExpired,
  materialTypeIcon,
  materialTypeLabel,
  useNow,
} from './shared'

interface MaterialDetailsPanelProps {
  item: WeChatMaterialItem | null
  uploading: boolean
  saving: boolean
  deleting: boolean
  onUpload: () => void
  onSave: () => void
  onDelete: () => void
}

/**
 * 右侧详情栏（320px，与云端 / 本地资源库同一套 `LibraryDetailsPanel`）。
 *
 * 结构照云端（`PhotoInfoSidebar`）与本地（`LocalAssetDetails`）两栏：顶部合并卡片
 * （预览图 + 标题 + 标记工具条）→ 内容来源卡片 → 基本信息 / 素材信息两个可折叠
 * 区块 → 贴底操作区。素材 ID 这类逐行字段走键值列表（值可复制），类型 / 时间 /
 * 体积这类短参数走两列卡片网格；操作按钮不再挤在标题下方，而是收进贴底操作区。
 *
 * 预览没有走 `LibraryDetailsPreview` —— 那个组件渲染成 `<button>`，而微信素材目前
 * 没有可打开的预览通道，做成按钮会给出不存在的交互承诺。这里自己拼一个静态预览，
 * 但内容仍然是同一个按需缩略图组件（拿不到就退回类型图标）。
 */
export function MaterialDetailsPanel({
  item,
  uploading,
  saving,
  deleting,
  onUpload,
  onSave,
  onDelete,
}: MaterialDetailsPanelProps) {
  const language = usePreferences((state) => state.language)
  const now = useNow()
  const [basicOpen, setBasicOpen] = useState(true)
  const [materialInfoOpen, setMaterialInfoOpen] = useState(true)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  /* 切换素材时收起复制反馈，也不让上一张的对勾留在新素材上。 */
  useEffect(() => {
    setCopiedKey(null)
  }, [item?.mediaId])

  if (!item) {
    /* `LibraryDetailsEmpty` 本身就是完整的 320px 信息栏外壳（与内容态同宽同边框），
       外面再套一层 `LibraryDetailsPanel` 会变成「可滚动外壳里再放一个外壳」，
       云端（PhotoInfoSidebar）与本地（LocalAssetDetails）都是直接返回它。 */
    return (
      <LibraryDetailsEmpty
        icon={WechatIcon}
        message={t('admin.wechat_materials_select_hint', language)}
      />
    )
  }

  const expired = isMaterialExpired(item, now)
  const isTemporary = item.kind === 'temporary'
  const sizeText = formatLibrarySize(item.size)
  const remainingText = formatRemaining(item.expiresAt, now, language)

  const copyValue = async (value: string, key: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 1500)
    } catch {
      /* 剪贴板不可用时静默失败（与本地资源库的复制路径一致） */
    }
  }

  /* 素材 ID 的复制按钮：与本地资源库「文件信息」里的复制同款（10px 图标 +
     hover 才浮现），点完在原地换成对勾。 */
  const idCopyAction = (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      disabled={!item.mediaId}
      onClick={() => void copyValue(item.mediaId, 'mediaId')}
      title={copiedKey === 'mediaId' ? t('common.copied', language) : t('admin.copy_link', language)}
      aria-label={t('admin.copy_link', language)}
      className="size-4 shrink-0 rounded p-0"
      style={{ color: copiedKey === 'mediaId' ? 'var(--primary)' : 'var(--muted-foreground)' }}
    >
      {copiedKey === 'mediaId' ? <Check size={10} /> : <Copy size={10} />}
    </Button>
  )

  /* 基本信息：素材 ID（整行等宽，可复制） + 类型 / 上传时间 / 更新时间 / 大小
     （短字段，两列卡片网格，与云端「基本信息」同款）。 */
  const metaCards = [
    {
      key: 'type',
      label: t('admin.wechat_materials_details_type', language),
      value: materialTypeLabel(item.type, language),
    },
    {
      key: 'size',
      label: t('admin.wechat_materials_details_size', language),
      value: sizeText ?? '',
      mono: true,
    },
    {
      key: 'uploaded',
      label: t('admin.wechat_materials_details_uploaded_at', language),
      value: item.uploadedAt ? formatMaterialTime(item.uploadedAt, language) : '',
      mono: true,
    },
    {
      key: 'updated',
      label: t('admin.wechat_materials_details_updated_at', language),
      value: item.updateTime ? formatMaterialTime(item.updateTime, language) : '',
      mono: true,
    },
  ].filter((card) => card.value !== '')

  return (
    <LibraryDetailsPanel>
      {/* ── 顶部合并卡片：预览图 + 标题 + 标记工具条 ── */}
      <LibraryDetailsHeader
        preview={
          <div className="aspect-[4/3] w-full">
            <MaterialThumb
              preview
              mediaId={item.mediaId}
              kind={isTemporary ? 'temporary' : 'permanent'}
              materialType={item.type}
              label={item.name}
              icon={materialTypeIcon(item.type)}
            />
          </div>
        }
        title={
          <h2
            className="break-all text-sm font-semibold leading-snug"
            style={{ color: 'var(--foreground)' }}
          >
            {item.name}
          </h2>
        }
        marks={
          <div className="flex flex-wrap items-center gap-1">
            <LibraryStatusPill
              icon={materialTypeIcon(item.type)}
              tone="neutral"
              label={materialTypeLabel(item.type, language)}
            />
            {isTemporary &&
              (expired ? (
                <LibraryStatusPill
                  icon={Clock}
                  tone="danger"
                  label={t('admin.wechat_materials_expired', language)}
                />
              ) : (
                <LibraryStatusPill icon={Clock} tone="warning" label={remainingText} />
              ))}
          </div>
        }
      />

      {/* ── 内容来源卡片（参考稿 .sync 区块）：素材来自公众号，永久素材长期有效、
          临时素材 3 天后失效，倒计时挂在卡片尾部（与本地「已上传 / 未上传」卡片同款）。 ── */}
      <LibraryDetailsSyncCard
        ok={!isTemporary}
        icon={isTemporary ? Clock : WechatIcon}
        title={t(
          isTemporary
            ? 'admin.wechat_materials_source_temporary'
            : 'admin.wechat_materials_source_permanent',
          language,
        )}
        subtitle={item.mediaId}
        trailing={
          isTemporary ? (
            <LibraryStatusPill
              icon={Clock}
              tone={expired ? 'danger' : 'warning'}
              label={expired ? t('admin.wechat_materials_expired', language) : remainingText}
            />
          ) : undefined
        }
      />

      {/* ── 基本信息：素材 ID（可复制）+ 类型 / 时间 / 大小（两列卡片网格） ── */}
      <LibraryDetailsSection
        label={t('admin.basic_info', language)}
        icon={Info}
        open={basicOpen}
        onToggle={() => setBasicOpen((value) => !value)}
      >
        <LibraryKvList>
          <LibraryKvItem
            label={t('admin.wechat_materials_details_media_id', language)}
            value={item.mediaId}
            mono
            action={idCopyAction}
          />
        </LibraryKvList>
        {metaCards.length > 0 && (
          <div className="mt-2 grid grid-cols-2 gap-2">
            {metaCards.map((card) => (
              <LibraryMetaRow
                key={card.key}
                label={card.label}
                value={card.value}
                mono={card.mono}
                card
              />
            ))}
          </div>
        )}
      </LibraryDetailsSection>

      {/* ── 素材信息：名称 / 标题 / 描述 / 有效期（微信侧的字段，与本地「拍摄参数」同位） ── */}
      <LibraryDetailsSection
        label={t('admin.wechat_materials_material_section', language)}
        icon={FileText}
        open={materialInfoOpen}
        onToggle={() => setMaterialInfoOpen((value) => !value)}
      >
        <LibraryKvList>
          <LibraryKvItem
            label={t('admin.wechat_materials_details_name', language)}
            value={item.name}
          />
          {item.title && (
            <LibraryKvItem
              label={t('admin.wechat_materials_details_title', language)}
              value={item.title}
            />
          )}
          {item.description && (
            <LibraryKvItem
              label={t('admin.wechat_materials_details_description', language)}
              value={item.description}
            />
          )}
          <LibraryKvItem
            label={t('admin.wechat_materials_details_period', language)}
            value={remainingText}
          />
        </LibraryKvList>

        {/* 临时素材的提醒（原样保留）：过期后微信侧不可取回；未过期时提醒及时保存。 */}
        {isTemporary && (
          <p
            className="mt-2 text-[10px] leading-relaxed"
            style={{ color: expired ? 'var(--destructive)' : 'var(--muted-foreground)' }}
          >
            {expired
              ? t('admin.wechat_materials_save_expired', language)
              : t('admin.wechat_materials_temporary_details_hint', language)}
          </p>
        )}
      </LibraryDetailsSection>

      {/* ── 操作区（参考稿 .ins-foot：常驻贴底）：上传 / 保存到本地 / 删除 ── */}
      <LibraryDetailsFooter>
        <div className="flex flex-col gap-2">
          <LibraryDetailsAction
            icon={Upload}
            label={t('admin.wechat_materials_upload', language)}
            onClick={onUpload}
            primary
            loading={uploading}
          />
          <div className="flex items-center gap-1.5">
            <div className="min-w-0 flex-1">
              <LibraryDetailsAction
                compact
                icon={Download}
                label={t('admin.wechat_materials_save', language)}
                onClick={onSave}
                disabled={!item.hasContent || expired}
                loading={saving}
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={onDelete}
              disabled={deleting}
              title={t('admin.wechat_materials_delete', language)}
              aria-label={t('admin.wechat_materials_delete', language)}
              className="h-[34px] w-9 shrink-0 border-destructive/35 text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 size={13} className={deleting ? 'animate-spin' : ''} />
            </Button>
          </div>
        </div>
      </LibraryDetailsFooter>
    </LibraryDetailsPanel>
  )
}
