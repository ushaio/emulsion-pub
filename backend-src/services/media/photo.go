package media

import (
	"encoding/json"
	"errors"
	"fmt"
	"mo-gallery-desktop/services/core"
	"net/url"
	"strings"
	"time"
)

type PhotoService struct{ proxy *core.ProxyClient }

func NewPhotoService(proxy *core.ProxyClient) *PhotoService {
	return &PhotoService{proxy: proxy}
}

type PhotoDTO struct {
	ID                  string     `json:"id"`
	Title               string     `json:"title"`
	URL                 string     `json:"url"`
	ThumbnailURL        *string    `json:"thumbnailUrl,omitempty"`
	OriginFlag          string     `json:"originFlag"`
	StorageProvider     string     `json:"storageProvider"`
	StorageRuntime      string     `json:"storageRuntime"`
	StoragePluginID     *string    `json:"storagePluginId,omitempty"`
	StorageSourceID     *string    `json:"storageSourceId,omitempty"`
	Path                *string    `json:"path,omitempty"`
	ThumbPath           *string    `json:"thumbPath,omitempty"`
	StorageURLType      string     `json:"storageUrlType"`
	StorageURLExpiresAt *time.Time `json:"storageUrlExpiresAt,omitempty"`
	Width               int        `json:"width"`
	Height              int        `json:"height"`
	Size                *int64     `json:"size,omitempty"`
	IsFeatured          bool       `json:"isFeatured"`
	ShowFlag            bool       `json:"showFlag"`
	Rating              int        `json:"rating"`
	ColorLabel          string     `json:"colorLabel"`
	DominantColors      []string   `json:"dominantColors,omitempty"`
	FileHash            *string    `json:"fileHash,omitempty"`
	CreatedAt           time.Time  `json:"createdAt"`
	UpdatedAt           time.Time  `json:"updatedAt"`
	CameraID            *string    `json:"cameraId,omitempty"`
	LensID              *string    `json:"lensId,omitempty"`
	Camera              *CameraDTO `json:"camera,omitempty"`
	Lens                *LensDTO   `json:"lens,omitempty"`
	CameraMake          *string    `json:"cameraMake,omitempty"`
	CameraModel         *string    `json:"cameraModel,omitempty"`
	LensModel           *string    `json:"lensModel,omitempty"`
	FocalLength         *string    `json:"focalLength,omitempty"`
	Aperture            *string    `json:"aperture,omitempty"`
	ShutterSpeed        *string    `json:"shutterSpeed,omitempty"`
	ISO                 *int       `json:"iso,omitempty"`
	TakenAt             *time.Time `json:"takenAt,omitempty"`
	Orientation         *int       `json:"orientation,omitempty"`
	Software            *string    `json:"software,omitempty"`
	GPS                 *string    `json:"gps,omitempty"`
	Tags                string     `json:"tags"`
	PhotoType           string     `json:"photoType"`
	FilmRollID          *string    `json:"filmRollId,omitempty"`
	FilmRollName        *string    `json:"filmRollName,omitempty"`
}

type PhotoChangeDTO struct {
	ID              string     `json:"id"`
	Path            *string    `json:"path,omitempty"`
	ThumbPath       *string    `json:"thumbPath,omitempty"`
	StorageSourceID *string    `json:"storageSourceId,omitempty"`
	StoragePluginID *string    `json:"storagePluginId,omitempty"`
	StorageURLType  string     `json:"storageUrlType"`
	UpdatedAt       time.Time  `json:"updatedAt"`
	DeletedAt       *time.Time `json:"deletedAt,omitempty"`
}

type PhotoChangesPage struct {
	Items      []PhotoChangeDTO `json:"items"`
	NextCursor string           `json:"nextCursor"`
	HasMore    bool             `json:"hasMore"`
}

func (p *PhotoDTO) UnmarshalJSON(data []byte) error {
	type photoDTOAlias PhotoDTO
	decoded := struct {
		DominantColors json.RawMessage `json:"dominantColors"`
		*photoDTOAlias
	}{
		photoDTOAlias: (*photoDTOAlias)(p),
	}

	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}

	p.DominantColors = decodePhotoDominantColors(decoded.DominantColors)
	return nil
}

func decodePhotoDominantColors(raw json.RawMessage) []string {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}

	var colors []string
	if err := json.Unmarshal(raw, &colors); err == nil {
		return colors
	}

	var encoded string
	if err := json.Unmarshal(raw, &encoded); err != nil || encoded == "" {
		return nil
	}
	if err := json.Unmarshal([]byte(encoded), &colors); err != nil {
		return nil
	}
	return colors
}

// uniqueNonEmpty 去空白、丢空串、按首次出现去重。「全部」是界面的「不限」哨兵值，不是真实标签名。
func uniqueNonEmpty(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	items := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" || value == "全部" {
			continue
		}
		if _, exists := seen[value]; exists {
			continue
		}
		seen[value] = struct{}{}
		items = append(items, value)
	}
	return items
}

