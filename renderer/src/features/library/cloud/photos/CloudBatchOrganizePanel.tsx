import { ScrollArea } from '@/components/ui/scroll-area'
import { useState } from "react";
import {
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  Loader2,
  Star,
  Tag as TagIcon,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface Props {
  selectedCount: number;
  tags: string[];
  language: string;
  busy: boolean;
  onClose: () => void;
  onSetTag: (tag: string) => void;
  onSetShowFlag: (show: boolean) => void;
  onSetFeatured: (featured: boolean) => void;
}

/* ─── 折叠区块（与本地资源库批量整理面板保持一致） ─── */

function Section({
  label,
  icon: Icon,
  open,
  onToggle,
  children,
}: {
  label: string;
  icon: typeof TagIcon;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className="border-b border-border px-5 py-1">
      <Button
        variant="ghost"
        onClick={onToggle}
        aria-expanded={open}
        className="h-auto w-full justify-start gap-2.5 rounded-md py-2.5 text-left hover:bg-transparent"
      >
        <Icon className="size-3.5 text-muted-foreground" strokeWidth={1.8} />
        <span className="flex-1 text-[12.5px] font-semibold text-foreground">
          {label}
        </span>
        <ChevronDown
          className={cn(
            "size-3.5 text-muted-foreground transition-transform duration-200",
            open ? "rotate-0" : "-rotate-90",
          )}
        />
      </Button>
      {open && <div className="pb-4">{children}</div>}
    </section>
  );
}

/**
 * 云端资源库多选照片的「批量整理」浮动面板。
 * 交互与本地资源库的 LocalAssetBatchDetails 一致：
 * 悬浮在内容区右下角，支持批量设置标签、画廊显示/隐藏与精选。
 *
 * 标签交互：点击标签列表加入输入框（chip），chip 上的 x 移除；
 * 也可直接输入新标签回车加入；点「应用」后把输入框内的标签
 * （逗号拼接，服务端整体替换）批量应用到全部选中照片。
 */
export function CloudBatchOrganizePanel({
  selectedCount,
  tags,
  language,
  busy,
  onClose,
  onSetTag,
  onSetShowFlag,
  onSetFeatured,
}: Props) {
  const zh = language === "zh";
  const [tagOpen, setTagOpen] = useState(true);
  const [galleryOpen, setGalleryOpen] = useState(true);
  const [featuredOpen, setFeaturedOpen] = useState(true);
  // 输入框内的标签 chips（尚未应用到照片）
  const [pendingTags, setPendingTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");

  const addPendingTag = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setPendingTags((prev) =>
      prev.includes(trimmed) ? prev : [...prev, trimmed],
    );
  };

  const removePendingTag = (name: string) => {
    if (busy) return;
    setPendingTags((prev) => prev.filter((item) => item !== name));
  };

  return (
    <ScrollArea className="absolute bottom-14 right-3 z-40 max-h-[min(680px,calc(100%-7rem))] w-[320px] rounded-xl border border-border bg-background shadow-2xl" contentClassName="flex flex-col" as="aside">
      {/* ── 头部：批量整理 + 已选数量 + 关闭 ── */}
      <div className="flex items-center gap-2.5 border-b border-border px-5 py-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-foreground">
            {zh ? "批量整理" : "Batch organize"}
          </h2>
          <p className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">
            {zh ? `已选 ${selectedCount} 项` : `${selectedCount} selected`}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          title={zh ? "关闭" : "Close"}
          aria-label={zh ? "关闭" : "Close"}
          className="text-muted-foreground"
        >
          <X />
        </Button>
      </div>

      {/* ── 标签：点击/输入加入输入框，点「应用」批量生效 ── */}
      <Section
        label={zh ? "标签" : "Tags"}
        icon={TagIcon}
        open={tagOpen}
        onToggle={() => setTagOpen((v) => !v)}
      >
        <div className="space-y-3">
          {/* 标签输入框：chips + 文本输入 */}
          <div className="flex min-h-9 flex-wrap items-center gap-1 rounded-md border border-border px-1.5 py-1">
            {pendingTags.map((name) => (
              <Badge
                key={name}
                variant="secondary"
                className="max-w-full gap-1 py-0.5 pr-0.5 pl-1.5 text-[10px] text-foreground"
              >
                <span className="min-w-0 truncate">{name}</span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  disabled={busy}
                  onClick={() => removePendingTag(name)}
                  title={zh ? `移除 ${name}` : `Remove ${name}`}
                  aria-label={zh ? `移除 ${name}` : `Remove ${name}`}
                  className="size-3.5 shrink-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
                >
                  <X className="size-2.5" />
                </Button>
              </Badge>
            ))}
            <Input
              value={tagInput}
              disabled={busy}
              onChange={(event) => setTagInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === "," || event.key === "，") {
                  // 回车/逗号：把输入内容作为新标签加入输入框
                  event.preventDefault();
                  if (!busy && tagInput.trim()) {
                    addPendingTag(tagInput);
                    setTagInput("");
                  }
                } else if (
                  event.key === "Backspace" &&
                  !tagInput &&
                  pendingTags.length > 0 &&
                  !busy
                ) {
                  // 退格删除最后一个 chip
                  event.preventDefault();
                  setPendingTags((prev) => prev.slice(0, -1));
                }
              }}
              placeholder={
                pendingTags.length === 0
                  ? zh
                    ? "输入新标签，回车加入"
                    : "Type a tag, Enter to add"
                  : ""
              }
              className="h-6 min-w-20 flex-1 rounded-none border-0 bg-transparent px-0 text-[11px] text-foreground shadow-none focus-visible:border-0 focus-visible:ring-0 md:text-[11px] dark:bg-transparent"
            />
          </div>

          {/* 已有标签列表：点击加入/移出输入框 */}
          {tags.length > 0 ? (
            <ScrollArea className="max-h-36" contentClassName="space-y-0.5">
              {tags.map((tag) => {
                const active = pendingTags.includes(tag);
                return (
                  <Button
                    key={tag}
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => (active ? removePendingTag(tag) : addPendingTag(tag))}
                    aria-pressed={active}
                    title={
                      active
                        ? zh
                          ? `从输入框移除：${tag}`
                          : `Remove from input: ${tag}`
                        : zh
                          ? `加入输入框：${tag}`
                          : `Add to input: ${tag}`
                    }
                    className="group w-full justify-start gap-2 px-2 py-1.5 text-[11px] font-normal"
                  >
                    <TagIcon className="size-3 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate text-left text-foreground">
                      {tag}
                    </span>
                    <Check
                      className={cn(
                        "size-3 shrink-0 text-primary transition-opacity",
                        active ? "opacity-100" : "opacity-0 group-hover:opacity-50",
                      )}
                    />
                  </Button>
                );
              })}
            </ScrollArea>
          ) : (
            <p className="text-[10px] text-muted-foreground italic">
              {zh ? "暂无已有标签，可直接输入新标签" : "No tags yet, type new ones"}
            </p>
          )}

          {/* 应用：把输入框内的标签整体替换到全部选中照片 */}
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              disabled={busy || pendingTags.length === 0}
              onClick={() => onSetTag(pendingTags.join(","))}
              className="h-7 flex-1 text-[11px] font-semibold"
            >
              <Check className="size-3" />
              {zh
                ? `应用${pendingTags.length > 0 ? `（${pendingTags.length}）` : ""}`
                : `Apply${pendingTags.length > 0 ? ` (${pendingTags.length})` : ""}`}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                setPendingTags([]);
                onSetTag("");
              }}
              title={zh ? "清除所选照片的全部标签" : "Clear all tags"}
              className="h-7 shrink-0 text-[11px] font-medium text-muted-foreground"
            >
              <X className="size-3" />
              {zh ? "清除" : "Clear"}
            </Button>
          </div>
          <p className="text-[10px] leading-relaxed text-muted-foreground">
            {zh
              ? pendingTags.length > 0
                ? `应用后将所选照片的标签替换为以上 ${pendingTags.length} 项`
                : "点击或输入标签加入输入框，再点「应用」生效"
              : pendingTags.length > 0
                ? `Applying replaces the tags of selected photos with the ${pendingTags.length} above`
                : "Pick or type tags, then press Apply"}
          </p>
        </div>
      </Section>

      {/* ── 画廊可见性 ── */}
      <Section
        label={zh ? "画廊可见性" : "Gallery visibility"}
        icon={Eye}
        open={galleryOpen}
        onToggle={() => setGalleryOpen((v) => !v)}
      >
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => onSetShowFlag(true)}
            className="h-auto py-2 text-[11px] font-medium"
          >
            <Eye className="size-3" />
            {zh ? "设为展示" : "Show"}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => onSetShowFlag(false)}
            className="h-auto py-2 text-[11px] font-medium text-muted-foreground"
          >
            <EyeOff className="size-3" />
            {zh ? "设为隐藏" : "Hide"}
          </Button>
        </div>
      </Section>

      {/* ── 精选 ── */}
      <Section
        label={zh ? "精选" : "Featured"}
        icon={Star}
        open={featuredOpen}
        onToggle={() => setFeaturedOpen((v) => !v)}
      >
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => onSetFeatured(true)}
            className="h-auto py-2 text-[11px] font-medium"
          >
            <Star className="size-3 fill-current text-amber-500" />
            {zh ? "添加到精选" : "Feature"}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => onSetFeatured(false)}
            className="h-auto py-2 text-[11px] font-medium text-muted-foreground"
          >
            <Star className="size-3" />
            {zh ? "取消精选" : "Unfeature"}
          </Button>
        </div>
      </Section>

      {/* ── 保存中提示 ── */}
      {busy && (
        <div className="flex items-center justify-center gap-1.5 px-5 pt-4 pb-5 text-[10px] text-muted-foreground">
          <Loader2 className="size-2.5 animate-spin" />
          {zh ? "正在保存..." : "Saving..."}
        </div>
      )}
    </ScrollArea>
  );
}
