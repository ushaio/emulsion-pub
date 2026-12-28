import { Activity, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ChevronLeft, ChevronRight, Cloud, HardDrive, Server, Settings, Upload } from "lucide-react";
import { WechatIcon } from "@/components/icons/WechatIcon";
import { Button } from "@/components/ui/button";
import { useSearchParams } from "react-router-dom";
import {
  applyLibraryNavigation,
  useLibraryNavigationHistory,
  type CloudLibraryView,
  type LibraryNavigationSnapshot,
} from "./navigation-history";
import { CloudLibrary } from "@/features/library/cloud/CloudLibrary";
import { UploadPage } from "@/pages/UploadPage";
import { LocalLibrary } from "@/features/library/local/LocalLibrary";
import { WeChatLibrary } from "@/features/library/wechat/WeChatLibrary";
import { useAuth } from "@/contexts/AuthContext";
import { useOfficialAuth } from "@/contexts/OfficialAuthContext";
import { SegmentedTabs } from "@/components/ui/SegmentedTabs";
import { usePreferences } from "@/store/preferences";
import { t } from "@/lib/i18n";
import { usePortalTarget } from "@/hooks/usePortalTarget";
import { localLibraryCopy } from "@/features/library/local/copy";
import { LocalLibrarySettingsDialog } from "@/features/library/local/entry/LocalLibrarySettingsDialog";
import {
  cloudServiceForLibrarySource,
  isCloudLibrarySource,
  isLibrarySource,
  SOURCE_STORAGE_KEY,
  WECHAT_SOURCE_ENABLED,
  type LibrarySource,
} from "./source";

