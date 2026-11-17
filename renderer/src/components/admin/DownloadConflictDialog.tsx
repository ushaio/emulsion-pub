import { AlertTriangle, X } from "lucide-react";
import { t } from "@/lib/i18n";
import { usePreferences } from "@/store/preferences";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export type DownloadConflictPolicy = "rename" | "overwrite" | "skip";

interface DownloadConflictDialogProps {
  fileName: string;
  destination: string;
  busy?: boolean;
  fileNames?: string[];
  onClose: () => void;
  onConfirm: (policy: DownloadConflictPolicy) => void;
}

// 外壳改用 Nova Dialog：遮罩点击、Escape 与焦点陷阱由 Radix 提供，原先的 onMouseDown 遮罩判断已删除。
export function DownloadConflictDialog({
  fileName,
  destination,
  busy = false,
  fileNames,
  onClose,
  onConfirm,
}: DownloadConflictDialogProps) {
  const { language } = usePreferences();

  const batch = Array.isArray(fileNames) && fileNames.length > 0;
  const previewNames = batch ? fileNames!.slice(0, 3) : [];
  const extraCount = batch ? fileNames!.length - previewNames.length : 0;

  const options: {
    policy: DownloadConflictPolicy;
    label: string;
    hint: string;
    primary?: boolean;
    destructive?: boolean;
  }[] = [
    {
      policy: "overwrite",
      label: t("admin.download_conflict_overwrite", language),
      hint: t("admin.download_conflict_overwrite_hint", language),
      destructive: true,
    },
    {
      policy: "skip",
      label: t("admin.download_conflict_skip", language),
      hint: t("admin.download_conflict_skip_hint", language),
    },
    {
      policy: "rename",
      label: t("admin.download_conflict_rename", language),
      hint: t("admin.download_conflict_rename_hint", language),
      primary: true,
    },
  ];

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="z-50 sm:max-w-md gap-0 overflow-hidden p-0"
      >
        <DialogHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <AlertTriangle size={15} className="text-amber-500" />
            {t(
              batch
                ? "admin.download_conflict_batch_title"
                : "admin.download_conflict_title",
              language,
            )}
          </DialogTitle>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            disabled={busy}
            aria-label={t("common.close", language)}
            className="text-muted-foreground disabled:opacity-50"
          >
            <X size={14} />
          </Button>
        </DialogHeader>

        <div className="px-4 py-4">
          <DialogDescription className="text-xs leading-5 text-muted-foreground">
            {batch
              ? t("admin.download_conflict_batch_message", language, {
                  count: fileNames!.length,
                })
              : t("admin.download_conflict_message", language)}
          </DialogDescription>
          <div className="mt-2 rounded-md border border-border bg-muted p-2.5">
            {batch ? (
              <>
                {previewNames.map((name) => (
                  <p key={name} className="truncate font-mono text-xs font-medium">{name}</p>
                ))}
                {extraCount > 0 && (
                  <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                    + {extraCount} {language === "zh" ? "更多" : "more"}
                  </p>
                )}
              </>
            ) : (
              <p className="truncate font-mono text-xs font-medium">{fileName}</p>
            )}
            <p className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
              /{destination}
            </p>
          </div>

          <div className="mt-3 space-y-2">
            {options.map(({ policy, label, hint, primary, destructive }) => (
              <Button
                key={policy}
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => onConfirm(policy)}
                className={cn(
                  "h-auto w-full flex-col items-start gap-0.5 rounded-lg p-3 text-left disabled:opacity-60",
                  // 主/危险选项沿用原边框强调色
                  primary && "border-primary",
                  destructive && "border-destructive",
                )}
              >
                <span
                  className={cn(
                    "text-sm font-medium",
                    destructive ? "text-destructive" : "text-foreground",
                  )}
                >
                  {label}
                </span>
                <span className="text-[11px] font-normal text-muted-foreground">
                  {hint}
                </span>
              </Button>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
