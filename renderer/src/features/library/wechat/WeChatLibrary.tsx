import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Clock, Images, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import type {
  WeChatBindingDTO,
  WeChatMaterialCapability,
  WeChatMaterialItem,
} from '@/types/service-models'
import { LibraryEmptyState, LibraryNavItem, LibrarySidebarSection } from '@/components/ui/library/index'
import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { WechatIcon } from '@/components/icons/WechatIcon'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { t } from '@/lib/i18n'
import { useLibrarySections, usePreferences, useSettingsNav } from '@/store/preferences'
import {
  deleteWeChatMaterial,
  getWeChatBinding,
  getWeChatMaterialCapability,
  saveWeChatMaterial,
  toWeChatMaterialError,
  uploadWeChatMaterial,
  WECHAT_MATERIAL_TYPES,
  type WeChatMaterialKind,
  type WeChatMaterialType,
} from '@/lib/api/wechat-materials'
import { MaterialDetailsPanel } from './MaterialDetailsPanel'
import { PermanentMaterials } from './PermanentMaterials'
import { TemporaryMaterials } from './TemporaryMaterials'
import { isMaterialExpired, materialTypeIcon, materialTypeLabel } from './shared'

/** DTO 里的 `kind` 是宽松 string，进 API 前收成联合类型。 */
function asKind(value: string): WeChatMaterialKind {
  return value === 'temporary' ? 'temporary' : 'permanent'
}

type BindingState = 'loading' | 'error' | 'ready'

interface WeChatLibraryProps {
  /** 自身是否为当前激活的来源；用于「切走不重复拉取」的判定。 */
  active: boolean
}

/**
 * 资源库的「公众号」来源。
 *
 * 这一层只做**绑定门禁**：先问一次绑定状态，只有确实绑定过公众号时才挂载内层
 * `WeChatMaterialsBody`。好处是「未绑定时不发任何素材请求」由组件结构保证，
 * 而不是靠每个请求各自加判断 —— design.md §5 与任务书都要求这一点。
 */
export function WeChatLibrary({ active }: WeChatLibraryProps) {
  const language = usePreferences((state) => state.language)
  const navigate = useNavigate()
  const setSettingsTab = useSettingsNav((state) => state.setTab)
  const [state, setState] = useState<BindingState>('loading')
  const [binding, setBinding] = useState<WeChatBindingDTO | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [retryToken, setRetryToken] = useState(0)
  const loadedKeyRef = useRef<string | null>(null)
  const requestIdRef = useRef(0)

  useCachedPageEffect(() => {
    if (!active) return
    const key = `${retryToken}`
    if (loadedKeyRef.current === key) return

    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setState('loading')
    getWeChatBinding()
      .then((result) => {
        if (requestId !== requestIdRef.current) return
        loadedKeyRef.current = key
        setBinding(result)
        setErrorText(null)
        setState('ready')
      })
      .catch((error) => {
        if (requestId !== requestIdRef.current) return
        // 失败不写 key：离开再回来会重新问一次；用户也可以点重试。
        setErrorText(
          toWeChatMaterialError(
            error,
            t('admin.wechat_materials_binding_failed', language),
          ).message,
        )
        setState('error')
      })
  }, [active, language, retryToken])

  if (state === 'loading') {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
          {t('admin.wechat_materials_binding_loading', language)}
        </p>
      </div>
    )
  }

  if (state === 'error') {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <LibraryEmptyState
          icon={RefreshCw}
          title={t('admin.wechat_materials_binding_failed', language)}
          description={errorText ?? undefined}
          actionLabel={t('common.retry', language)}
          onAction={() => {
            loadedKeyRef.current = null
            setRetryToken((value) => value + 1)
          }}
        />
      </div>
    )
  }

  if (!binding?.bound) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <LibraryEmptyState
          icon={WechatIcon}
          title={t('admin.wechat_materials_unbound_title', language)}
          description={t('admin.wechat_materials_unbound_desc', language)}
          actionLabel={t('admin.wechat_materials_go_bind', language)}
          onAction={() => {
            setSettingsTab('account')
            navigate('/settings')
          }}
        />
      </div>
    )
  }

  return <WeChatMaterialsBody active={active} />
}

/**
 * 已绑定公众号后的主体：左栏（永久 / 临时 + 类型）+ 中栏 + 右侧详情。
 *
 * 所有写操作（上传 / 保存 / 删除）与能力自检都集中在这里，子组件只负责渲染与
 * 上报选中项 —— 这样「操作完成后要刷新哪些数据」只有一处判断。
 */