export function ResourceLibrary() {
  const { isAuthenticated: siteConnected } = useAuth();
  const { isAuthenticated: isOfficialAuthenticated } = useOfficialAuth();
  const language = usePreferences((state) => state.language);
  const [searchParams, setSearchParams] = useSearchParams();
  const copy = localLibraryCopy[language];
  const uploadOpen = searchParams.get("action") === "upload";
  const [uploadVisited, setUploadVisited] = useState(uploadOpen);
  const uploadPanelRef = useRef<HTMLDivElement>(null);
  const uploadButtonRef = useRef<HTMLButtonElement>(null);
  const previousUploadVisibleRef = useRef(false);

  // 标题栏的「选项」入口：弹窗内容就是系统设置里「资源库」分组的设置面板
  // （与设置页共用 SettingsPane / SettingsTabBody / TAB_GROUPS 一套实现）。
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 槽位在窗口标题栏的最小化按钮左侧。这里不传 enabled —— 入口属于资源库窗口本身，
  // 与当前来源标签页无关：云端 / MO云 / 本地 / 微信哪一页在显示都常驻。
  const optionsSlot = usePortalTarget("[data-library-options-title-bar-slot]");

  // 两朵云**各自独立、可以同时在连接**：自部署看站点会话，MO云 看官方账号。
  // 各自连上就各自出现一个来源页签，不再通过切换谁「生效」来二选一。
  const siteCloudAvailable = siteConnected;
  const moCloudAvailable = isOfficialAuthenticated;
  const cloudAvailable = siteCloudAvailable || moCloudAvailable;
  // 本地库的「上传至云端」这类不带来源的入口默认落到自部署云端（连上时），否则 MO云。
  const preferredCloudSource = siteCloudAvailable ? "cloud" : "mo-cloud";

  const availableSources = useMemo<LibrarySource[]>(
    () => [
      ...(siteCloudAvailable ? (["cloud"] as const) : []),
      ...(moCloudAvailable ? (["mo-cloud"] as const) : []),
      "local" as const,
      ...(WECHAT_SOURCE_ENABLED ? (["wechat"] as const) : []),
    ],
    [moCloudAvailable, siteCloudAvailable],
  );

  const source = useMemo<LibrarySource>(() => {
    const querySource = searchParams.get("source");
    // 旧的 `?source=cloud` 深链在站点未连接时落到 MO云（旧版的云端入口），不把用户卡在不可用来源上。
    if (querySource === "cloud" && !siteCloudAvailable && moCloudAvailable) return "mo-cloud";
    if (isLibrarySource(querySource) && availableSources.includes(querySource)) return querySource;

    const storedSource = window.localStorage.getItem(SOURCE_STORAGE_KEY);
    if (isLibrarySource(storedSource) && availableSources.includes(storedSource)) return storedSource;
    return availableSources[0];
  }, [availableSources, moCloudAvailable, searchParams, siteCloudAvailable]);

  const activeCloudService = isCloudLibrarySource(source)
    ? cloudServiceForLibrarySource(source)
    : null;

  useEffect(() => {
    if (cloudAvailable)
      window.localStorage.setItem(SOURCE_STORAGE_KEY, source);

    const querySource = searchParams.get("source");
    const hasLocalOnlyParams = !cloudAvailable && (searchParams.has("view") || searchParams.has("action"));
    if (querySource !== source || hasLocalOnlyParams) {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.set("source", source);
          if (!cloudAvailable) { next.delete("view"); next.delete("action"); }
          return next;
        },
        { replace: true },
      );
    }
  }, [cloudAvailable, searchParams, setSearchParams, source]);

  const uploadVisible = activeCloudService !== null && uploadOpen;
  useEffect(() => {
    if (uploadVisible) {
      setUploadVisited(true);
      uploadPanelRef.current?.focus();
    } else if (previousUploadVisibleRef.current && activeCloudService !== null) {
      uploadButtonRef.current?.focus();
    }
    previousUploadVisibleRef.current = uploadVisible;
  }, [activeCloudService, uploadVisible, uploadVisited]);

  const toggleUpload = () => setSearchParams(current => {
    const next = new URLSearchParams(current);
    if (!isCloudLibrarySource(source)) next.set("source", preferredCloudSource);
    if (uploadOpen) next.delete("action");
    else next.set("action", "upload");
    return next;
  });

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

  // 两朵云各占一个来源页签（自部署 / MO云），本地与公众号照旧；标签文案直接使用
  // 云服务名称，避免「云端」这一个大词同时指代两个后端。
  const selfCloudLabel = t("admin.cloud_service_self", language);
  const moCloudLabel = t("admin.cloud_service_mo", language);

  const sources = [
    ...(siteCloudAvailable
      ? [
          {
            value: "cloud" as const,
            label: selfCloudLabel,
            icon: Server,
          },
        ]
      : []),
    ...(moCloudAvailable
      ? [
          {
            value: "mo-cloud" as const,
            label: moCloudLabel,
            icon: Cloud,
          },
        ]
      : []),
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
  const activeSourceLabel = sources.find((item) => item.value === source)?.label ?? "";

  // 方向键 / Home / End 的键盘导航不再手写：SegmentedTabs 内部（Nova ToggleGroup）
  // 已经做了「切值 + 把焦点带到新选项」，这里少一份重复实现就少一处会走样的行为。

  // 标签组右侧的上一步 / 下一步做的是「撤销 / 恢复浏览跳转」：回到上一个文件夹、
  // 集合、相册或来源，再往前恢复回来。记录与回放都在 navigation-history 里，这里只
  // 负责把来源与 URL 上的 view 一起写回去。
  const viewParam = searchParams.get("view");
  const cloudView: CloudLibraryView =
    viewParam === "albums" || viewParam === "film-rolls" ? viewParam : "photos";
  // 相册详情同样是 URL 上的浏览位置（`?view=albums&manage=<id>`），历史里一并记下；
  // 胶卷详情当前是页面内部状态，暂不参与回放。
  const albumManageId =
    isCloudLibrarySource(source) && cloudView === "albums" ? searchParams.get("manage") : null;
  const albumTab: "overview" | "photos" =
    isCloudLibrarySource(source) && cloudView === "albums" && searchParams.get("tab") === "photos"
      ? "photos"
      : "overview";
  const applyNavigation = useCallback(
    (snapshot: LibraryNavigationSnapshot) => {
      applyLibraryNavigation(snapshot);
      switchSource(snapshot.source);
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.set("source", snapshot.source);
          next.delete("action");
          next.delete("create");
          next.delete("manage");
          next.delete("tab");
          if (isCloudLibrarySource(snapshot.source)) {
            if (snapshot.cloud.view === "photos") next.delete("view");
            else next.set("view", snapshot.cloud.view);
            if (snapshot.cloud.view === "albums" && snapshot.cloud.manageId) {
              next.set("manage", snapshot.cloud.manageId);
              if (snapshot.cloud.albumTab === "photos") next.set("tab", "photos");
            }
          } else {
            next.delete("view");
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams, switchSource],
  );
  const navigation = useLibraryNavigationHistory({
    source,
    view: cloudView,
    manageId: albumManageId,
    albumTab,
    apply: applyNavigation,
  });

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
              {uploadVisible ? t("admin.page_upload", language) : t("admin.resource_library", language)}
            </span>
            {/* 上传视图的目标云切换：紧贴「上传」标题右侧。两朵云都在线时是可直接切换的分段：
                切换只改来源（保持 ?action=upload），UploadPage 随之按新的 service 重挂载并切换上传链路；
                只有一朵云可用时退回静态角标，说明本次上传去向。 */}
            {uploadVisible && activeCloudService !== null && (
              siteCloudAvailable && moCloudAvailable ? (
                <SegmentedTabs
                  size="sm"
                  fill={false}
                  className="ml-2 shrink-0"
                  ariaLabel={language === "zh" ? "切换上传目标" : "Switch upload target"}
                  value={activeCloudService}
                  onChange={(next) => switchSource(next === "mo" ? "mo-cloud" : "cloud")}
                  options={[
                    { value: "self" as const, label: language === "zh" ? "站点云" : "Site Cloud", icon: Server },
                    { value: "mo" as const, label: language === "zh" ? "MO云" : "MO Cloud", icon: Cloud },
                  ]}
                  itemAttributes={(value) => ({ "data-upload-target": value })}
                />
              ) : (
                <span
                  data-upload-target={activeCloudService}
                  title={
                    activeCloudService === "mo"
                      ? language === "zh"
                        ? "本次上传到 MO云空间"
                        : "Uploading to MO Cloud"
                      : language === "zh"
                        ? "本次上传到站点云"
                        : "Uploading to Site Cloud"
                  }
                  className="ml-2 inline-flex shrink-0 items-center gap-1 rounded-full border border-border/70 bg-card px-2 py-0.5 text-[11px] font-medium leading-none text-muted-foreground"
                >
                  {activeCloudService === "mo"
                    ? <Cloud className="size-3" aria-hidden="true" />
                    : <Server className="size-3" aria-hidden="true" />}
                  <span>
                    {activeCloudService === "mo"
                      ? "MO云"
                      : (language === "zh" ? "站点云" : "Site Cloud")}
                  </span>
                </span>
              )
            )}
          </div>
          {!uploadVisible && (
            <div className="flex shrink-0 items-center gap-1.5">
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
              {/* 上一步 / 下一步摆在标签组右边：两者一起构成「撤销 / 恢复浏览跳转」，
                  没有云端来源（标签组整个不出现）时也照常可用。 */}
              <div className="flex shrink-0 items-center">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  data-library-nav="undo"
                  onClick={navigation.undo}
                  disabled={!navigation.canUndo}
                  title={copy.sourcePrev}
                  aria-label={copy.sourcePrev}
                  className="h-8 w-7 rounded-md text-muted-foreground"
                >
                  <ChevronLeft size={15} />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  data-library-nav="redo"
                  onClick={navigation.redo}
                  disabled={!navigation.canRedo}
                  title={copy.sourceNext}
                  aria-label={copy.sourceNext}
                  className="h-8 w-7 rounded-md text-muted-foreground"
                >
                  <ChevronRight size={15} />
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* 右侧动作区：本地资源库的动作按钮（导入 / 数据库备份 / 关闭资源库）右对齐。
            MO云 存储配额胶囊已移除 —— 侧栏底部的配额组件显示的是同一份用量。 */}
        <div className="flex shrink-0 items-center gap-2">
          {/* 资源库顶栏的动作槽位：页面级动作都投放进来，与标题、来源切换同处一行 ——
              本地标签页的「导入 / 数据库备份 / 关闭资源库」来自 `LocalLibraryWorkbench`，
              云端胶卷页的「新建胶卷」来自 `CloudFilmRolls`（都用 `usePortalTarget` +
              `createPortal`）。槽位恒定存在，投放什么、是否投放由各页自判。 */}
          <div data-library-toolbar-slot="" className={uploadVisible ? "hidden" : "flex shrink-0 items-center gap-2"} />
          {activeCloudService !== null && (
            <Button ref={uploadButtonRef} type="button" size="sm" variant={uploadOpen ? "outline" : "default"} onClick={toggleUpload}>
              {uploadOpen ? <ArrowLeft /> : <Upload />}
              {uploadOpen ? (language === "zh" ? "返回资源库" : "Back to library") : (language === "zh" ? "上传" : "Upload")}
            </Button>
          )}
        </div>
      </div>

      {/* 来源标签页：云端来源（自部署 / MO云）只在当前选中时挂载，避免隐藏的另一个
          CloudLibrary 实例继续请求；本地与公众号沿用常驻挂载（只切显示）。 */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {activeCloudService !== null && (
          <div
            id={`resource-library-${source}`}
            role="tabpanel"
            aria-label={activeSourceLabel}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <div aria-hidden={uploadOpen || undefined} inert={uploadOpen} className={uploadOpen ? "hidden" : "flex min-h-0 flex-1 flex-col overflow-hidden"}>
              <CloudLibrary key={activeCloudService} service={activeCloudService} />
            </div>
            {uploadVisited && (
              <Activity mode={uploadVisible ? "visible" : "hidden"}>
                <div ref={uploadPanelRef} tabIndex={-1} aria-label={t("admin.page_upload", language)} className="flex min-h-0 flex-1 flex-col outline-none">
                  <UploadPage key={activeCloudService} service={activeCloudService} />
                </div>
              </Activity>
            )}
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
