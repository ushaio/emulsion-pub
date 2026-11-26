import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { PageHeader } from '@/components/layout/PageHeader'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useDataRevision } from '@/hooks/useDataRevision'
import { useAuth } from '@/contexts/AuthContext'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { CLOUD_SERVICE_FALLBACK_PATH, useCloudService } from '@/store/cloud-service'
import { usePreferences, useSettingsNav } from '@/store/preferences'
import { t } from '@/lib/i18n'
import { definedRecord } from '@/lib/desktop/wails-contracts'
import { settingsModalLayerZ } from '@/lib/ui/overlay-layers'
import { cn } from '@/lib/utils'
import {GetSettings, UpdateSettings} from '@/../bindings/mo-gallery-desktop/app'
import { Save, X } from 'lucide-react'
import { Spinner } from '@/components/ui/spinner'
import { getErrorMessage } from '@/pages/settings/shared'
import { useFirstVisibleMenuPath } from '@/components/layout/Sidebar'
import { SettingsPane } from '@/pages/settings/SettingsPane'
import { SettingsTabBody } from '@/pages/settings/SettingsTabBody'
import {
  CONFIG_TABS,
  OFFLINE_SETTINGS_TABS,
  SELF_HOSTED_ONLY_TABS,
  TAB_GROUPS,
  TAB_META,
  type Tab,
} from '@/pages/settings/tabs'

// 分组导航本身（分组、标签、图标、保存方式与可用性集合）在 ./settings/tabs 里定义：
// 资源库窗口标题栏的「选项」弹窗要渲染其中的「资源库」分组，两处共用同一份目录。
// 本页只负责配置的加载 / 保存与页头，「左边导航 + 右边正文」的结构在 SettingsPane /
// SettingsTabBody 里，和弹窗共用。

