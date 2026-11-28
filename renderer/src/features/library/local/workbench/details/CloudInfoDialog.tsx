import { ScrollArea } from '@/components/ui/scroll-area'
import { X } from "lucide-react";
import { CloudIcon } from "@/components/icons/CloudIcons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import type { LocalAsset } from "@/features/library/local/types";
import type { LocalLibraryCopy } from "@/features/library/local/copy";
import { formatBytes } from "./format";

export function CloudInfoDialog({
  copy,
  asset,
  onClose,
}: {
  copy: LocalLibraryCopy;
  asset: LocalAsset;
  onClose: () => void;
}) {
  const rows = [
    { label: "云端照片 ID", value: asset.cloudPhotoId || "—" },
    { label: "存储源", value: [asset.cloudStoragePluginId, asset.cloudStorageSourceId].filter(Boolean).join(" / ") || "—" },
    { label: "存储路径", value: asset.cloudPath || "—" },
    { label: copy.format, value: asset.format.toUpperCase() },
    { label: copy.fileSize, value: asset.byteSize > 0 ? formatBytes(asset.byteSize) : "—" },
    { label: "URL 类型", value: asset.cloudUrlType || "—" },
    { label: "同步状态", value: asset.cloudSyncState || "—" },
  ];

  /* 遮罩点击、Esc 关闭与焦点约束都由 Dialog 承担，不再自己挂 window 监听。 */
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="z-[9999] w-[min(92vw,24rem)] sm:max-w-[min(92vw,24rem)] gap-0 overflow-hidden p-0"
      >
        <div
          className="flex items-center justify-between px-4 py-3"
          style={{ borderBottom: "1px solid var(--border)" }}
        >
          <div className="flex items-center gap-2">
            <span
              className="flex size-7 items-center justify-center rounded-lg"
              style={{
                backgroundColor: "color-mix(in srgb, #22C55E 12%, transparent)",
                color: "#16A34A",
              }}
            >
              <CloudIcon size={14} />
            </span>
            <DialogTitle className="leading-snug">
              {copy.filterUploaded}
            </DialogTitle>
          </div>
          <DialogClose asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label="关闭"
            >
              <X />
            </Button>
          </DialogClose>
        </div>
        <ScrollArea className="max-h-[60vh]" contentClassName="px-4 py-3">
          <div className="space-y-1">
            {rows.map((row) => (
              <div
                key={row.label}
                className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-baseline gap-3 py-1.5"
              >
                <span
                  className="text-[10px] uppercase tracking-wide"
                  style={{ color: "var(--muted-foreground)" }}
                >
                  {row.label}
                </span>
                <span
                  className="min-w-0 break-words text-left text-[11px] font-medium"
                  title={row.value}
                  style={{ color: "var(--foreground)" }}
                >
                  {row.value}
                </span>
              </div>
            ))}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
