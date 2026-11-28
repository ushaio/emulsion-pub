import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { Filter, Search } from "lucide-react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useLibraryBrowseBoundary } from "@/components/ui/library";
import { LibraryFilterPanel, LibraryFilterSection as FilterSection, LibraryFilterOption as FilterToggle } from "@/components/ui/library/filter-panel";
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
  const [tagQuery, setTagQuery] = useState("");
  // 与本地资源库同一套取数：面板只在文件浏览区内展开（按钮在工具栏末尾，按窗口避让会盖到详情栏）。
  const { setTriggerRef, boundary, placement } = useLibraryBrowseBoundary(open);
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

  const visibleTags = Array.from(new Set([...tag, ...tags])).filter(item => item.toLocaleLowerCase().includes(tagQuery.trim().toLocaleLowerCase()));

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
      label: `${language === "zh" ? "文件格式" : "File format"}: ${fileFormats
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
        alignOffset={placement?.alignOffset ?? 0}
        sideOffset={6}
        collisionPadding={16}
        collisionBoundary={boundary}
        instantClose
        aria-label={language === "zh" ? "照片筛选" : "Photo filters"}
        style={placement ? { width: placement.width } : undefined}
        className="library-filter-panel"
      >
        <LibraryFilterPanel title={label} hint={language === 'zh' ? '格式匹配任一项，标签需全部匹配' : 'Match any format and all selected tags.'} count={activeCount} chips={chips}
          clearLabel={language === 'zh' ? '清除全部' : 'Clear all'} closeLabel={language === 'zh' ? '关闭筛选' : 'Close filters'} doneLabel={language === 'zh' ? '完成' : 'Done'} onClear={clearAll} onClose={() => setOpen(false)}>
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
          <FilterSection title={language === "zh" ? "文件格式" : "File format"}>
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
          <FilterSection title={language === 'zh' ? '照片标签' : 'Tags'}>
            <div className="relative mb-2">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input type="search" value={tagQuery} onChange={event => setTagQuery(event.target.value)} aria-label={language === 'zh' ? '搜索标签' : 'Search tags'} placeholder={language === 'zh' ? '搜索标签' : 'Search tags'} className="h-8 pl-8 text-xs md:text-xs" />
            </div>
            <ScrollArea className="max-h-40" contentClassName="flex flex-wrap gap-1 p-0.5">
              {visibleTags.map(item => <FilterToggle key={item} active={tag.includes(item)} onClick={() => toggleTag(item)}>{item}</FilterToggle>)}
              {visibleTags.length === 0 && <p className="library-filter-empty">{language === 'zh' ? (tags.length ? '没有匹配的标签' : '暂无标签') : (tags.length ? 'No matching tags' : 'No tags yet')}</p>}
            </ScrollArea>
          </FilterSection>
        </LibraryFilterPanel>
      </PopoverContent>
    </Popover>
  );
}
