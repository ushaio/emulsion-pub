import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  Check,
  Copy,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Loader2,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { usePreferences } from "@/store/preferences";
import { localLibraryApi, parseLocalLibraryError } from "@/features/library/local/api";
import type {
  LibrarySnapshot,
  LibraryUpgradeInfo,
  RecentLibrary,
} from "@/features/library/local/types";
import type { LocalLibraryCopy } from "@/features/library/local/copy";
import { Events } from "@wailsio/runtime";

interface Props {
  copy: LocalLibraryCopy;
  recent: RecentLibrary[];
  onOpened: (snapshot: LibrarySnapshot) => void;
  onRecentChanged: () => void;
  onUpgradeRequired: (info: LibraryUpgradeInfo) => void;
  onOpening: (path: string, label?: string) => void;
  onOpeningEnd: () => void;
  onRequestInitialize?: (path: string) => void;
}

function libraryName(path: string) {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() || "MO Gallery Library"
  );
}

function formatLastOpened(dateStr: string | undefined, isZh: boolean) {
  if (!dateStr) return null;
  const time = new Date(dateStr).getTime();
  if (!Number.isFinite(time) || time <= 0) return null;
  const diffMs = Date.now() - time;
  if (diffMs < 60 * 1000) {
    return isZh ? "刚刚" : "Just now";
  }
  const diffMinutes = Math.floor(diffMs / (60 * 1000));
  if (diffMinutes < 60) {
    return isZh ? `${diffMinutes} 分钟前` : `${diffMinutes}m ago`;
  }
  const diffHours = Math.floor(diffMs / (60 * 60 * 1000));
  if (diffHours < 24) {
    return isZh ? `${diffHours} 小时前` : `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffMs / (24 * 60 * 60 * 1000));
  if (diffDays <= 7) {
    return isZh ? `${diffDays} 天前` : `${diffDays}d ago`;
  }
  return new Date(time).toLocaleDateString(isZh ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function LocalLibraryWelcome({
  copy,
  recent,
  onOpened,
  onRecentChanged,
  onUpgradeRequired,
  onOpening,
  onOpeningEnd,
  onRequestInitialize,
}: Props) {
  const language = usePreferences((state) => state.language);
  const isZh = language === "zh";
  const [busy, setBusy] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const dragCounterRef = useRef(0);

  const requestInitialize = useCallback(
    (path: string) => {
      if (onRequestInitialize) onRequestInitialize(path);
    },
    [onRequestInitialize],
  );

  const openWith = async (
    path: string,
    fn: () => Promise<LibrarySnapshot>,
    label: string,
  ) => {
    onOpening(path, label);
    try {
      onOpened(await fn());
    } catch (error) {
      onOpeningEnd();
      throw error;
    }
  };

  const runFolderAction = async (kind: "create" | "initialize" | "open") => {
    setBusy(kind);
    let selectedPath = "";
    try {
      const path = await localLibraryApi.selectFolder(
        kind === "create"
          ? copy.create
          : kind === "initialize"
            ? copy.initialize
            : copy.open,
      );
      if (!path) return;
      selectedPath = path;
      if (kind === "create") {
        await openWith(
          path,
          () => localLibraryApi.create(path, libraryName(path)),
          copy.create,
        );
      } else if (kind === "initialize") {
        await openWith(
          path,
          () => localLibraryApi.initialize(path, libraryName(path)),
          copy.initialize,
        );
      } else {
        const snapshot = await localLibraryApi.open(path);
        onOpened(snapshot);
      }
    } catch (error) {
      const parsed = parseLocalLibraryError(error);
      const invalidPath =
        parsed.details && typeof parsed.details.path === "string"
          ? parsed.details.path
          : selectedPath;
      if (
        parsed.code === "INVALID_LIBRARY" &&
        kind !== "initialize" &&
        invalidPath
      ) {
        requestInitialize(invalidPath);
      } else if (parsed.code === "LIBRARY_UPGRADE_REQUIRED" && parsed.details) {
        onUpgradeRequired({
          rootPath: String(
            parsed.details.path ?? parsed.details.rootPath ?? "",
          ),
          currentVersion: Number(parsed.details.currentVersion ?? 0),
          targetVersion: Number(parsed.details.targetVersion ?? 0),
          required: true,
        });
      } else {
        toast.error(parsed.message);
      }
    } finally {
      setBusy(null);
    }
  };

  const openRecent = async (item: RecentLibrary) => {
    setBusy(item.path);
    try {
      const snapshot = await localLibraryApi.open(item.path);
      onOpened(snapshot);
    } catch (error) {
      const parsed = parseLocalLibraryError(error);
      const invalidPath =
        parsed.details && typeof parsed.details.path === "string"
          ? parsed.details.path
          : item.path;
      if (parsed.code === "INVALID_LIBRARY" && invalidPath) {
        requestInitialize(invalidPath);
      } else if (parsed.code === "LIBRARY_UPGRADE_REQUIRED" && parsed.details) {
        onUpgradeRequired({
          rootPath: String(
            parsed.details.path ?? parsed.details.rootPath ?? item.path,
          ),
          currentVersion: Number(parsed.details.currentVersion ?? 0),
          targetVersion: Number(parsed.details.targetVersion ?? 0),
          required: true,
        });
      } else {
        toast.error(parsed.message);
      }
      onRecentChanged();
    } finally {
      setBusy(null);
    }
  };

  const removeRecent = async (e: React.MouseEvent, item: RecentLibrary) => {
    e.stopPropagation();
    try {
      await localLibraryApi.removeRecent(item.path);
      onRecentChanged();
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message);
    }
  };

  const handleCopyPath = async (e: React.MouseEvent, path: string) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(path);
      setCopiedPath(path);
      toast.success(copy.copied);
      setTimeout(() => {
        setCopiedPath((curr) => (curr === path ? null : curr));
      }, 1500);
    } catch {
      toast.error(isZh ? "复制失败" : "Failed to copy");
    }
  };

  const openDroppedFolder = useCallback(
    async (folderPath: string) => {
      if (!folderPath) return;
      setBusy(folderPath);
      try {
        const snapshot = await localLibraryApi.open(folderPath);
        onOpened(snapshot);
      } catch (error) {
        const parsed = parseLocalLibraryError(error);
        const invalidPath =
          parsed.details && typeof parsed.details.path === "string"
            ? parsed.details.path
            : folderPath;
        if (parsed.code === "INVALID_LIBRARY" && invalidPath) {
          requestInitialize(invalidPath);
        } else if (
          parsed.code === "LIBRARY_UPGRADE_REQUIRED" &&
          parsed.details
        ) {
          onUpgradeRequired({
            rootPath: String(
              parsed.details.path ?? parsed.details.rootPath ?? folderPath,
            ),
            currentVersion: Number(parsed.details.currentVersion ?? 0),
            targetVersion: Number(parsed.details.targetVersion ?? 0),
            required: true,
          });
        } else {
          toast.error(parsed.message);
        }
      } finally {
        setBusy(null);
      }
    },
    [onOpened, onUpgradeRequired, requestInitialize],
  );

  useEffect(() => {
    const unsubscribeFileDrop = Events.On("common:WindowFilesDropped", (event) => {
      setIsDragOver(false);
      dragCounterRef.current = 0;
      const payload = event.data as { droppedFiles?: unknown } | undefined;
      const paths = Array.isArray(payload?.droppedFiles)
        ? payload.droppedFiles.filter((path): path is string => typeof path === "string")
        : [];
      if (paths.length > 0) {
        void openDroppedFolder(paths[0]);
      }
    });

    const hasFiles = (e: globalThis.DragEvent) =>
      Array.from(e.dataTransfer?.types || []).includes("Files");

    const onDragEnter = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragCounterRef.current += 1;
      setIsDragOver(true);
    };

    const onDragOver = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = "copy";
      setIsDragOver(true);
    };

    const onDragLeave = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragCounterRef.current -= 1;
      if (dragCounterRef.current <= 0) {
        dragCounterRef.current = 0;
        setIsDragOver(false);
      }
    };

    const onDrop = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragCounterRef.current = 0;
      setIsDragOver(false);
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);

    return () => {
      unsubscribeFileDrop();
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [openDroppedFolder]);

  const filteredRecent = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return recent;
    return recent.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.path.toLowerCase().includes(q),
    );
  }, [recent, searchQuery]);

  const actions = [
    {
      kind: "open" as const,
      icon: FolderOpen,
      label: copy.open,
      hint: copy.openHint,
    },
    {
      kind: "create" as const,
      icon: FolderPlus,
      label: copy.create,
      hint: copy.createHint,
    },
    {
      kind: "initialize" as const,
      icon: FolderInput,
      label: copy.initialize,
      hint: copy.initializeHint,
    },
  ];

  return (
    <ScrollArea
      className="relative h-full bg-[color-mix(in_srgb,var(--background)_96%,var(--secondary))]"
      data-file-drop-target="drop"
    >
      {/* Subtle Drag & Drop Visual Target */}
      {isDragOver && (
        <div className="pointer-events-none absolute inset-4 z-50 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/60 bg-background/85 p-6 backdrop-blur-xs">
          <div className="flex items-center gap-2 text-sm font-medium text-foreground">
            <ArrowDownToLine size={16} className="text-primary" />
            <span>{isZh ? "松开以载入资源库" : "Drop folder to load library"}</span>
          </div>
        </div>
      )}

      <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center px-6 py-12 sm:py-16">
        {/* Minimal, direct header */}
        <div className="mb-8 flex items-start gap-4 sm:gap-5">
          <span
            className="flex size-11 shrink-0 items-center justify-center rounded-xl border bg-card text-foreground shadow-2xs"
            style={{
              borderColor: "color-mix(in srgb, var(--border) 78%, transparent)",
            }}
          >
            <FolderOpen size={20} className="text-foreground/80" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
              {copy.welcomeTitle}
            </h1>
            <p className="mt-1.5 max-w-xl text-xs leading-relaxed text-muted-foreground sm:text-sm">
              {copy.welcomeBody}
            </p>
          </div>
        </div>

        {/* 3 Clean, balanced action cards */}
        <div className="grid gap-3 sm:grid-cols-3">
          {actions.map(({ kind, icon: Icon, label, hint }) => (
            <Button
              key={kind}
              variant="outline"
              onClick={() => runFolderAction(kind)}
              disabled={busy !== null}
              className="group h-auto flex-col items-start justify-between gap-0 rounded-xl bg-card/75 p-4 text-left font-normal whitespace-normal hover:bg-card"
              style={{
                borderColor:
                  "color-mix(in srgb, var(--border) 78%, transparent)",
              }}
            >
              <span className="block">
                <span className="mb-3 flex size-8 items-center justify-center rounded-lg bg-secondary text-foreground">
                  {busy === kind ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <Icon size={15} />
                  )}
                </span>
                <span className="block text-xs font-semibold text-foreground">
                  {label}
                </span>
                <span className="mt-1 block text-[11px] leading-relaxed text-muted-foreground">
                  {hint}
                </span>
              </span>
            </Button>
          ))}
        </div>

        {/* Recent libraries section */}
        <section
          className="mt-8 overflow-hidden rounded-xl border bg-card/75 backdrop-blur-xs"
          style={{
            borderColor: "color-mix(in srgb, var(--border) 78%, transparent)",
          }}
        >
          <div
            className="flex items-center justify-between border-b px-4 py-2.5"
            style={{ borderColor: "var(--border)" }}
          >
            <div className="flex items-center gap-2">
              <h2 className="text-xs font-medium text-foreground">
                {copy.recent}
              </h2>
              <span className="text-[11px] tabular-nums text-muted-foreground">
                {recent.length}
              </span>
            </div>

            {recent.length > 4 && (
              <div className="relative flex items-center">
                <Search
                  size={12}
                  className="pointer-events-none absolute left-2 text-muted-foreground"
                />
                <Input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={isZh ? "搜索资源库…" : "Search libraries…"}
                  className="h-6 w-36 rounded-md border bg-background/60 pl-6 pr-5 text-[11px] text-foreground placeholder:text-muted-foreground/60 transition-all focus-visible:w-48"
                  style={{
                    borderColor:
                      "color-mix(in srgb, var(--border) 70%, transparent)",
                  }}
                />
                {searchQuery && (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-1 text-muted-foreground"
                  >
                    <X size={10} />
                  </Button>
                )}
              </div>
            )}
          </div>

          {recent.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              {copy.noRecent}
            </div>
          ) : filteredRecent.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              {isZh ? "没有匹配的资源库" : "No matching libraries"}
            </div>
          ) : (
            <div className="divide-y" style={{ borderColor: "var(--border)" }}>
              {filteredRecent.map((item) => {
                const isItemBusy = busy === item.path;
                const isUnavailable = item.available === false;
                const lastOpened = formatLastOpened(item.lastOpenedAt, isZh);
                const isCopied = copiedPath === item.path;

                return (
                  <div
                    key={item.path}
                    onClick={() => void openRecent(item)}
                    className="group flex cursor-pointer items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-secondary/40"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-secondary text-muted-foreground transition-colors group-hover:text-foreground">
                        {isItemBusy ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <FolderOpen size={13} />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-xs font-medium text-foreground">
                            {item.name}
                          </span>
                          {isUnavailable && (
                            // 状态标签交给 Nova Badge：尺寸在覆盖里压回原来的 10px 紧凑版，
                            // 只借用它的内联对齐 / nowrap / 圆角与 focus 环。
                            <Badge
                              variant="outline"
                              className="h-auto rounded border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-normal text-amber-600 dark:text-amber-400"
                            >
                              {copy.unavailable}
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                          <span className="truncate" title={item.path}>
                            {item.path}
                          </span>
                          {lastOpened && (
                            <span className="shrink-0 text-muted-foreground/60">
                              · {lastOpened}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={(e) => void handleCopyPath(e, item.path)}
                        title={copy.copyPath}
                        className="text-muted-foreground"
                      >
                        {isCopied ? (
                          <Check size={13} className="text-emerald-500" />
                        ) : (
                          <Copy size={13} />
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={(e) => void removeRecent(e, item)}
                        title={copy.removeRecent}
                        className="text-muted-foreground hover:bg-secondary hover:text-destructive"
                      >
                        <Trash2 size={13} />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </ScrollArea>
  );
}
