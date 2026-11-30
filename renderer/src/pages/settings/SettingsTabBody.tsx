import { useEffect, useRef } from 'react'
import { ScrollArea } from '@/components/ui/scroll-area'
import { motion } from 'motion/react'
import { Skeleton } from '@/components/admin/Skeleton'
import { AgentExtensionsTab } from '@/components/settings/AgentExtensionsTab'
import { useRiseIn } from '@/lib/ui/motion-presets'
import { AboutTab } from './AboutTab'
import { AccountTab } from './AccountTab'
import { AiTab } from './AiTab'
import { AiScenesTab } from './AiScenesTab'
import { AiUsageTab } from './AiUsageTab'
import { AppearanceTab } from './AppearanceTab'
import { ArticleWorkspaceSection } from './ArticleWorkspaceSection'
import { BrowserExtensionTab } from './BrowserExtensionTab'
import { CacheTab } from './CacheTab'
import { CommentsTab } from './CommentsTab'
import { ExperimentalTab } from './ExperimentalTab'
import { LocalEmbeddingSettings } from './LocalEmbeddingSettings'
import { LocalFaceSettings } from './LocalFaceSettings'
import { LocalLibraryTab } from './LocalLibraryTab'
import { ImageSearchTab } from './ImageSearchTab'
import { LibraryPersonalizationTab } from './LibraryPersonalizationTab'
import { LibraryLocationTab } from './LibraryLocationTab'
import { LogTab } from './LogTab'
import { MenuBarTab } from './MenuBarTab'
import { NodeRuntimeStatusLink } from './NodeRuntimeCard'
import { PersonalProfileTab } from './PersonalProfileTab'
import { SiteTab } from './SiteTab'
import { StorageTab } from './StorageTab'
import { FULL_HEIGHT_TABS, type Tab } from './tabs'

// 正文的呼吸与列宽只在这里定一次：左栏之外 32px 留白（24px 时标题几乎贴着边线，
// 一屏四五个分组叠起来会显得挤），正文列宽恒定 max-w-5xl。满高标签（ai / cache /
// plugins / agent 扩展）自己管布局，不套这一层。
const BODY_PADDING = 'px-8 py-7'
const BODY_COLUMN = 'w-full max-w-5xl'

interface SettingsTabBodyProps {
  tab: Tab
  /** 正文里的跨标签跳转（如「本地资源库」→「缓存」）。 */
  onSelectTab: (key: Tab) => void
  /** 云端 settings；只有 site / comments 用得上。 */
  config: Record<string, string>
  updateConfig: (key: string, value: string) => void
  /** false = 当前标签确实要等云端 config，先显示表单骨架。 */
  configReady?: boolean
}

/**
 * 设置页右侧正文：按当前标签渲染对应面板。
 *
 * 与 `SettingsPane` 一起构成「两边共用一套」的另一半 —— 系统设置页与资源库窗口的
 * 「选项」弹窗都用它，所以同一个标签在两处的渲染结果不会分叉。
 *
 * 注意 `config` / `updateConfig` 是从**设置页**传下来的云端 settings：弹窗不拉取 config，
 * 只能传空对象。当前「资源库」分组里没有 CONFIG_TABS（site / comments），传空无影响；
 * 若以后把需要云端 config 的标签放进该分组，弹窗必须自己去取，否则只会一直显示骨架。
 */
