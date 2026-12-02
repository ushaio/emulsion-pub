package local_library

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

type LibraryID string
type AssetID string
type RelativePath string

const (
	AssetUploadStatusNotUploaded = "not-uploaded"
	AssetUploadStatusUploaded    = "uploaded"
	CloudSyncStateSynced         = "synced"
	CloudSyncStatePending        = "pending"
	CloudSyncStateConflict       = "conflict"
	CloudSyncStateDeletedRemote  = "deleted_remote"
	CloudSyncStateError          = "error"
)

func assetUploadStatus(cloudPhotoID string) string {
	if strings.TrimSpace(cloudPhotoID) == "" {
		return AssetUploadStatusNotUploaded
	}
	return AssetUploadStatusUploaded
}

type ErrorCode string

const (
	ErrInvalidPath              ErrorCode = "INVALID_PATH"
	ErrNestedLibrary            ErrorCode = "NESTED_LIBRARY"
	ErrInvalidLibrary           ErrorCode = "INVALID_LIBRARY"
	ErrLibraryLocked            ErrorCode = "LIBRARY_LOCKED"
	ErrNoActiveLibrary          ErrorCode = "NO_ACTIVE_LIBRARY"
	ErrAssetNotFound            ErrorCode = "ASSET_NOT_FOUND"
	ErrPathConflict             ErrorCode = "PATH_CONFLICT"
	ErrUnsupportedFile          ErrorCode = "UNSUPPORTED_FILE"
	ErrScanState                ErrorCode = "INVALID_SCAN_STATE"
	ErrLibrarySuspended         ErrorCode = "LIBRARY_SUSPENDED"
	ErrLibraryUpgradeRequired   ErrorCode = "LIBRARY_UPGRADE_REQUIRED"
	ErrInvalidImportMode        ErrorCode = "INVALID_IMPORT_MODE"
	ErrTagNotFound              ErrorCode = "TAG_NOT_FOUND"
	ErrCollectionNotFound       ErrorCode = "COLLECTION_NOT_FOUND"
	ErrCollectionGroupNotFound  ErrorCode = "COLLECTION_GROUP_NOT_FOUND"
	ErrOrganizationNameConflict ErrorCode = "ORGANIZATION_NAME_CONFLICT"
	ErrCollectionGroupNotEmpty  ErrorCode = "COLLECTION_GROUP_NOT_EMPTY"
	ErrLibraryMaintenance       ErrorCode = "LIBRARY_MAINTENANCE"
	ErrBackupNotFound           ErrorCode = "BACKUP_NOT_FOUND"
	ErrBackupInvalid            ErrorCode = "BACKUP_INVALID"
	ErrClipNotFound             ErrorCode = "CLIP_NOT_FOUND"
	ErrClipInvalid              ErrorCode = "CLIP_INVALID"
	ErrFFmpegUnavailable        ErrorCode = "FFMPEG_UNAVAILABLE"
	ErrPersonNotFound           ErrorCode = "PERSON_NOT_FOUND"
	ErrPersonInvalid            ErrorCode = "PERSON_INVALID"
	ErrFaceNotFound             ErrorCode = "FACE_NOT_FOUND"
	ErrInvalidScope             ErrorCode = "INVALID_SCOPE"
	// ErrSemanticUnavailable 表示语义检索暂时没有可用的向量空间（库还没建过向量，
	// 或者库里没有与当前插件声明对得上的空间）。它是「可降级」的：调用方据此回落
	// 纯关键词检索，而不是把搜索框弄坏。
	ErrSemanticUnavailable ErrorCode = "SEMANTIC_UNAVAILABLE"
	// ErrLibraryNotFound 表示按 id / 名称 / 根路径都没有匹配到任何已登记的资源库
	// （只读跨库检索用，不改变当前打开的库）。 Details 里带上可选的库名列表。
	ErrLibraryNotFound ErrorCode = "LIBRARY_NOT_FOUND"
)

type AppError struct {
	Code    ErrorCode      `json:"code"`
	Message string         `json:"message"`
	Details map[string]any `json:"details,omitempty"`
}