type CameraDTO struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type LensDTO struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type ListPhotosParams struct {
	// Tags 之间是「并且」：多选标签每加一枚都在当前结果上再收窄一次。
	Tags      []string `json:"tags"`
	AlbumID   string   `json:"albumId"`
	CameraID  string   `json:"cameraId"`
	LensID    string   `json:"lensId"`
	Search    string   `json:"search"`
	PhotoType *string  `json:"photoType"`
	Formats   []string `json:"formats"`
	Channel   *string  `json:"channel"`
	Featured  *bool    `json:"featured"`
	ShowFlag  *bool    `json:"showFlag"`
	// ColorLabels 命中任一即可（空=不限）；RatingMin/RatingMax 组合表达评分区间
	// （0/0 = 未评分），单边为 nil 即不设该侧。
	ColorLabels      []string `json:"colorLabels"`
	PaletteColor     string   `json:"paletteColor"`
	PaletteTolerance string   `json:"paletteTolerance"`
	RatingMin        *int     `json:"ratingMin"`
	RatingMax        *int     `json:"ratingMax"`
	SortBy           string   `json:"sortBy"`
	SortOrder        string   `json:"sortOrder"`
	Page             int      `json:"page"`
	PageSize         int      `json:"pageSize"`
	All              bool     `json:"all"`
}

type UpdatePhotoParams struct {
	Title      *string    `json:"title,omitempty"`
	IsFeatured *bool      `json:"isFeatured,omitempty"`
	ShowFlag   *bool      `json:"showFlag,omitempty"`
	Rating     *int       `json:"rating,omitempty"`
	ColorLabel *string    `json:"colorLabel,omitempty"`
	TakenAt    *time.Time `json:"takenAt,omitempty"`
	Tags       *string    `json:"tags,omitempty"`
}

type DeletePhotoParams struct {
	DeleteOriginal  bool `json:"deleteOriginal"`
	DeleteThumbnail bool `json:"deleteThumbnail"`
	Force           bool `json:"force"`
}

type BatchDeleteParams struct {
	PhotoIDs        []string `json:"photoIds"`
	DeleteOriginal  bool     `json:"deleteOriginal"`
	DeleteThumbnail bool     `json:"deleteThumbnail"`
	Force           bool     `json:"force"`
}

type BatchResult struct {
	Success int      `json:"success"`
	Failed  int      `json:"failed"`
	Errors  []string `json:"errors,omitempty"`
}

// MoveMetadataItem carries the new storage path/thumbPath for a desktop-plugin photo.
// The desktop process owns the object move; this updates the metadata record.
type MoveMetadataItem struct {
	ID        string `json:"id"`
	Path      string `json:"path"`
	ThumbPath string `json:"thumbPath"`
}

func (s *PhotoService) checkReady() error {
	if s.proxy == nil || !s.proxy.IsReady() {
		return errors.New("未连接到服务器")
	}
	return nil
}

func (s *PhotoService) List(params ListPhotosParams) (*core.PaginatedResponse[PhotoDTO], error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}

	q := url.Values{}
	if tags := uniqueNonEmpty(params.Tags); len(tags) > 0 {
		// 逗号分隔而不是重复参数：Hono 侧两种都认，逗号在 url.Values 上更省事。
		// 标签名里带逗号的情形在这个后端本来就不成立 —— 照片 DTO 自己也用逗号拼接标签。
		q.Set("tags", strings.Join(tags, ","))
	}
	if params.AlbumID != "" {
		q.Set("albumId", params.AlbumID)
	}
	if params.Search != "" {
		q.Set("search", params.Search)
	}
	if params.PhotoType != nil && (*params.PhotoType == "digital" || *params.PhotoType == "film") {
		q.Set("photoType", *params.PhotoType)
	}
	if len(params.Formats) > 0 {
		q.Set("formats", strings.Join(params.Formats, ","))
	}
	if params.Featured != nil {
		q.Set("featured", fmt.Sprintf("%t", *params.Featured))
	}
	if labels := uniqueNonEmpty(params.ColorLabels); len(labels) > 0 {
		q.Set("colorLabels", strings.Join(labels, ","))
	}
	if params.RatingMin != nil {
		q.Set("ratingMin", fmt.Sprintf("%d", *params.RatingMin))
	}
	if params.PaletteColor != "" {
		q.Set("paletteColor", params.PaletteColor)
		q.Set("paletteTolerance", params.PaletteTolerance)
	}
	if params.RatingMax != nil {
		q.Set("ratingMax", fmt.Sprintf("%d", *params.RatingMax))
	}
	// 排序必须真正送到服务端：/admin/photos 默认按 createdAt 排，客户端不传就等于
	// 排序菜单点了没反应（此前正是如此）。只认服务端支持的两种取值。
	if params.SortBy == "takenAt" || params.SortBy == "createdAt" {
		q.Set("sortBy", params.SortBy)
	}
	if params.SortOrder == "asc" || params.SortOrder == "desc" {
		q.Set("sortOrder", params.SortOrder)
	}
	if params.All {
		q.Set("all", "true")
		var photos []PhotoDTO
		if err := s.proxy.GET("/admin/photos?"+q.Encode(), &photos); err != nil {
			return nil, err
		}
		return &core.PaginatedResponse[PhotoDTO]{Data: photos}, nil
	}

	if params.Page <= 0 {
		params.Page = 1
	}
	if params.PageSize <= 0 {
		params.PageSize = 50
	}
	q.Set("page", fmt.Sprintf("%d", params.Page))
	q.Set("pageSize", fmt.Sprintf("%d", params.PageSize))

	var photos []PhotoDTO
	var meta core.PaginationMeta
	if err := s.proxy.GETWithMeta("/admin/photos?"+q.Encode(), &photos, &meta); err != nil {
		return nil, err
	}
	return &core.PaginatedResponse[PhotoDTO]{Data: photos, Meta: meta}, nil
}

