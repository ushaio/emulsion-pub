import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useMemo, useState } from "react";
import {
  ChevronRight,
  Folder,
  FolderOpen,
  Loader2,
  MoveRight,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useCachedPageEffect } from "@/hooks/useCachedPageEffect";
import { resolveAssetUrl } from "@/lib/api";
import { getErrorMessage } from "@/lib/session/auth-errors";
import { t } from "@/lib/i18n";
import { usePreferences } from "@/store/preferences";
import type { Photo } from "@/types/index";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {ListDesktopStorageObjects, MoveDesktopPluginPhotos} from '@/../bindings/mo-gallery-desktop/app';
import * as main from '@/../bindings/mo-gallery-desktop/models';
import type * as storage_plugins from '@/../bindings/mo-gallery-desktop/storage_plugins/models';

interface StorageMoveDialogProps {
  photos: Photo[];
  sources: storage_plugins.SourceDTO[];
  onClose: () => void;
  onMoved: () => void;
}

function basename(key: string): string {
  return key.replace(/\/+$/, "").split("/").pop() || key;
}

function folderOf(key: string): string {
  const index = key.lastIndexOf("/");
  return index >= 0 ? key.slice(0, index) : "";
}

/** 由对象列表推导指定前缀下的直接子目录（无 delimiter 的近似） */
function deriveSubfolders(keys: string[], prefix: string): string[] {
  const result = new Set<string>();
  const base = prefix ? `${prefix}/` : "";
  for (const key of keys) {
    if (!key.startsWith(base)) continue;
    const rest = key.slice(base.length);
    if (!rest) continue;
    const first = rest.split("/")[0];
    const isFolder = rest.includes("/") || rest.endsWith("/");
    if (first && isFolder) result.add(first);
  }
  return [...result].sort((a, b) => a.localeCompare(b));
}

function normalizeFolder(value: string): string {
  return value
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\/+|\/+$/g, "");
}