func (e *AppError) Error() string {
	payload, err := json.Marshal(e)
	if err == nil {
		return string(payload)
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

func newError(code ErrorCode, message string, details map[string]any) error {
	return &AppError{Code: code, Message: message, Details: details}
}

type Manifest struct {
	Format            string    `json:"format"`
	FormatVersion     int       `json:"formatVersion"`
	LibraryID         LibraryID `json:"libraryId"`
	Name              string    `json:"name"`
	CreatedAt         time.Time `json:"createdAt"`
	CreatedBy         string    `json:"createdBy"`
	MinimumAppVersion string    `json:"minimumAppVersion"`
}

type RecentLibrary struct {
	LibraryID    LibraryID `json:"libraryId"`
	Name         string    `json:"name"`
	Path         string    `json:"path"`
	LastOpenedAt time.Time `json:"lastOpenedAt"`
	Available    bool      `json:"available"`
	Reason       string    `json:"reason,omitempty"`
}

type LibraryUpgradeInfo struct {
	RootPath       string `json:"rootPath"`
	CurrentVersion int    `json:"currentVersion"`
	TargetVersion  int    `json:"targetVersion"`
	Required       bool   `json:"required"`
}

type ScanStatus struct {
	Phase            string     `json:"phase,omitempty"`
	ThumbnailCurrent int64      `json:"thumbnailCurrent,omitempty"`
	ThumbnailTotal   *int64     `json:"thumbnailTotal,omitempty"`
	State            string     `json:"state"`
	Current          int64      `json:"current"`
	Total            *int64     `json:"total,omitempty"`
	LastPath         string     `json:"lastPath,omitempty"`
	Error            string     `json:"error,omitempty"`
	StartedAt        *time.Time `json:"startedAt,omitempty"`
	FinishedAt       *time.Time `json:"finishedAt,omitempty"`
}

type LibrarySnapshot struct {
	SessionID    string     `json:"sessionId"`
	LibraryID    LibraryID  `json:"libraryId"`
	Name         string     `json:"name"`
	RootPath     string     `json:"rootPath"`
	State        string     `json:"state"`
	AssetCount   int64      `json:"assetCount"`
	MissingCount int64      `json:"missingCount"`
	TrashCount   int64      `json:"trashCount"`
	Scan         ScanStatus `json:"scan"`
}

type CacheUsage struct {
	FileCount int64 `json:"fileCount"`
	Bytes     int64 `json:"bytes"`
}

type LocalLibraryCacheStats struct {
	Internal          CacheUsage `json:"internal"`
	LibraryData       CacheUsage `json:"libraryData"`
	Thumbnails        CacheUsage `json:"thumbnails"`
	Previews          CacheUsage `json:"previews"`
	TotalBytes        int64      `json:"totalBytes"`
	PreviewLimitBytes int64      `json:"previewLimitBytes"`
}

type FolderDTO struct {
	ID           string  `json:"id"`
	ParentID     *string `json:"parentId,omitempty"`
	RelativePath string  `json:"relativePath"`
	Name         string  `json:"name"`
	AssetCount   int64   `json:"assetCount"`
	// Excluded 只表示「这一行自己被标记了排除」，不含从父级继承来的排除状态：
	// 前端用 ancestorFolderPaths 自行推导整棵子树的有效排除态。
	Excluded bool `json:"excluded"`
}

type TagDTO struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Color      string `json:"color,omitempty"`
	AssetCount int64  `json:"assetCount"`
}

type CollectionGroupDTO struct {
	ID       string  `json:"id"`
	ParentID *string `json:"parentId,omitempty"`
	Name     string  `json:"name"`
	Position int     `json:"position"`
}

type CollectionDTO struct {
	ID         string  `json:"id"`
	GroupID    *string `json:"groupId,omitempty"`
	Name       string  `json:"name"`
	Notes      string  `json:"notes,omitempty"`
	Position   int     `json:"position"`
	AssetCount int64   `json:"assetCount"`
}

type AssetCollectionDTO struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type ExifMetadataDTO struct {
	CameraMake     string   `json:"cameraMake,omitempty"`
	CameraModel    string   `json:"cameraModel,omitempty"`
	LensModel      string   `json:"lensModel,omitempty"`
	ISO            *int     `json:"iso,omitempty"`
	Aperture       *float64 `json:"aperture,omitempty"`
	ShutterSeconds *float64 `json:"shutterSeconds,omitempty"`
	FocalLengthMM  *float64 `json:"focalLengthMm,omitempty"`
	Latitude       *float64 `json:"latitude,omitempty"`
	Longitude      *float64 `json:"longitude,omitempty"`
}

type AssetDTO struct {
	ID                   AssetID              `json:"id"`
	RelativePath         string               `json:"relativePath"`
	FileName             string               `json:"fileName"`
	Extension            string               `json:"extension"`
	Format               string               `json:"format"`
	MimeType             string               `json:"mimeType"`
	FileType             string               `json:"fileType"`
	Category             string               `json:"category"`
	ByteSize             int64                `json:"byteSize"`
	ModifiedAtNS         int64                `json:"modifiedAtNs"`
	DurationMS           int64                `json:"durationMs"`
	Width                int                  `json:"width"`
	Height               int                  `json:"height"`
	Orientation          int                  `json:"orientation"`
	IsAnimated           bool                 `json:"isAnimated"`
	FrameCount           int                  `json:"frameCount"`
	IsLivePhoto          bool                 `json:"isLivePhoto"`
	LivePhotoVideoMIME   string               `json:"livePhotoVideoMime,omitempty"`
	LivePhotoVideoURL    string               `json:"livePhotoVideoUrl,omitempty"`
	LivePhotoVideoLength int64                `json:"livePhotoVideoLength,omitempty"`
	Availability         string               `json:"availability"`
	TrashEntryID         string               `json:"trashEntryId,omitempty"`
	TrashEntryKind       string               `json:"trashEntryKind,omitempty"`
	PreviewStatus        string               `json:"previewStatus"`
	PreviewError         string               `json:"previewError,omitempty"`
	MetadataStatus       string               `json:"metadataStatus"`
	DominantColors       []string             `json:"dominantColors,omitempty"`
	DisplayTitle         string               `json:"displayTitle,omitempty"`
	Notes                string               `json:"notes,omitempty"`
	Rating               int                  `json:"rating"`
	ColorLabel           string               `json:"colorLabel,omitempty"`
	IsFavorite           bool                 `json:"isFavorite"`
	CapturedAt           *time.Time           `json:"capturedAt,omitempty"`
	EXIF                 *ExifMetadataDTO     `json:"exif,omitempty"`
	DiscoveredAt         time.Time            `json:"discoveredAt"`
	ThumbnailURL         string               `json:"thumbnailUrl"`
	PreviewURL           string               `json:"previewUrl"`
	OriginalURL          string               `json:"originalUrl"`
	CloudPhotoID         string               `json:"cloudPhotoId,omitempty"`
	CloudPath            string               `json:"cloudPath,omitempty"`
	CloudThumbPath       string               `json:"cloudThumbPath,omitempty"`
	CloudStorageSourceID string               `json:"cloudStorageSourceId,omitempty"`
	CloudStoragePluginID string               `json:"cloudStoragePluginId,omitempty"`
	CloudURLType         string               `json:"cloudUrlType,omitempty"`
	CloudRemoteUpdatedAt *time.Time           `json:"cloudRemoteUpdatedAt,omitempty"`
	CloudLinkedAt        *time.Time           `json:"cloudLinkedAt,omitempty"`
	CloudSyncState       string               `json:"cloudSyncState,omitempty"`
	CloudSyncError       string               `json:"cloudSyncError,omitempty"`
	UploadStatus         string               `json:"uploadStatus"`
	IsUploaded           bool                 `json:"isUploaded"`
	Tags                 []TagDTO             `json:"tags"`
	Collections          []AssetCollectionDTO `json:"collections"`
	// ClipCount is the number of logical media segments marked on this asset.
	// It drives the "has clips" badge in the asset grid.
	ClipCount int `json:"clipCount"`
	// DerivedFrom is set when this asset was produced from another one (AI
	// repaint today): the source asset's summary, so the details panel can show
	// where the picture came from without a second round trip.
	DerivedFrom *AssetDerivationSourceDTO `json:"derivedFrom,omitempty"`
	// Derivations lists the assets produced from this one, newest first.
	Derivations []AssetDerivationDTO `json:"derivations,omitempty"`
}

// AssetDerivationDTO is one recorded "asset_id was produced from
// source_asset_id" edge, with a summary of the produced asset so a history list
// renders in one pass (the same shape AssetClipDTO uses for its source).
type AssetDerivationDTO struct {
	ID            string    `json:"id"`
	AssetID       AssetID   `json:"assetId"`
	SourceAssetID AssetID   `json:"sourceAssetId"`
	Kind          string    `json:"kind"`
	Provider      string    `json:"provider,omitempty"`
	Model         string    `json:"model,omitempty"`
	Prompt        string    `json:"prompt,omitempty"`
	ImageSize     string    `json:"imageSize,omitempty"`
	CreatedAt     time.Time `json:"createdAt"`
	// Summary of the produced (derived) asset.
	FileName     string `json:"fileName,omitempty"`
	RelativePath string `json:"relativePath,omitempty"`
	ThumbnailURL string `json:"thumbnailUrl,omitempty"`
	ModifiedNS   int64  `json:"-"`
	ByteSize     int64  `json:"-"`
}

// AssetDerivationSourceDTO is the reverse edge: the source an asset was
// produced from, with that source's summary. It is what answers "where did this
// picture come from".
type AssetDerivationSourceDTO struct {
	AssetID      AssetID   `json:"assetId"`
	Kind         string    `json:"kind"`
	Provider     string    `json:"provider,omitempty"`
	Model        string    `json:"model,omitempty"`
	Prompt       string    `json:"prompt,omitempty"`
	ImageSize    string    `json:"imageSize,omitempty"`
	CreatedAt    time.Time `json:"createdAt"`
	FileName     string    `json:"fileName,omitempty"`
	RelativePath string    `json:"relativePath,omitempty"`
	ThumbnailURL string    `json:"thumbnailUrl,omitempty"`
	ModifiedNS   int64     `json:"-"`
	ByteSize     int64     `json:"-"`
}

// AssetDerivationsDTO answers both directions of the derivation graph for one
// asset in a single call: Source is where it came from (nil for an original),
// Items are the assets generated from it.
type AssetDerivationsDTO struct {
	AssetID AssetID                   `json:"assetId"`
	Source  *AssetDerivationSourceDTO `json:"source,omitempty"`
	Items   []AssetDerivationDTO      `json:"items"`
}

type CloudPhotoChange struct {
	ID              string     `json:"id"`
	Path            *string    `json:"path,omitempty"`
	ThumbPath       *string    `json:"thumbPath,omitempty"`
	StorageSourceID *string    `json:"storageSourceId,omitempty"`
	StoragePluginID *string    `json:"storagePluginId,omitempty"`
	StorageURLType  string     `json:"storageUrlType"`
	UpdatedAt       time.Time  `json:"updatedAt"`
	DeletedAt       *time.Time `json:"deletedAt,omitempty"`
}

type CloudSyncStatus struct {
	Cursor        string     `json:"cursor,omitempty"`
	LastSuccessAt *time.Time `json:"lastSuccessAt,omitempty"`
}

type AssetPage struct {
	Items      []AssetDTO `json:"items"`
	NextCursor string     `json:"nextCursor,omitempty"`
	Total      int64      `json:"total"`
	IsComplete bool       `json:"isComplete"`
	Scan       ScanStatus `json:"scan"`
}

// AssetClipDTO is one logical media segment (mark-in / mark-out). It is a
// database record only: playing it means playing the source asset constrained
// to [StartMS, EndMS), and exporting it is an explicit user action.
type AssetClipDTO struct {
	ID         AssetID   `json:"id"`
	AssetID    AssetID   `json:"assetId"`
	Title      string    `json:"title"`
	Notes      string    `json:"notes,omitempty"`
	StartMS    int64     `json:"startMs"`
	EndMS      int64     `json:"endMs"`
	ColorLabel string    `json:"colorLabel,omitempty"`
	Rating     int       `json:"rating"`
	CreatedAt  time.Time `json:"createdAt"`
	UpdatedAt  time.Time `json:"updatedAt"`
	// Source asset summary so a library-wide clip list can render without a
	// second round trip per clip.
	AssetFileName     string `json:"assetFileName,omitempty"`
	AssetRelativePath string `json:"assetRelativePath,omitempty"`
	AssetFormat       string `json:"assetFormat,omitempty"`
	AssetCategory     string `json:"assetCategory,omitempty"`
	AssetDuration     int64  `json:"assetDurationMs,omitempty"`
	ThumbnailURL      string `json:"thumbnailUrl,omitempty"`
	// ModifiedNS/ByteSize are scan targets used to build thumbnail URLs; they
	// are not serialized to the frontend.
	ModifiedNS int64 `json:"-"`
	ByteSize   int64 `json:"-"`
}

type CreateAssetClipInput struct {
	AssetID    AssetID `json:"assetId"`
	Title      string  `json:"title"`
	StartMS    int64   `json:"startMs"`
	EndMS      int64   `json:"endMs"`
	Notes      string  `json:"notes,omitempty"`
	ColorLabel string  `json:"colorLabel,omitempty"`
}

// UpdateAssetClipPatch updates clip fields. Pointers separate "leave unchanged"
// from "clear this value".
type UpdateAssetClipPatch struct {
	Title      *string `json:"title,omitempty"`
	Notes      *string `json:"notes,omitempty"`
	StartMS    *int64  `json:"startMs,omitempty"`
	EndMS      *int64  `json:"endMs,omitempty"`
	ColorLabel *string `json:"colorLabel,omitempty"`
	Rating     *int    `json:"rating,omitempty"`
}

// ClipListQuery pages through the clips of the whole library, newest first.
type ClipListQuery struct {
	AssetID string `json:"assetId,omitempty"`
	Limit   int    `json:"limit,omitempty"`
	Cursor  string `json:"cursor,omitempty"`
}

type ClipPage struct {
	Items      []AssetClipDTO `json:"items"`
	NextCursor string         `json:"nextCursor,omitempty"`
	Total      int64          `json:"total"`
}

// ClipExportPlan describes an export before the user picks a destination.
type ClipExportPlan struct {
	ClipID          AssetID `json:"clipId"`
	AssetID         AssetID `json:"assetId"`
	SuggestedName   string  `json:"suggestedName"`
	SourceExtension string  `json:"sourceExtension"`
	DurationMS      int64   `json:"durationMs"`
}

// ClipExportProgress reports the state of a running or finished clip export.
type ClipExportProgress struct {
	ClipID     AssetID `json:"clipId"`
	State      string  `json:"state"` // started | progress | completed | failed
	Percent    int     `json:"percent,omitempty"`
	OutputPath string  `json:"outputPath,omitempty"`
	Error      string  `json:"error,omitempty"`
}

// SemanticQuery 是一次语义检索的条件：用哪句话、在哪个向量空间里找。它不做任何排序
// 或分页决定——候选集、融合顺序与游标都由本地库的查询管线负责（见 embedding_search.go）。
// 界面只需要给 Text；其余字段是给「一个库里并存多个编码器 / 多个档位」时钉住空间用的。
type SemanticQuery struct {
	// Text 是自然语言查询（例如「海边的日落」）。空串等于没有语义条件，查询走纯 FTS5。
	Text string `json:"text,omitempty"`
	// AssetID 是「以图搜图」的查询图：给一张库内照片的 id，用这张照片自己的图像向量
	// 在同一个图像空间里做最近邻。它与 Text 是两条互斥的路——同时给出时以 AssetID
	// 为准（图像向量与文本向量不在同一个投影里）。查询图自己不会出现在结果里。
	AssetID string `json:"assetId,omitempty"`
	// Dim 钉住查询向量的维度。0 = 与库内选中的向量空间一致，这是唯一安全的默认：
	// 维度不同就是不同的空间，768 维 query 打 256 维库会得到一堆看似合理的分数
	// （设计文档 §4.6），所以两边不一致时宁可显式报错。
	Dim int `json:"dim,omitempty"`
	// ModelID / ModelVersion 钉住向量空间。留空表示按当前插件声明派生（图像空间优先）。
	ModelID      string `json:"modelId,omitempty"`
	ModelVersion string `json:"modelVersion,omitempty"`
}

// PHashSimilarQuery 是一次「按感知哈希找相似」的条件：给一张库内照片的 id，在既有筛选
// 条件的候选集内按 64 位 pHash 的汉明距离升序返回。它是 embedding 以图搜图（
// SemanticQuery.AssetID）的轻量替代——不需要向量模型与索引，只比缩略图指纹，专门命中
// 「同一张图的副本 / 再压缩 / 不同尺寸导出」这类近重复。两者语义不同、互不替代：pHash 找
// 几乎同一张，embedding 找内容相似（实现见 near_duplicate.go）。
type PHashSimilarQuery struct {
	// AssetID 是查询图的资产 id。查询图自己不会出现在结果里。
	AssetID string `json:"assetId,omitempty"`
	// Threshold 是允许的最大汉明距离（0 表示用默认值 8，上限 16）。位差越小越像。
	Threshold int `json:"threshold,omitempty"`
}

type AssetQuery struct {
	Cursor string `json:"cursor,omitempty"`
	Limit  int    `json:"limit,omitempty"`
	// IDs fetch specific assets; other filters are combined with AND.
	IDs              []string `json:"ids,omitempty"`
	Folder           string   `json:"folder,omitempty"`
	DirectFolderOnly bool     `json:"directFolderOnly,omitempty"`
	Search           string   `json:"search,omitempty"`
	// Semantic 非空且 Text 或 AssetID 非空时，ListAssets 走「关键词 + 语义」混合排序：
	// Search 仍然是 FTS5 关键词通道（不被替换），Semantic 另走 embedding 插件编出查询
	// 向量（Text 编一句话，AssetID 编一张图），两个排名用 RRF 融合（见
	// embedding_search.go）。Text 查询在语义通道不可用时静默回落成纯 FTS5；AssetID
	// 查询（以图搜图）不可用时原样报错——它没有等价的关键词版本可以回落。
	Semantic *SemanticQuery `json:"semantic,omitempty"`
	// PHashSimilar 非空且 AssetID 非空时，ListAssets 走「感知哈希近重复」排序：在既有
	// 文件夹 / 评分 / 标签等筛选的候选集内，按与查询图 pHash 的汉明距离升序返回。它是
	// embedding 以图搜图的轻量替代（无需模型/索引），语义见 near_duplicate.go。
	PHashSimilar  *PHashSimilarQuery `json:"phashSimilar,omitempty"`
	Availability  string             `json:"availability,omitempty"`
	UploadStatus  string             `json:"uploadStatus,omitempty"`
	FavoritesOnly bool               `json:"favoritesOnly,omitempty"`
	PhotosOnly    bool               `json:"photosOnly,omitempty"`
	LivePhotoOnly bool               `json:"livePhotoOnly,omitempty"`
	VideoOnly     bool               `json:"videoOnly,omitempty"`
	WithClipsOnly bool               `json:"withClipsOnly,omitempty"`
	TagIDs        []string           `json:"tagIds,omitempty"`
	// TagNames resolves normalized tag names across library scopes.
	TagNames      []string `json:"tagNames,omitempty"`
	CollectionIDs []string `json:"collectionIds,omitempty"`
	// PersonID narrows the grid to one confirmed/candidate person group. Faces
	// the user moved out of the group (the tombstone rows) do not count.
	PersonID string `json:"personId,omitempty"`

	// PersonUnnamed 取所有「还没起名」的分组，是 PersonID 的并按：这些分组在人物视图里
	// 各自待命名，在筛选面板里是同一个「待命名」。两者同时给时按「并且」收窄，界面上互斥。
	PersonUnnamed    bool           `json:"personUnnamed,omitempty"`
	RatingMin        *int           `json:"ratingMin,omitempty"`
	RatingMax        *int           `json:"ratingMax,omitempty"`
	ColorLabels      []string       `json:"colorLabels,omitempty"`
	Palette          *PaletteFilter `json:"palette,omitempty"`
	Formats          []string       `json:"formats,omitempty"`
	PreviewStatuses  []string       `json:"previewStatuses,omitempty"`
	CapturedFromMS   *int64         `json:"capturedFromMs,omitempty"`
	CapturedToMS     *int64         `json:"capturedToMs,omitempty"`
	DiscoveredFromMS *int64         `json:"discoveredFromMs,omitempty"`
	DiscoveredToMS   *int64         `json:"discoveredToMs,omitempty"`
	CameraMakes      []string       `json:"cameraMakes,omitempty"`
	CameraModels     []string       `json:"cameraModels,omitempty"`
	LensModels       []string       `json:"lensModels,omitempty"`
	ISOMin           *int           `json:"isoMin,omitempty"`
	ISOMax           *int           `json:"isoMax,omitempty"`
	ApertureMin      *float64       `json:"apertureMin,omitempty"`
	ApertureMax      *float64       `json:"apertureMax,omitempty"`
	FocalLengthMin   *float64       `json:"focalLengthMin,omitempty"`
	FocalLengthMax   *float64       `json:"focalLengthMax,omitempty"`
	Orientation      string         `json:"orientation,omitempty"`
	WidthMin         *int           `json:"widthMin,omitempty"`
	WidthMax         *int           `json:"widthMax,omitempty"`
	HeightMin        *int           `json:"heightMin,omitempty"`
	HeightMax        *int           `json:"heightMax,omitempty"`
	AspectRatios     []string       `json:"aspectRatios,omitempty"`
	Sort             string         `json:"sort,omitempty"`
	SortDirection    string         `json:"sortDirection,omitempty"`
}

type AssetQueryToken struct {
	Token     string    `json:"token"`
	Total     int64     `json:"total"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type BatchAssetOrganizationUpdate struct {
	AssetIDs            []AssetID `json:"assetIds"`
	Rating              *int      `json:"rating,omitempty"`
	ColorLabel          *string   `json:"colorLabel,omitempty"`
	IsFavorite          *bool     `json:"isFavorite,omitempty"`
	AddTagIDs           []string  `json:"addTagIds,omitempty"`
	RemoveTagIDs        []string  `json:"removeTagIds,omitempty"`
	AddCollectionIDs    []string  `json:"addCollectionIds,omitempty"`
	RemoveCollectionIDs []string  `json:"removeCollectionIds,omitempty"`
}

type ImportResult struct {
	Source      string  `json:"source"`
	Destination string  `json:"destination,omitempty"`
	AssetID     AssetID `json:"assetId,omitempty"`
	Status      string  `json:"status"`
	Error       string  `json:"error,omitempty"`
}

type TrashResult struct {
	AssetID AssetID `json:"assetId"`
	Status  string  `json:"status"`
	Error   string  `json:"error,omitempty"`
}

// AssetMoveResult reports one real-file rename or move without changing asset identity.
type AssetMoveResult struct {
	AssetID     AssetID `json:"assetId"`
	Source      string  `json:"source,omitempty"`
	Destination string  `json:"destination,omitempty"`
	Status      string  `json:"status"`
	Error       string  `json:"error,omitempty"`
}

type AssetFileOperationItem struct {
	AssetID     AssetID `json:"assetId"`
	Source      string  `json:"source"`
	Destination string  `json:"destination"`
	Conflict    bool    `json:"conflict"`
	Warning     string  `json:"warning,omitempty"`
}

type AssetFileOperationPlan struct {
	ID                string                   `json:"id"`
	SessionID         string                   `json:"sessionId"`
	Version           int                      `json:"version"`
	Kind              string                   `json:"kind"`
	DestinationFolder string                   `json:"destinationFolder"`
	ConflictPolicy    string                   `json:"conflictPolicy"`
	Items             []AssetFileOperationItem `json:"items"`
	ConflictCount     int                      `json:"conflictCount"`
	TotalBytes        int64                    `json:"totalBytes"`
	CreatedAt         time.Time                `json:"createdAt"`
}

type AssetFileOperationExecution struct {
	PlanID  string            `json:"planId"`
	Status  string            `json:"status"`
	Results []AssetMoveResult `json:"results"`
}

type FolderFileOperationItem struct {
	Source      string `json:"source"`
	Destination string `json:"destination"`
	Kind        string `json:"kind"`
	Conflict    bool   `json:"conflict"`
}

type FolderFileOperationPlan struct {
	ID                string                    `json:"id"`
	SessionID         string                    `json:"sessionId"`
	Version           int                       `json:"version"`
	Kind              string                    `json:"kind"`
	Source            string                    `json:"source"`
	Destination       string                    `json:"destination"`
	ConflictPolicy    string                    `json:"conflictPolicy"`
	Items             []FolderFileOperationItem `json:"items"`
	ManagedAssetCount int64                     `json:"managedAssetCount"`
	OtherFileCount    int64                     `json:"otherFileCount"`
	DirectoryCount    int64                     `json:"directoryCount"`
	TotalBytes        int64                     `json:"totalBytes"`
	ConflictCount     int                       `json:"conflictCount"`
	CreatedAt         time.Time                 `json:"createdAt"`
}

type FolderFileOperationExecution struct {
	PlanID string    `json:"planId"`
	Status string    `json:"status"`
	Folder FolderDTO `json:"folder"`
}

// FolderDeletionPreview describes everything that will move with a real folder.
type FolderDeletionPreview struct {
	RelativePath      string `json:"relativePath"`
	Name              string `json:"name"`
	ManagedAssetCount int64  `json:"managedAssetCount"`
	OtherFileCount    int64  `json:"otherFileCount"`
	DirectoryCount    int64  `json:"directoryCount"`
	TotalBytes        int64  `json:"totalBytes"`
}

// FolderTrashEntry is one whole-directory recovery unit.
type FolderTrashEntry struct {
	ID                string    `json:"id"`
	OriginalPath      string    `json:"originalPath"`
	Name              string    `json:"name"`
	ManagedAssetCount int64     `json:"managedAssetCount"`
	OtherFileCount    int64     `json:"otherFileCount"`
	DirectoryCount    int64     `json:"directoryCount"`
	TotalBytes        int64     `json:"totalBytes"`
	TrashedAt         time.Time `json:"trashedAt"`
}

// AssetMaintenanceResult reports targeted index maintenance without implying a file deletion.
type AssetMaintenanceResult struct {
	AssetID AssetID `json:"assetId"`
	Status  string  `json:"status"`
	Error   string  `json:"error,omitempty"`
}

// EXIFBackfillStatus（补充缺失 EXIF 的进度与结果）定义在 exif_backfill.go：
// 它既是返回值也是运行中可轮询的快照，和 FaceIndexStatus / EmbeddingIndexStatus
// 一样贴着各自的运行逻辑放，而不是堆在类型文件里。

// LibraryEventState is the compact, mutable portion of a library snapshot.
// Events never carry library paths, names, or asset pages.
type LibraryEventState struct {
	State        string     `json:"state"`
	AssetCount   int64      `json:"assetCount"`
	MissingCount int64      `json:"missingCount"`
	TrashCount   int64      `json:"trashCount"`
	Scan         ScanStatus `json:"scan"`
}

type LocalLibraryEvent struct {
	SessionID     string             `json:"sessionId"`
	Kind          string             `json:"kind"`
	State         *LibraryEventState `json:"state,omitempty"`
	AssetID       AssetID            `json:"assetId,omitempty"`
	PreviewStatus string             `json:"previewStatus,omitempty"`
	// FaceModels 只在 kind = face_models_status 时出现：人脸模型安装进度。
	FaceModels *FaceModelsStatus `json:"faceModels,omitempty"`
	// EmbeddingModels 只在 kind = embedding_models_status 时出现：向量模型安装进度。
	EmbeddingModels *EmbeddingModelsStatus `json:"embeddingModels,omitempty"`
	// FaceIndex 只在 kind = face_index_status 时出现：人脸索引（分析）进度。
	FaceIndex *FaceIndexStatus `json:"faceIndex,omitempty"`
	// EmbeddingIndex 只在 kind = embedding_index_status 时出现：语义向量批处理进度。
	EmbeddingIndex *EmbeddingIndexStatus `json:"embeddingIndex,omitempty"`
}