export function SettingsPage() {
  const { isAuthenticated, token, isReady: authReady } = useAuth()
  const { user: officialUser, isReady: officialReady } = useOfficialAuth()
  const cloudService = useCloudService((state) => state.service)
  const { language } = usePreferences()
  const settingsRevision = useDataRevision('settings')
  const { tab, setTab } = useSettingsNav()
  const navigate = useNavigate()
  const [config, setConfig] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  // 已取得 config 对应的「身份 + settings 版本」；null 表示尚未取过。
  // 用标识而不是布尔 loading：首帧就能判断要不要显示骨架，不会先闪一下空表单；
  // 且退出登录 / 切换账号后 token 变化会让旧 config 自动失效，无需在 effect 里清状态。
  const [configKey, setConfigKey] = useState<string | null>(null)
  // 统一保存的未保存标记：按标签记录，便于在导航项上提示
  const [dirtyTabs, setDirtyTabs] = useState<Set<Tab>>(() => new Set())
  const knownTab = tab in TAB_META ? tab : 'site'
  // 关闭设置页时的兜底落点：与登录 / 默认落点同一条规则（首页可能已被「菜单栏」关掉）。
  const defaultMenuPath = useFirstVisibleMenuPath()
  // MO云 模式下「站点」标签由官方账号驱动（个人主页维护），不要求站点登录；
  // 自部署专有的标签（评论 / 存储源）在该模式下直接不可用，见 SELF_HOSTED_ONLY_TABS。
  const moCloud = cloudService === 'mo'
  const moSiteMode = moCloud && !!officialUser
  const tabAvailable = (key: Tab) => {
    if (moCloud && SELF_HOSTED_ONLY_TABS.has(key)) return false
    return isAuthenticated || (key === 'site' && moSiteMode) || OFFLINE_SETTINGS_TABS.has(key)
  }
  // 会话与官方账号都是**异步**恢复的（`isReady`）。恢复完成之前不要按「当前可用性」
  // 回退标签：那样会先渲染「外观」、等 token 到位再跳回存下来的标签 —— 从外面看就是
  // 弹窗刚出现时闪了一下，且只在「恢复还没跑完就点开设置」时发生（所以是偶发）。
  const navReady = authReady && officialReady
  const activeTab: Tab = !navReady
    ? knownTab
    : tabAvailable(knownTab)
      ? knownTab
      : 'appearance'
  const dirty = dirtyTabs.size > 0
  // 会话未恢复完时，配置类标签按「要拉配置」处理（先出骨架）：否则会先渲染一屏空表单，
  // 等 token 到位再切骨架再填值，同样是一次可见的闪。
  const needsConfig = CONFIG_TABS.has(activeTab) && (navReady ? isAuthenticated : true)
  const wantedConfigKey = `${token ?? ''}:${settingsRevision}`
  const configReady = !needsConfig || configKey === wantedConfigKey
  // 在途请求的标识，避免切标签造成的重复渲染重复发请求
  const inflightRef = useRef<string | null>(null)

  useEffect(() => {
    // 还没拿到站点会话就别发请求：会话未恢复完时 `needsConfig` 是保守值（先出骨架），
    // 这时打过去只会 401。等 `isAuthenticated` 翻真、`navReady` 到位再拉。
    if (!needsConfig || configReady || !isAuthenticated) return
    if (inflightRef.current === wantedConfigKey) return

    inflightRef.current = wantedConfigKey
    void GetSettings()
      .then(result => setConfig(definedRecord(result)))
      .catch(err => { console.error('获取设置失败:', err) })
      // 失败也记标识：与旧行为一致地渲染空表单，而不是卡在骨架里；
      // 下次 settings 版本变化或重新登录时会再试。
      .finally(() => {
        inflightRef.current = null
        setConfigKey(wantedConfigKey)
      })
  }, [needsConfig, configReady, wantedConfigKey, isAuthenticated])

  // 改动来自当前标签，据此在导航项上标记未保存
  const updateConfig = (key: string, value: string) => {
    setConfig(prev => ({ ...prev, [key]: value }))
    setDirtyTabs(prev => prev.has(activeTab) ? prev : new Set(prev).add(activeTab))
  }

  const handleSave = async () => {
    if (!isAuthenticated) return
    setSaving(true)
    try {
      const result = await UpdateSettings(config)
      setConfig(definedRecord(result))
      setDirtyTabs(new Set())
      toast.success('设置已保存')
    } catch (error: unknown) {
      toast.error('保存失败: ' + getErrorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  // 设置是主窗口内的弹窗（/settings 路由），关闭＝回到进入设置前的页面（底层菜单页仍在）；
  // 历史里没有上一页（要么直接打开、要么前进回来）时退回默认落点 —— 首页只是侧栏里能
  // 被「设置 · 菜单栏」关掉的一个入口，不能再拿它当兜底：MO云 模式下首页没有站点会话
  // 门禁，兜到 `/home` 就会把「已经隐藏的首页」直接渲染出来。
  const closeSettings = () => {
    const index = (window.history.state as { idx?: number } | null)?.idx ?? 0
    if (index > 0) navigate(-1)
    // 未连站点会话：MO云 回云空间，自部署回连接站点页（与 `/` 的 LandingRoute 同口径）。
    else if (isAuthenticated) navigate(defaultMenuPath)
    else navigate(moCloud ? CLOUD_SERVICE_FALLBACK_PATH : '/connect')
  }

  const groups = TAB_GROUPS
    .map(group => ({
      ...group,
      // 同上：会话没恢复完时先不做可用性过滤，免得导航栏先少几项、再补回来。
      tabs: group.tabs.filter(({ key }) => !navReady || tabAvailable(key)),
    }))
    .filter(group => group.tabs.length > 0)

  // 只有走统一保存的标签才显示顶部按钮，自带保存的标签在正文内部提交
  const activeSaveMode = TAB_META[activeTab].save
  const showSaveButton = isAuthenticated && activeSaveMode === 'unified'

  return (
    <Dialog open onOpenChange={(next) => { if (!next) closeSettings() }}>
      <DialogContent
        showCloseButton={false}
        // 声明数值层级：设置弹窗内部再打开的确认框 / 下拉 / 气泡提示会自动抬到 170 之上，
        // 不再被弹窗本体（以及 121、50 那些档位）盖住。见 lib/ui/overlay-layers.ts。
        layerZ={settingsModalLayerZ}
        // 只淡入、不缩放：设置弹窗是 max-w-6xl × 800px 的大块，enter 动画里的 scale
        // 会让合成器在首帧按 95% 栅格化、落地帧再整块重栅格化，配合 shadow-2xl 这类
        // 大半径投影容易掉一帧 —— 观感就是「弹窗出现时闪一下」。（遮罩那条同类问题见
        // components/ui/dialog.tsx 里摘掉 backdrop-blur 的注释。）
        className="desktop-settings-page top-[calc(2.25rem_+_(100vh_-_2.25rem)/2)] z-[170] flex h-[min(800px,calc(100vh-3.25rem))] w-full sm:max-w-6xl flex-col gap-0 overflow-hidden p-0 data-open:zoom-in-100 data-closed:zoom-out-100"

      >
        {/* Dialog 需要有一个标题供读屏用；视觉上标题由下面的 PageHeader 承担。 */}
        <DialogTitle className="sr-only">{t('admin.page_settings', language)}</DialogTitle>

        {/* 页头占满整行（含左侧分组栏之上）：标题、统一保存与关闭。设置现在是弹窗，
            关闭＝回到进入设置前的页面（底层菜单页仍在原处）。 */}
        <PageHeader
          title={t('admin.page_settings', language)}
          actions={(
            <>
              {showSaveButton && (
                <>
                  {/* 未保存态：一个点 + 一句「要手动保存」，脏了才点亮。原来无论脏不脏都
                      挂一行 11px 灰字，看不出「现在需不需要动手」。 */}
                  <span
                    className={cn(
                      'flex items-center gap-1.5 text-label-sm',
                      dirty ? 'text-foreground' : 'text-muted-foreground',
                    )}
                  >
                    {dirty && <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />}
                    {dirty ? '有未保存的修改' : '本页修改需手动保存'}
                  </span>
                  <Button onClick={handleSave} disabled={saving || !dirty}>
                    {saving ? <Spinner className="size-3.5" /> : <Save size={14} className="size-3.5" />}
                    {saving ? '保存中...' : t('common.save', language)}
                  </Button>
                </>
              )}
              <Button type="button" variant="ghost" size="icon-sm" onClick={closeSettings} title={t('common.close', language)} aria-label={t('common.close', language)}
                className="rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground">
                <X size={17} className="size-[17px]" />
              </Button>
            </>
          )}
        />

        <SettingsPane
          groups={groups}
          activeTab={activeTab}
          onSelectTab={setTab}
          dirtyTabs={dirtyTabs}
        >
          <SettingsTabBody
            tab={activeTab}
            onSelectTab={setTab}
            config={config}
            updateConfig={updateConfig}
            configReady={configReady}
          />
        </SettingsPane>
      </DialogContent>
    </Dialog>
  )
}
