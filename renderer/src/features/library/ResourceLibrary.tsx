import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Cloud, HardDrive, Settings } from "lucide-react";
import { WechatIcon } from "@/components/icons/WechatIcon";
import { Button } from "@/components/ui/button";
import { useSearchParams } from "react-router-dom";
import { CloudLibrary } from "@/features/library/cloud/CloudLibrary";
import { LocalLibrary } from "@/features/library/local/LocalLibrary";
import { WeChatLibrary } from "@/features/library/wechat/WeChatLibrary";
import { useAuth } from "@/contexts/AuthContext";
import { useOfficialAuth } from "@/contexts/OfficialAuthContext";
import { SegmentedTabs } from "@/components/ui/SegmentedTabs";
import { usePreferences } from "@/store/preferences";
import { useCloudService } from "@/store/cloud-service";
import { t } from "@/lib/i18n";
import { usePortalTarget } from "@/hooks/usePortalTarget";
import { localLibraryCopy } from "@/features/library/local/copy";
import { LocalLibrarySettingsDialog } from "@/features/library/local/entry/LocalLibrarySettingsDialog";
import {
  isLibrarySource,
  SOURCE_STORAGE_KEY,
  WECHAT_SOURCE_ENABLED,
  type LibrarySource,
} from "./source";

export function ResourceLibrary() {
  const { isAuthenticated } = useAuth();
  const { isAuthenticated: isOfficialAuthenticated } = useOfficialAuth();
  const cloudService = useCloudService((state) => state.service);
  const language = usePreferences((state) => state.language);
  const [searchParams, setSearchParams] = useSearchParams();
  const copy = localLibraryCopy[language];

  // 标题栏的「选项」入口：弹窗内容就是系统设置里「资源库」分组的设置面板
  // （与设置页共用 SettingsPane / SettingsTabBody / TAB_GROUPS 一套实现）。
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 槽位在窗口标题栏的最小化按钮左侧。这里不传 enabled —— 入口属于资源库窗口本身，
  // 与当前来源标签页无关：云端 / MO云 / 本地 / 微信哪一页在显示都常驻。
  const optionsSlot = usePortalTarget("[data-library-options-title-bar-slot]");

  // 「云端」这一侧可不可用取决于当前云服务要谁的登录：自部署站点看站点会话，
  // MO云 看官方账号（应用启动门禁本就要求它，这里只是别把两种登录混为一谈）。
  const cloudAvailable =
    cloudService === "mo" ? isOfficialAuthenticated : isAuthenticated;

  const source = useMemo<LibrarySource>(() => {
    if (!cloudAvailable) return "local";

    const querySource = searchParams.get("source");
    if (isLibrarySource(querySource)) return querySource;

    const storedSource = window.localStorage.getItem(SOURCE_STORAGE_KEY);
    return isLibrarySource(storedSource) ? storedSource : "cloud";
  }, [cloudAvailable, searchParams]);

  useEffect(() => {
    if (cloudAvailable)
      window.localStorage.setItem(SOURCE_STORAGE_KEY, source);

    const querySource = searchParams.get("source");
    const hasLocalOnlyParams = !cloudAvailable && searchParams.has("view");
    if (querySource !== source || hasLocalOnlyParams) {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.set("source", source);
          if (!cloudAvailable) next.delete("view");
          return next;
        },
        { replace: true },
      );
    }
  }, [cloudAvailable, searchParams, setSearchParams, source]);

  const switchSource = useCallback(
    (nextSource: LibrarySource) => {
      if (nextSource === source) return;
      window.localStorage.setItem(SOURCE_STORAGE_KEY, nextSource);
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.set("source", nextSource);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams, source],
  );

  // 「云端」是一个整体：自部署与 MO云 都归在同一个 TAB 下，两者的切换入口只有左侧
  // 菜单栏头像浮窗里的 CloudServiceSwitch（见 UserPreferencesMenu）。TAB 文案不再随
  // 云服务改名 —— 否则同一块资源库在两种云下会被读成两个不同的页面，而它们共用的
  // 正是同一套侧栏/工具栏/浏览区。
  const cloudTabLabel = t("admin.resource_library_cloud", language);

  const sources = [
    {
      value: "cloud" as const,
      label: cloudTabLabel,
      icon: Cloud,
    },
    {
      value: "local" as const,
      label: t("admin.resource_library_local", language),
      icon: HardDrive,
    },
    // 公众号来源先收起来（见 `WECHAT_SOURCE_ENABLED` 的注释）：页面留着、入口不摆，
    // 想恢复只改那一个开关。
    ...(WECHAT_SOURCE_ENABLED
      ? [
          {
            value: "wechat" as const,
            label: t("admin.resource_library_wechat", language),
            icon: WechatIcon,
          },
        ]
      : []),
  ];

  // 方向键 / Home / End 的键盘导航不再手写：SegmentedTabs 内部（Nova ToggleGroup）
  // 已经做了「切值 + 把焦点带到新选项」，这里少一份重复实现就少一处会走样的行为。

  // 与本地资源库的「使用指南」图标同一套尺寸与悬停样式，投放进标题栏同一行。
  // 标题栏槽位要它撑满整行高，所以用 icon-sm 再覆盖成 h-full / w-10。
  const optionsAction = (
    <Button
      variant="ghost"
      size="icon-sm"
      data-library-settings="options"
      onClick={() => setSettingsOpen(true)}
      title={copy.settings}
      aria-label={copy.settings}
      className="window-no-drag h-full w-10 rounded-none text-muted-foreground"
    >
      <Settings size={15} />
    </Button>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-[color-mix(in_srgb,var(--background)_96%,var(--secondary))]">
      {/* 两者都是 portal（一个投到标题栏槽位，一个投到 body），在文档流里不占位。 */}
      {optionsSlot && createPortal(optionsAction, optionsSlot)}
      {settingsOpen && (
        <LocalLibrarySettingsDialog
          copy={copy}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {/* 顶栏规格对齐各菜单页的 PageHeader：h-14 / px-6 / 1.05rem 半粗标题 + -0.02em 字距，
          这样资源库与其它菜单切来切去时，标题带不会忽高忽低、字号也不会跳。 */}
      <div className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-border/70 bg-card/92 px-6 backdrop-blur-sm">
        {/* 左侧：资源库标题 + 云端 / 本地来源切换。 */}
        <div className="flex shrink-0 items-center gap-4">
          <div className="flex min-w-0 items-center">
            <span className="truncate text-[1.05rem] font-semibold tracking-[-0.02em]">
              {t("admin.resource_library", language)}
            </span>
          </div>
          {cloudAvailable && (
            <SegmentedTabs
              size="sm"
              fill={false}
              className="shrink-0"
              ariaLabel={t("admin.resource_library", language)}
              value={source}
              onChange={switchSource}
              options={sources.map(({ value, label, icon }) => ({ value, label, icon }))}
              itemAttributes={(value) => ({
                "data-library-source": value,
                "aria-controls": `resource-library-${value}`,
              })}
            />
          )}
        </div>

        {/* 右侧动作区：本地资源库的动作按钮（导入 / 数据库备份 / 关闭资源库）右对齐。
            MO云 存储配额胶囊已移除 —— 侧栏底部的配额组件显示的是同一份用量。 */}
        <div className="flex shrink-0 items-center gap-2">
          {/* 资源库顶栏的动作槽位：页面级动作都投放进来，与标题、来源切换同处一行 ——
              本地标签页的「导入 / 数据库备份 / 关闭资源库」来自 `LocalLibraryWorkbench`，
              云端胶卷页的「新建胶卷」来自 `CloudFilmRolls`（都用 `usePortalTarget` +
              `createPortal`）。槽位恒定存在，投放什么、是否投放由各页自判。 */}
          <div data-library-toolbar-slot="" className="flex shrink-0 items-center gap-2" />
        </div>
      </div>

      {/* 三个来源标签页常驻挂载（只切显示）。大图浏览的「仅浏览区域」不靠这一层：
          各页把预览渲染在自己的浏览区 `<main data-library-browse-region>` 里，浮层
          按根节点所在的那块 DOM 区域决定占位（见 components/ui/browse-area.tsx）。 */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {cloudAvailable && (
          <div
            id="resource-library-cloud"
            role="tabpanel"
            aria-label={cloudTabLabel}
            className={
              source === "cloud"
                ? "flex min-h-0 flex-1 flex-col overflow-hidden"
                : "hidden"
            }
          >
            <CloudLibrary />
          </div>
        )}
        <div
          id="resource-library-local"
          role="tabpanel"
          aria-label={t("admin.resource_library_local", language)}
          className={
            source === "local"
              ? "flex min-h-0 flex-1 flex-col overflow-hidden"
              : "hidden"
          }
        >
          <LocalLibrary active={source === "local"} />
        </div>
        <div
          id="resource-library-wechat"
          role="tabpanel"
          aria-label={t("admin.resource_library_wechat", language)}
          className={
            source === "wechat"
              ? "flex min-h-0 flex-1 flex-col overflow-hidden"
              : "hidden"
          }
        >
          <WeChatLibrary active={source === "wechat"} />
        </div>
      </div>
    </div>
  );
}
