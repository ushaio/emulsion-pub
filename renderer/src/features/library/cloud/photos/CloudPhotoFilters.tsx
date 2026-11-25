import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { CheckCircle, Filter, X } from "lucide-react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useLibraryBrowseBoundary } from "@/components/ui/library";
import { Toggle as TogglePrimitive } from "@/components/ui/toggle";
import { CLOUD_PHOTO_FORMATS } from "./constants";

/**
 * 云端资源库的筛选面板。
 * 触发器按钮、浮窗布局、分区标题、筛选胶囊与底部清除/完成按钮，全部对齐本地资源库的
 * `LocalAssetFilters`（同一套尺寸/间距/选中态语言），让两朵云的「筛选」看起来是同一个控件。
 */
export function CloudPhotoFilters({
  language,
  tags,
  tag,
  photoType,
  fileFormats,
  onTagChange,
  onPhotoTypeChange,
  onFileFormatsChange,
}: {
  language: "zh" | "en";
  tags: string[];
  /** 已选标签（多选，之间取交集）。 */
  tag: string[];
  photoType: string | null;
  fileFormats: string[];
  onTagChange: (value: string[]) => void;
  onPhotoTypeChange: (value: string | null) => void;
  onFileFormatsChange: (value: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  // 与本地资源库同一套取数：面板只在文件浏览区内展开（按钮在工具栏末尾，按窗口避让会盖到详情栏）。
  const { setTriggerRef, boundary } = useLibraryBrowseBoundary(open);
  const location = useLocation();
  // 资源库 keep-alive，Popover portal 到 body；切到其它功能菜单（history.pushState，
  // 不触发 hashchange）时主动关闭，避免浮窗孤儿残留到新页面。用 router 的 location 变化监听。
  useEffect(() => {
    setOpen(false);
  }, [location.pathname, location.search]);
  const activeCount =
    (tag.length ? 1 : 0) +
    (photoType ? 1 : 0) +
    (fileFormats.length ? 1 : 0);

  const label = language === "zh" ? "筛选" : "Filters";

  /** 标签是多选切换：点一下加入筛选、再点一下摘掉，多枚之间取交集。 */
  const toggleTag = (item: string) => {
    onTagChange(
      tag.includes(item)
        ? tag.filter((value) => value !== item)
        : [...tag, item],
    );
  };

  const toggleFileFormat = (format: string) => {
    onFileFormatsChange(
      fileFormats.includes(format)
        ? fileFormats.filter((item) => item !== format)
        : [...fileFormats, format],
    );
  };

  const clearAll = () => {
    onTagChange([]);
    onPhotoTypeChange(null);
    onFileFormatsChange([]);
  };

  // 已选条件回显：与本地资源库同款「按类别合并」——同一类多选用 / 连接成一条，
  // 点一下即清空该类全部取值（与本地各分类 chip 的 remove 行为一致），不再逐值拆分。
  const chips: { key: string; label: string; remove: () => void }[] = [];
  if (photoType) {
    const typeLabel =
      photoType === "digital"
        ? t("admin.photos_type_digital", language)
        : t("admin.photos_type_film", language);
    chips.push({
      key: "photoType",
      label: `${language === "zh" ? "成像方式" : "Capture type"}: ${typeLabel}`,
      remove: () => onPhotoTypeChange(null),
    });
  }
  if (fileFormats.length) {
    chips.push({
      key: "formats",
      label: `${language === "zh" ? "照片类型" : "Photo format"}: ${fileFormats
        .map((format) => format.toUpperCase())
        .join("/")}`,
      remove: () => onFileFormatsChange([]),
    });
  }
  if (tag.length) {
    chips.push({
      key: "tags",
      label: `${language === "zh" ? "照片标签" : "Tag"}: ${tag.join("/")}`,
      remove: () => onTagChange([]),
    });
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={setTriggerRef}
          type="button"
          variant="outline"
          size="default"
          title={activeCount > 0 ? `${label} (${activeCount})` : label}
          className={cn(
            "h-8 shrink-0 gap-1.5 rounded-lg px-2.5 text-xs transition-all",
            "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
            activeCount > 0
              ? "border-primary/30 bg-primary/10 font-medium text-primary hover:border-primary/40 hover:bg-primary/15 dark:border-primary/40 dark:bg-primary/15 dark:hover:bg-primary/20"
              : "border-input bg-input/40 font-normal text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:border-ring/50 data-[state=open]:bg-muted data-[state=open]:text-foreground dark:bg-input/30",
          )}
        >
          <Filter
            className={cn(
              "size-3.5",
              activeCount > 0 ? "text-primary" : "text-muted-foreground",
            )}
          />
          <span>{label}</span>
          {activeCount > 0 && (
            <span className="flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-semibold leading-none text-primary-foreground shadow-2xs">
              {activeCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        sideOffset={6}
        collisionPadding={16}
        collisionBoundary={boundary}
        instantClose
        aria-label={language === "zh" ? "照片筛选" : "Photo filters"}
        className="flex max-h-[min(60vh,32rem)] w-[min(54rem,calc(100vw-2rem))] max-w-(--radix-popover-content-available-width) flex-col gap-0 overflow-hidden p-0"
      >
        <div className="flex items-start justify-between gap-4 px-4 pb-3 pt-4">
          <div>
            <h2 className="text-sm font-semibold">{label}</h2>
            <p className="mt-0.5 text-[10px] text-muted-foreground">
              {language === "zh"
                ? "不同筛选项之间为“并且”；格式可多选（任一命中），标签可多选（需全部命中）。"
                : "Filters use AND. Multiple formats match any; multiple tags must all match."}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => setOpen(false)}
            aria-label={language === "zh" ? "关闭筛选" : "Close filters"}
          >
            <X size={15} />
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-x-6 gap-y-5">
          <FilterSection title={language === "zh" ? "成像方式" : "Capture type"}>
            <div className="flex flex-wrap gap-1">
              <FilterToggle
                active={!photoType}
                onClick={() => onPhotoTypeChange(null)}
              >
                {language === "zh" ? "全部" : "All"}
              </FilterToggle>
              <FilterToggle
                active={photoType === "digital"}
                onClick={() => onPhotoTypeChange("digital")}
              >
                {t("admin.photos_type_digital", language)}
              </FilterToggle>
              <FilterToggle
                active={photoType === "film"}
                onClick={() => onPhotoTypeChange("film")}
              >
                {t("admin.photos_type_film", language)}
              </FilterToggle>
            </div>
          </FilterSection>

          <FilterSection title={language === "zh" ? "照片类型" : "Photo format"}>
            <div className="flex flex-wrap gap-1">
              {CLOUD_PHOTO_FORMATS.map((format) => (
                <FilterToggle
                  key={format}
                  active={fileFormats.includes(format)}
                  onClick={() => toggleFileFormat(format)}
                >
                  {format.toUpperCase()}
                </FilterToggle>
              ))}
            </div>
          </FilterSection>

          <FilterSection title={language === "zh" ? "照片标签" : "Tag"}>
            <div className="flex max-h-28 flex-wrap gap-1 overflow-auto pr-1">
              {tags.map((item) => (
                <FilterToggle
                  key={item}
                  active={tag.includes(item)}
                  onClick={() => toggleTag(item)}
                >
                  {item}
                </FilterToggle>
              ))}
            </div>
          </FilterSection>
        </div>
        </div>

        <div className="flex items-center gap-3 border-t px-4 py-3">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={activeCount === 0}
            onClick={clearAll}
            className="shrink-0 gap-1 text-[10px]"
          >
            <X size={11} />
            {language === "zh" ? "清除全部" : "Clear all"}
          </Button>
          {/* 已选条件移到「清除全部」右侧，横向排开，避免顶部再占一整行。 */}
          <div
            className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5"
            aria-live="polite"
          >
            {chips.map((chip) => (
              <Badge
                key={chip.key}
                asChild
                variant="outline"
                className="cursor-pointer gap-1 px-2 py-1 text-[10px]"
              >
                <Button
                  type="button"
                  variant="ghost"
                  onClick={chip.remove}
                  className="hover:bg-transparent"
                >
                  {chip.label}
                  <X size={10} />
                </Button>
              </Badge>
            ))}
          </div>
          <Button
            type="button"
            size="xs"
            onClick={() => setOpen(false)}
            className="shrink-0 px-4 text-[10px]"
          >
            {language === "zh" ? "完成" : "Done"}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function FilterSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <h3 className="mb-2 text-[11px] font-medium">{title}</h3>
      {children}
    </section>
  );
}

/** 筛选胶囊：与本地资源库同一套 Nova Toggle 规格与勾选态（选中显示 primary 圆圈勾）。 */
function FilterToggle({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <TogglePrimitive
      type="button"
      variant="outline"
      size="sm"
      pressed={active}
      onPressedChange={() => onClick()}
      className="h-auto min-w-0 gap-1 rounded-md px-2 py-1 text-[10px] aria-pressed:border-primary aria-pressed:text-foreground"
    >
      {children}
      {active ? (
        <CheckCircle
          aria-hidden="true"
          className="size-3 shrink-0 text-primary"
        />
      ) : null}
    </TogglePrimitive>
  );
}