func (s *PhotoService) ListAll() ([]PhotoDTO, error) {
	result, err := s.List(ListPhotosParams{All: true})
	if err != nil {
		return nil, err
	}
	return result.Data, nil
}

func (s *PhotoService) Changes(cursor string, limit int) (*PhotoChangesPage, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	q := url.Values{}
	q.Set("limit", fmt.Sprintf("%d", limit))
	if cursor != "" {
		q.Set("cursor", cursor)
	}
	var page PhotoChangesPage
	if err := s.proxy.GET("/admin/photos/changes?"+q.Encode(), &page); err != nil {
		return nil, err
	}
	return &page, nil
}

func (s *PhotoService) GetByID(id string) (*PhotoDTO, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	var photo PhotoDTO
	if err := s.proxy.GET("/admin/photos/"+id, &photo); err != nil {
		return nil, err
	}
	return &photo, nil
}

func (s *PhotoService) Update(id string, params UpdatePhotoParams) (*PhotoDTO, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	var photo PhotoDTO
	if err := s.proxy.PATCH("/admin/photos/"+id, params, &photo); err != nil {
		return nil, err
	}
	return &photo, nil
}

func (s *PhotoService) Delete(id string, params DeletePhotoParams) error {
	if err := s.checkReady(); err != nil {
		return err
	}
	q := fmt.Sprintf("?deleteOriginal=%v&deleteThumbnail=%v&force=%v",
		params.DeleteOriginal, params.DeleteThumbnail, params.Force)
	return s.proxy.DELETE("/admin/photos/" + id + q)
}

func (s *PhotoService) ToggleFeatured(id string) (*PhotoDTO, error) {
	photo, err := s.GetByID(id)
	if err != nil {
		return nil, err
	}
	newVal := !photo.IsFeatured
	return s.Update(id, UpdatePhotoParams{IsFeatured: &newVal})
}

func (s *PhotoService) ToggleShowFlag(id string) (*PhotoDTO, error) {
	photo, err := s.GetByID(id)
	if err != nil {
		return nil, err
	}
	newVal := !photo.ShowFlag
	return s.Update(id, UpdatePhotoParams{ShowFlag: &newVal})
}

func (s *PhotoService) BatchDelete(params BatchDeleteParams) (*BatchResult, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	var result BatchResult
	if err := s.proxy.POST("/admin/photos/batch-delete", params, &result); err != nil {
		return nil, err
	}
	return &result, nil
}

func (s *PhotoService) BatchUpdateShowFlag(photoIDs []string, showFlag bool) (*BatchResult, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	var result BatchResult
	if err := s.proxy.POST("/admin/photos/batch-update-show-flag",
		map[string]interface{}{"photoIds": photoIDs, "showFlag": showFlag}, &result); err != nil {
		return nil, err
	}
	return &result, nil
}

// MoveMetadata persists new storage path/thumbPath for desktop-plugin photos.
// The object move is performed by the desktop process before calling this.
func (s *PhotoService) MoveMetadata(moves []MoveMetadataItem) (*BatchResult, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	var result BatchResult
	if err := s.proxy.POST("/admin/photos/move-metadata",
		map[string]interface{}{"moves": moves}, &result); err != nil {
		return nil, err
	}
	return &result, nil
}

func (s *PhotoService) GetTags() ([]string, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	var tags []string
	if err := s.proxy.GET("/tags", &tags); err != nil {
		return nil, err
	}
	return tags, nil
}

func (s *PhotoService) GetCameras() ([]CameraDTO, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	var cameras []CameraDTO
	if err := s.proxy.GET("/cameras", &cameras); err != nil {
		return nil, err
	}
	return cameras, nil
}

func (s *PhotoService) GetLenses() ([]LensDTO, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	var lenses []LensDTO
	if err := s.proxy.GET("/lenses", &lenses); err != nil {
		return nil, err
	}
	return lenses, nil
}