function WeChatMaterialsBody({ active }: { active: boolean }) {
  const language = usePreferences((state) => state.language)
  const sections = useLibrarySections((state) => state.sections)
  const toggleSection = useLibrarySections((state) => state.toggleSection)

  const [view, setView] = useState<WeChatMaterialKind>('permanent')
  // 类型同时是「永久素材的分栏」和「上传对话框的文件过滤器」，所以提到 body 层。
  const [materialType, setMaterialType] = useState<WeChatMaterialType>('image')
  const [selected, setSelected] = useState<WeChatMaterialItem | null>(null)
  const [revision, setRevision] = useState(0)
  const [temporaryTotal, setTemporaryTotal] = useState(0)
  // 搜索词由中栏两栏共用（与类型一致）：切换永久/临时时保留，避免来回切换丢关键词。
  const [searchQuery, setSearchQuery] = useState('')
  const [capability, setCapability] = useState<WeChatMaterialCapability | null>(null)
  const [capabilityError, setCapabilityError] = useState<string | null>(null)
  const [capabilityChecking, setCapabilityChecking] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<WeChatMaterialItem | null>(null)
  const capabilityKeyRef = useRef<string | null>(null)
  const capabilityRequestIdRef = useRef(0)

  const refreshCapability = useCallback(async () => {
    const requestId = capabilityRequestIdRef.current + 1
    capabilityRequestIdRef.current = requestId
    setCapabilityChecking(true)
    try {
      const result = await getWeChatMaterialCapability()
      if (requestId !== capabilityRequestIdRef.current) return
      setCapability(result)
      setCapabilityError(null)
      // 只有拿到结果才记「这次 revision 问过了」；失败不记，下次进入会重问。
      capabilityKeyRef.current = `${revision}`
    } catch (error) {
      if (requestId !== capabilityRequestIdRef.current) return
      setCapability(null)
      setCapabilityError(
        toWeChatMaterialError(
          error,
          t('admin.wechat_materials_capability_failed', language),
        ).message,
      )
    } finally {
      if (requestId === capabilityRequestIdRef.current) setCapabilityChecking(false)
    }
  }, [language, revision])

  useCachedPageEffect(() => {
    if (!active) return
    if (capabilityKeyRef.current === `${revision}`) return
    void refreshCapability()
  }, [active, refreshCapability, revision])

  const handleUpload = useCallback(
    async (kind: WeChatMaterialKind) => {
      setUploading(true)
      try {
        const item = await uploadWeChatMaterial(kind, materialType)
        // null = 用户在本地文件对话框里取消，不是错误，什么都不做。
        if (item === null) return
        toast.success(t('admin.wechat_materials_uploaded', language))
        setSelected(item)
        setRevision((value) => value + 1)
      } catch (error) {
        toast.error(
          toWeChatMaterialError(
            error,
            t('admin.wechat_materials_upload_failed', language),
          ).message,
        )
      } finally {
        setUploading(false)
      }
    },
    [language, materialType],
  )

  const handleSave = useCallback(
    async (item: WeChatMaterialItem) => {
      // 已过期的临时素材在微信侧已经不可取回（design.md §6③），直接说清楚，
      // 不要等后端报错 —— 这个请求注定失败。
      if (isMaterialExpired(item, Date.now())) {
        toast.error(t('admin.wechat_materials_save_expired', language))
        return
      }
      setSaving(true)
      try {
        const path = await saveWeChatMaterial(
          item.mediaId,
          asKind(item.kind),
          item.type,
          item.name,
        )
        // 空串 = 用户取消保存对话框。
        if (!path) return
        toast.success(t('admin.wechat_materials_saved', language, { path }))
      } catch (error) {
        toast.error(
          toWeChatMaterialError(
            error,
            t('admin.wechat_materials_save_failed', language),
          ).message,
        )
      } finally {
        setSaving(false)
      }
    },
    [language],
  )

  const confirmDelete = useCallback(async () => {
    const target = deleteTarget
    if (!target) return
    setDeleting(true)
    try {
      await deleteWeChatMaterial(target.mediaId, asKind(target.kind))
      toast.success(t('admin.wechat_materials_deleted', language))
      setDeleteTarget(null)
      setSelected((current) => (current?.mediaId === target.mediaId ? null : current))
      setRevision((value) => value + 1)
    } catch (error) {
      toast.error(
        toWeChatMaterialError(
          error,
          t('admin.wechat_materials_delete_failed', language),
        ).message,
      )
    } finally {
      setDeleting(false)
    }
  }, [deleteTarget, language])

  // 侧栏徽标：永久素材的数量只能来自能力自检的 counts（微信的列表接口只回当前页），
  // 临时素材用服务端索引的 total。
  const permanentCount = useMemo(() => {
    if (!capability?.ok || !capability.counts) return undefined
    return Object.values(capability.counts).reduce<number>(
      (sum, value) => sum + (value ?? 0),
      0,
    )
  }, [capability])

  const select = useCallback((item: WeChatMaterialItem) => setSelected(item), [])

  return (
    <>
      <div className="flex h-full min-h-0 bg-[color-mix(in_srgb,var(--background)_96%,var(--secondary))]">
      <aside
        className="flex w-[236px] shrink-0 flex-col overflow-hidden border-r border-border/70 bg-card/75 py-3 shadow-[2px_0_12px_-6px_rgba(0,0,0,0.06)] backdrop-blur-md"
        style={{
          width: 236,
          minWidth: 236,
          maxWidth: 236,
        }}
      >
        <ScrollArea
          className="min-h-0 flex-1" contentClassName="px-2 space-y-0.5"

        >
          {/* 顶层两项直接铺在侧栏顶部，不套分组标题 —— 与其他资源库一致（来源已由资源库
              顶部的来源切换器表达），分组标题只留给「类型」这种子分组。 */}
          <LibraryNavItem
            icon={Images}
            label={t('admin.wechat_materials_nav_permanent', language)}
            active={view === 'permanent'}
            count={permanentCount}
            onClick={() => setView('permanent')}
          />
          <LibraryNavItem
            icon={Clock}
            label={t('admin.wechat_materials_nav_temporary', language)}
            active={view === 'temporary'}
            count={temporaryTotal > 0 ? temporaryTotal : undefined}
            onClick={() => setView('temporary')}
          />

          {/* 类型既是「当前列表的类型分栏」，也是上传对话框的文件过滤器（永久/临时共用）。 */}
          <LibrarySidebarSection
            open={sections.wechatMaterialTypes ?? true}
            onToggle={() => toggleSection('wechatMaterialTypes')}
            label={t('admin.wechat_materials_type_section', language)}
          >
            <div className="space-y-0.5">
              {WECHAT_MATERIAL_TYPES.map((value) => (
                <LibraryNavItem
                  key={value}
                  icon={materialTypeIcon(value)}
                  label={materialTypeLabel(value, language)}
                  active={materialType === value}
                  onClick={() => setMaterialType(value)}
                />
              ))}
            </div>
          </LibrarySidebarSection>
        </ScrollArea>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[color-mix(in_srgb,var(--background)_94%,var(--secondary))]">
        <div
          className={
            view === 'permanent' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'
          }
        >
          <PermanentMaterials
            active={active && view === 'permanent'}
            revision={revision}
            selectedId={selected?.mediaId ?? null}
            onSelect={select}
            materialType={materialType}
            onUpload={() => void handleUpload('permanent')}
            capability={capability}
            capabilityError={capabilityError}
            capabilityChecking={capabilityChecking}
            onRefreshCapability={() => void refreshCapability()}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
          />
        </div>
        <div
          className={
            view === 'temporary' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'
          }
        >
          <TemporaryMaterials
            active={active && view === 'temporary'}
            revision={revision}
            selectedId={selected?.mediaId ?? null}
            onSelect={select}
            materialType={materialType}
            onUpload={() => void handleUpload('temporary')}
            onTotalChange={setTemporaryTotal}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
          />
        </div>
      </div>

      <MaterialDetailsPanel
        item={selected}
        uploading={uploading}
        saving={saving}
        deleting={deleting}
        onUpload={() => void handleUpload(view)}
        onSave={() => {
          if (selected) void handleSave(selected)
        }}
        onDelete={() => setDeleteTarget(selected)}
      />
      </div>

      <SimpleDeleteDialog
        isOpen={deleteTarget !== null}
        title={t('admin.wechat_materials_delete_title', language)}
        message={
          deleteTarget !== null && asKind(deleteTarget.kind) === 'temporary'
            ? t('admin.wechat_materials_delete_confirm_temporary', language)
            : t('admin.wechat_materials_delete_confirm_permanent', language)
        }
        confirmLabel={t('admin.wechat_materials_delete', language)}
        t={(key) => t(key, language)}
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </>
  )
}