export function SettingsTabBody({
  tab,
  onSelectTab,
  config,
  updateConfig,
  configReady = true,
}: SettingsTabBodyProps) {
  const riseIn = useRiseIn()
  const bodyScrollRef = useRef<HTMLDivElement>(null)

  // 换标签后正文回到顶部：沿用上一个标签的滚动位置，新面板会先停在半截、
  // 再被自己的高度夹回去，看起来就是「切换时右面抖一下」。
  useEffect(() => {
    bodyScrollRef.current?.scrollTo({ top: 0 })
  }, [tab])

  return (
    <ScrollArea viewportRef={bodyScrollRef} className="min-h-0 flex-1 overflow-hidden" contentClassName={FULL_HEIGHT_TABS.has(tab) ? undefined : BODY_PADDING} scrollable={!FULL_HEIGHT_TABS.has(tab)}>
      {/* 骨架只在「当前标签确实要等云端 config」时出现。满高标签（ai / cache 等）
          各自有贴合自身布局的骨架，这里不再用表单骨架覆盖它们。 */}
      {!configReady ? (
        <ConfigFormSkeleton />
      ) : tab === 'ai' ? (
        <div className="h-full min-h-0">
          <AiTab />
        </div>
      ) : tab === 'ai-scenes' ? (
        <div className="h-full min-h-0">
          <AiScenesTab onManageModels={() => onSelectTab('ai')} />
        </div>
      ) : tab === 'agent-extensions' ? (
        <div className="h-full min-h-0">
          <AgentExtensionsTab />
        </div>
      ) : tab === 'plugins' ? (
        <ScrollArea className="h-full min-h-0" contentClassName={BODY_PADDING}>
          <StorageTab mode="plugins" />
        </ScrollArea>
      ) : tab === 'cache' ? (
        <div className="h-full min-h-0">
          <CacheTab />
        </div>
      ) : (
        // 换标签时正文整体淡入 + 上移 4px：先告诉用户「这一屏已经换过了」，
        // 顺带盖住各面板首帧量出高度时的细小跳动。降低动效偏好下退化为直接出现。
        //
        // 「关于」页是唯一不按表单排版的标签：它自己是一条居中中轴，宽度上限由自己定。
        // 这里不给它 `max-w-5xl`，否则中轴落在「1024 阅读列」的中心而不是正文区的中心
        // （1024 列在本层是贴左的，窗口越宽偏得越多）。其余标签仍用 BODY_COLUMN。
        <motion.div key={tab} {...riseIn} className={tab === 'about' ? 'w-full' : BODY_COLUMN}>
          {tab === 'site' && <SiteTab config={config} updateConfig={updateConfig} />}
          {tab === 'personal-profile' && <PersonalProfileTab />}
          {tab === 'appearance' && <AppearanceTab />}
          {tab === 'storage' && <StorageTab mode="sources" />}
          {tab === 'library-personalization' && <LibraryPersonalizationTab />}
          {tab === 'local-library' && <LocalLibraryTab onManageCache={() => onSelectTab('cache')} />}
          {tab === 'image-search' && <ImageSearchTab />}
          {tab === 'library-location' && <LibraryLocationTab />}
          {tab === 'ai-usage' && <AiUsageTab />}
          {tab === 'local-people' && (
            <div className="space-y-6">
              {/* Node 运行环境的完整卡片只在「插件」页（下载与兜底开关都是插件宿主的运维动作）；
                  这里只回答「人脸识别能不能跑」，缺运行时才给一个去插件页的入口。 */}
              <NodeRuntimeStatusLink onOpenPlugins={() => onSelectTab('plugins')} />
              <LocalFaceSettings />
            </div>
          )}
          {tab === 'local-semantic' && <LocalEmbeddingSettings onChooseBackend={() => onSelectTab('experimental')} />}
          {tab === 'browser-extension' && <BrowserExtensionTab />}
          {tab === 'experimental' && <ExperimentalTab />}
          {tab === 'local-articles' && <ArticleWorkspaceSection />}
          {tab === 'comments' && <CommentsTab config={config} updateConfig={updateConfig} />}
          {tab === 'account' && <AccountTab />}
          {tab === 'log' && <LogTab />}
          {tab === 'about' && <AboutTab />}
          {tab === 'menu-bar' && <MenuBarTab />}
        </motion.div>
      )}
    </ScrollArea>
  )
}

// 站点 / 评论标签的表单骨架。与正文同为 max-w-5xl，且只在带内边距的容器里渲染，
// 切换时不会产生位置跳动。
function ConfigFormSkeleton() {
  return (
    <div className={`${BODY_COLUMN} space-y-6`}>
      <Skeleton className="h-4 w-20" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-4 w-16" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-9 w-full" />
    </div>
  )
}