export function StorageMoveDialog({ photos, sources, onClose, onMoved }: StorageMoveDialogProps) {
  const { language } = usePreferences();
  const sourceIds = useMemo(
    () => [...new Set(photos.map((p) => p.storageSourceId).filter((id): id is string => Boolean(id)))],
    [photos],
  );
  const [browseSourceId, setBrowseSourceId] = useState(sourceIds[0] ?? "");
  const [target, setTarget] = useState("");
  const [stack, setStack] = useState<string[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [loadingFolders, setLoadingFolders] = useState(true);
  const [folderCursor, setFolderCursor] = useState("");
  const [folderHasMore, setFolderHasMore] = useState(false);
  const [moving, setMoving] = useState(false);

  const browsePrefix = stack.join("/");

  const loadFolders = useCallback(
    async (sid: string, prefix: string, append: boolean, cursor: string) => {
      if (!sid) return;
      try {
        const result = await ListDesktopStorageObjects(sid, prefix, append ? cursor : "", append ? 500 : 300);
        const keys = (result?.objects || []).map((item: { key?: string }) => item.key || "");
        const dirs = deriveSubfolders(keys, prefix);
        setFolders((prev) => (append ? [...prev, ...dirs] : dirs));
        setFolderCursor(result?.nextCursor || "");
        setFolderHasMore(Boolean(result?.hasMore));
      } catch (err: unknown) {
        toast.error(getErrorMessage(err) || "无法读取文件夹");
      } finally {
        setLoadingFolders(false);
      }
    },
    [],
  );

  // 首次打开时加载根目录（setState 均在异步 await 之后）。用 useCachedPageEffect
  // 跳过开发环境 StrictMode 的重复挂载，避免 object.list 失败时弹出两条相同报错。
  useCachedPageEffect(() => {
    if (!browseSourceId) return;
    void loadFolders(browseSourceId, "", false, "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 目录导航（在事件处理器内同步重置状态并加载，避免在 effect 内 setState）
  const navigateFolder = (targetStack: string[]) => {
    setStack(targetStack);
    setFolders([]);
    setFolderCursor("");
    setFolderHasMore(false);
    setLoadingFolders(true);
    void loadFolders(browseSourceId, targetStack.join("/"), false, "");
  };
  const switchSource = (sid: string) => {
    setBrowseSourceId(sid);
    setStack([]);
    setFolders([]);
    setFolderCursor("");
    setFolderHasMore(false);
    setLoadingFolders(true);
    void loadFolders(sid, "", false, "");
  };
  const enterFolder = (name: string) => navigateFolder([...stack, name]);
  const goToBreadcrumb = (index: number) => navigateFolder(stack.slice(0, index + 1));
  const goToRoot = () => navigateFolder([]);
  const loadMoreFolders = () => {
    setLoadingFolders(true);
    void loadFolders(browseSourceId, browsePrefix, true, folderCursor);
  };
  const applyFolder = (name: string) => {
    const full = browsePrefix ? `${browsePrefix}/${name}` : name;
    setTarget(full);
  };

  const normalTarget = normalizeFolder(target);

  const invalidTarget = useMemo(() => {
    if (!normalTarget) return t("admin.storage_move_folder_required", language);
    if (normalTarget.split("/").some((part) => part === ".." || part === ".")) {
      return t("admin.storage_move_folder_invalid", language);
    }
    const sameForAll = photos.every((p) => p.path && folderOf(p.path) === normalTarget);
    return sameForAll ? t("admin.storage_move_same_folder", language) : null;
  }, [normalTarget, photos, language]);

  const handleConfirm = async () => {
    if (invalidTarget || moving || !normalTarget) return;
    setMoving(true);
    const moves = photos
      .filter((p) => Boolean(p.path) && Boolean(p.storageSourceId))
      .map((p) => ({
        id: p.id,
        sourceId: p.storageSourceId as string,
        fromPath: p.path as string,
        fromThumbPath: p.thumbPath || "",
        toFolder: normalTarget,
      }));
    if (moves.length === 0) {
      toast.error(t("admin.storage_move_no_eligible", language));
      setMoving(false);
      return;
    }
    try {
      const result = await MoveDesktopPluginPhotos(new main.MoveDesktopPhotosInput({ moves }));
      const failed = result?.failed || 0;
      const success = result?.success || 0;
      if (failed === 0) {
        toast.success(t("admin.storage_move_success", language) + ` (${success})`);
      } else if (success > 0) {
        toast.warning(t("admin.storage_move_partial", language) + ` (${success}/${success + failed})`);
        result?.errors?.forEach((message) => toast.error(message));
      } else {
        toast.error(t("admin.storage_move_failed", language));
        result?.errors?.forEach((message) => toast.error(message));
      }
      onMoved();
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || t("admin.storage_move_failed", language));
    } finally {
      setMoving(false);
    }
  };

  const sourceOptions = sources.filter((s) => sourceIds.includes(s.id));

  return (
    // 外壳改用 Nova Dialog：遮罩点击、Escape 与焦点陷阱由 Radix 提供（原手写 onMouseDown 判断已删除）
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        showCloseButton={false}
        className="z-50 flex max-h-[86vh] sm:max-w-2xl flex-col gap-0 overflow-hidden p-0"
      >
        <DialogHeader className="flex shrink-0 flex-row items-center justify-between space-y-0 px-5 py-3">
          <DialogTitle>{t("admin.storage_move_title", language)}</DialogTitle>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label={t("common.close", language)}
            className="text-muted-foreground"
          >
            <X size={14} />
          </Button>
        </DialogHeader>

        <ScrollArea className="min-h-0 flex-1" contentClassName="p-4">
          {/* 待移动照片 */}
          <div className="mb-4">
            <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
              {t("admin.storage_move_photos", language)} ({photos.length})
            </p>
            <ScrollArea className="max-h-40 rounded-md border border-border" contentClassName="p-2">
              {/* 待移动照片以缩略图宫格呈现：多选移动时行列表占高且读不出画面，
                  宫格一眼可辨；文件名与原路径收进 title 悬停提示。 */}
              <div className="grid grid-cols-6 gap-1.5">
                {photos.map((photo) => (
                  <div
                    key={photo.id}
                    title={`${photo.title}\n${photo.path ? folderOf(photo.path) || "/" : "-"}`}
                    className="aspect-square overflow-hidden rounded border border-border bg-muted"
                  >
                    {photo.thumbnailUrl || photo.url ? (
                      <img
                        src={resolveAssetUrl(photo.thumbnailUrl || photo.url)}
                        alt={photo.title}
                        loading="lazy"
                        className="size-full object-cover"
                      />
                    ) : (
                      <span className="flex size-full items-center justify-center">
                        <Folder size={16} className="text-muted-foreground" />
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </ScrollArea>
          </div>

          {/* 目标目录 */}
          <div className="mb-3">
            <Label className="mb-1 block text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
              {t("admin.storage_move_target", language)}
            </Label>
            <Input
              type="text"
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !invalidTarget) void handleConfirm();
              }}
              placeholder={t("admin.storage_move_target_placeholder", language)}
              className={cn(
                "h-9 w-full rounded-md bg-input px-3 font-mono text-xs md:text-xs",
                invalidTarget && "border-destructive",
              )}
            />
            {invalidTarget && (
              <p className="mt-1 text-[11px] text-destructive">{invalidTarget}</p>
            )}
            {normalTarget && !invalidTarget && (
              <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                {photos.slice(0, 3).map((p) => `${normalTarget}/${basename(p.path || p.id)}`).join(" · ")}
                {photos.length > 3 ? ` · ${t("admin.storage_move_more", language, { count: photos.length - 3 })}` : ""}
              </p>
            )}
          </div>

          {/* 文件夹选择器 */}
          {sourceOptions.length > 0 && (
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
                  {t("admin.storage_move_pick_folder", language)}
                </p>
                {sourceOptions.length > 1 && (
                  <div className="flex items-center gap-1">
                    {sourceOptions.map((source) => (
                      <Button
                        key={source.id}
                        type="button"
                        variant="outline"
                        onClick={() => switchSource(source.id)}
                        className={cn(
                          "h-6 rounded px-1.5 text-[10px]",
                          browseSourceId === source.id
                            ? "border-primary text-primary"
                            : "text-muted-foreground",
                        )}
                      >
                        {source.name || source.id}
                      </Button>
                    ))}
                  </div>
                )}
              </div>

              {/* 面包屑 */}
              <div className="mb-1.5 flex flex-wrap items-center gap-0.5 text-[11px]">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={goToRoot}
                  className={cn(
                    "h-5 rounded px-1 text-[11px]",
                    stack.length === 0 ? "text-primary" : "text-muted-foreground",
                  )}
                >
                  /
                </Button>
                {stack.map((part, index) => (
                  <span key={`${part}-${index}`} className="flex items-center gap-0.5">
                    <ChevronRight size={11} className="text-muted-foreground" />
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => goToBreadcrumb(index)}
                      className={cn(
                        "h-5 rounded px-1 text-[11px]",
                        index === stack.length - 1 ? "text-primary" : "text-muted-foreground",
                      )}
                    >
                      {part}
                    </Button>
                  </span>
                ))}
              </div>

              <ScrollArea className="max-h-44 rounded-md border border-border" contentClassName="space-y-0.5 p-1.5">
                {loadingFolders && folders.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-6 text-[11px] text-muted-foreground">
                    <Loader2 size={13} className="animate-spin" />
                    {t("admin.storage_move_loading", language)}
                  </div>
                ) : folders.length === 0 ? (
                  <div className="py-6 text-center text-[11px] text-muted-foreground">
                    {t("admin.storage_move_no_folders", language)}
                  </div>
                ) : (
                  folders.map((name) => {
                    const full = browsePrefix ? `${browsePrefix}/${name}` : name;
                    const active = normalTarget === full;
                    return (
                      <div
                        key={name}
                        className="flex items-center gap-1.5 rounded px-1.5 py-1 text-xs transition-colors hover:bg-secondary"
                      >
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => enterFolder(name)}
                          className="h-auto min-w-0 flex-1 justify-start gap-1.5 px-0 py-0 text-xs font-normal hover:bg-transparent"
                          title={t("admin.storage_move_enter_folder", language)}
                        >
                          {active ? (
                            <FolderOpen size={13} className="text-primary" />
                          ) : (
                            <Folder size={13} className="text-muted-foreground" />
                          )}
                          <span className={cn("min-w-0 truncate", active ? "text-primary" : "text-foreground")}>{name}</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => applyFolder(name)}
                          className={cn(
                            "h-6 shrink-0 gap-1 rounded px-1.5 text-[10px]",
                            active ? "border-primary text-primary" : "text-muted-foreground",
                          )}
                        >
                          <MoveRight size={10} />
                          {t("admin.storage_move_use_folder", language)}
                        </Button>
                      </div>
                    );
                  })
                )}
                {folderHasMore && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={loadMoreFolders}
                    disabled={loadingFolders}
                    className="h-auto w-full justify-start gap-1.5 px-2 py-1.5 text-[11px] text-muted-foreground"
                  >
                    {loadingFolders ? <Loader2 size={12} className="animate-spin" /> : <ChevronRight size={12} />}
                    {t("admin.storage_move_load_more", language)}
                  </Button>
                )}
              </ScrollArea>
            </div>
          )}
        </ScrollArea>

        {/* 外壳是 p-0 的 DialogContent：抵消 DialogFooter 基础类里的 -mx-4 -mb-4，
            否则页脚被负外边距推出弹窗、被 overflow-hidden 裁掉一圈。 */}
        <DialogFooter showCloseButton={false} className="mx-0 mb-0 flex shrink-0 flex-row items-center justify-end gap-2 px-5 py-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onClose}
            className="h-8 px-3 text-xs font-normal text-muted-foreground"
          >
            {t("common.cancel", language)}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => void handleConfirm()}
            disabled={Boolean(invalidTarget) || moving}
            className="h-8 gap-1.5 px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
          >
            {moving ? <Loader2 size={13} className="animate-spin" /> : <MoveRight size={13} />}
            {moving ? t("admin.storage_move_moving", language) : t("admin.storage_move_confirm", language)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}