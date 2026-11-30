import type { Photo } from "@/types/index";
import type { LibraryPhotoViewMode, LibraryTileCorner } from "@/lib/library/view-modes";
import type { RecentLibrary } from "@/features/library/local/types";

export interface PhotoCardActions {
  onCardClick: (event: React.MouseEvent | React.KeyboardEvent, photo: Photo) => void;
  onCardDoubleClick: (photo: Photo) => void;
  onContextOpen: (photo: Photo) => void;
  /** 右键菜单「信息」：打开「关联的文章」弹窗。 */
  onShowInfo: (photo: Photo) => void;
  onToggleSelect: (id: string) => void;
  onToggleFeatured: (id: string) => void;
  onToggleShow: (id: string) => void;
  onRequestDelete: (photo: Photo) => void;
  onDownloadToLocal: (photo: Photo, library: RecentLibrary) => void;
  onDownloadToFolder: (photo: Photo, folderPath: string) => void;
}

export interface PhotoCardProps extends PhotoCardActions {
  photo: Photo;
  isSelected: boolean;
  isFocused: boolean;
  isDeleting: boolean;
  language: "zh" | "en";
  viewMode: LibraryPhotoViewMode;
  /** 文件名落点（整个资源库共用的偏好）：true = 图片外部下方的常显窄条。 */
  captionBelow: boolean;
  /** 瓦片外壳圆角（整个资源库共用的偏好）：`square` = 直角。 */
  corners: LibraryTileCorner;
  /**
   * 参与本次拖动的照片 id 列表（拖入侧栏相册）：null 表示只有当前卡片自己；
   * 未选中的卡片拿稳定 null，memo 才不会因选中集合变化而全部重渲染。
   * 整个 prop 缺省 = 不作为拖拽源（选择模式的弹窗里不开放拖拽）。
   */
  dragIds?: string[] | null;
}
