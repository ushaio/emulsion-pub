import type { Photo } from "@/types/index";
import { createPaletteMatcher, type PaletteFilter } from '@mo-gallery/image-pipeline/colors';

export function getPhotoFileFormat(photo: Pick<Photo, "path" | "url">) {
  const source = photo.path || photo.url;
  if (!source) return undefined;
  const path = source.split(/[?#]/, 1)[0];
  const extension = path.match(/\.([a-z0-9]+)$/i)?.[1]?.toLocaleLowerCase();
  return extension === "jpeg" ? "jpg" : extension;
}

export interface AlbumPhotoFilters {
  palette?: PaletteFilter;
  search: string;
  /** 已选标签名，多枚之间取交集（AND）。 */
  tags: string[];
  photoType: string | null;
  fileFormats: string[];
  featured: boolean | null;
  cameraId: string | null;
  lensId: string | null;
  colorLabels?: string[];
  ratingMin?: number | null;
  ratingMax?: number | null;
  sortBy: "createdAt" | "takenAt";
  sortOrder: "asc" | "desc";
}

export function filterAndSortAlbumPhotos(
  photos: Photo[],
  filters: AlbumPhotoFilters,
) {
  const search = filters.search.trim().toLocaleLowerCase();
  const tags = filters.tags.filter(Boolean);
  const matchesPalette = filters.palette ? createPaletteMatcher(filters.palette) : undefined;

  return photos
    .filter((photo) => !matchesPalette || matchesPalette(photo.dominantColors))
    .filter((photo) => {
      if (tags.length === 0) return true;
      // 云端照片的标签是逗号拼接的一个字段（服务端 join 出来的），这里按它逐枚判断；
      // 每一枚都必须在，才是「并且」。
      const owned = (photo.tags || "").split(",").map((item) => item.trim());
      return tags.every((tag) => owned.includes(tag));
    })
    .filter(
      (photo) => !search || photo.title?.toLocaleLowerCase().includes(search),
    )
    .filter(
      (photo) => !filters.photoType || photo.photoType === filters.photoType,
    )
    .filter(
      (photo) =>
        filters.fileFormats.length === 0 ||
        filters.fileFormats.includes(getPhotoFileFormat(photo) || ""),
    )
    .filter(
      (photo) =>
        filters.featured === null || photo.isFeatured === filters.featured,
    )
    .filter((photo) => !filters.cameraId || photo.cameraId === filters.cameraId)
    .filter((photo) => !filters.lensId || photo.lensId === filters.lensId)
    .filter(
      (photo) =>
        !filters.colorLabels ||
        filters.colorLabels.length === 0 ||
        filters.colorLabels.includes(photo.colorLabel || ""),
    )
    .filter((photo) => {
      const rating = photo.rating ?? 0;
      if (filters.ratingMin != null && rating < filters.ratingMin) return false;
      if (filters.ratingMax != null && rating > filters.ratingMax) return false;
      return true;
    })
    .sort((left, right) => {
      const field = filters.sortBy === "takenAt" ? "takenAt" : "createdAt";
      const leftTime = new Date(left[field] || 0).getTime();
      const rightTime = new Date(right[field] || 0).getTime();
      const comparison = leftTime - rightTime;
      return filters.sortOrder === "asc" ? comparison : -comparison;
    });
}

/**
 * 云端照片的宽高比。**必须与 PhotoGridCard 的样式同源**：瀑布流的分列与占位高度都按它算，
 * 卡片自己也按它写 `aspect-ratio`，两处若各自判断（例如一处看 width/height、另一处不判），
 * 会在「尺寸未返回」的照片上分歧，表现为某列高度算错。
 */
export function photoAspectRatio(photo: Photo): number {
  return photo.width > 0 && photo.height > 0 ? photo.width / photo.height : 4 / 3;
}
