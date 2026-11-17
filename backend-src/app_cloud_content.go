package main

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"mo-gallery-desktop/services/content"
	"mo-gallery-desktop/services/core"
	"mo-gallery-desktop/services/media"
	"mo-gallery-desktop/storage_plugins"
)

// ─── Photos ──────────────────────────────────────────

func (a *App) GetPhotos(params media.ListPhotosParams) (*core.PaginatedResponse[media.PhotoDTO], error) {
	return a.Photo.List(params)
}
func (a *App) GetPhoto(id string) (*media.PhotoDTO, error) {
	return a.Photo.GetByID(id)
}
func (a *App) UpdatePhoto(id string, params media.UpdatePhotoParams) (*media.PhotoDTO, error) {
	return a.Photo.Update(id, params)
}
func (a *App) DeletePhoto(id string, params media.DeletePhotoParams) error {
	photo, lookupErr := a.Photo.GetByID(id)
	if lookupErr != nil {
		return lookupErr
	}
	if photo.StorageRuntime == storage_plugins.RuntimeDesktopPlugin {
		if err := a.deleteDesktopPhotoObjects(photo, params); err != nil {
			a.Logger.Error(core.LogCategoryPhoto, "delete_photo_objects_failed", "删除桌面插件照片对象失败", "ID: "+id+", 错误: "+err.Error())
			return err
		}
		// The Web API owns only the metadata for Desktop plugin photos. Object
		// deletion has already been completed through the storage capability.
		params.DeleteOriginal = false
		params.DeleteThumbnail = false
	}
	err := a.Photo.Delete(id, params)
	if err != nil {
		a.Logger.Error(core.LogCategoryPhoto, "delete_photo_failed", "删除照片失败", "ID: "+id+", 错误: "+err.Error())
	} else {
		a.Logger.Info(core.LogCategoryPhoto, "delete_photo", "删除照片", "ID: "+id)
	}
	return err
}
func (a *App) ToggleFeatured(id string) (*media.PhotoDTO, error) {
	return a.Photo.ToggleFeatured(id)
}
func (a *App) ToggleShowFlag(id string) (*media.PhotoDTO, error) {
	return a.Photo.ToggleShowFlag(id)
}
func (a *App) BatchDeletePhotos(params media.BatchDeleteParams) (*media.BatchResult, error) {
	result := &media.BatchResult{}
	webIDs := make([]string, 0, len(params.PhotoIDs))
	for _, id := range params.PhotoIDs {
		photo, err := a.Photo.GetByID(id)
		if err != nil {
			result.Failed++
			result.Errors = append(result.Errors, id+": "+err.Error())
			continue
		}
		if photo.StorageRuntime != storage_plugins.RuntimeDesktopPlugin {
			webIDs = append(webIDs, id)
			continue
		}
		if err := a.DeletePhoto(id, media.DeletePhotoParams{
			DeleteOriginal:  params.DeleteOriginal,
			DeleteThumbnail: params.DeleteThumbnail,
			Force:           params.Force,
		}); err != nil {
			result.Failed++
			result.Errors = append(result.Errors, id+": "+err.Error())
		} else {
			result.Success++
		}
	}
	if len(webIDs) > 0 {
		webResult, err := a.Photo.BatchDelete(media.BatchDeleteParams{
			PhotoIDs: webIDs, DeleteOriginal: params.DeleteOriginal,
			DeleteThumbnail: params.DeleteThumbnail, Force: params.Force,
		})
		if err != nil {
			result.Failed += len(webIDs)
			result.Errors = append(result.Errors, err.Error())
		} else if webResult != nil {
			result.Success += webResult.Success
			result.Failed += webResult.Failed
			result.Errors = append(result.Errors, webResult.Errors...)
		}
	}
	return result, nil
}

func (a *App) deleteDesktopPhotoObjects(photo *media.PhotoDTO, params media.DeletePhotoParams) error {
	if a.StoragePlugins == nil {
		return errors.New("桌面存储插件未初始化")
	}
	if !params.DeleteOriginal && !params.DeleteThumbnail {
		return nil
	}
	if photo.StorageSourceID == nil || strings.TrimSpace(*photo.StorageSourceID) == "" {
		return errors.New("桌面插件照片缺少存储源")
	}
	deleteKey := func(key string) error {
		if strings.TrimSpace(key) == "" {
			return nil
		}
		return a.StoragePlugins.Delete(context.Background(), storage_plugins.DeleteRequest{SourceID: *photo.StorageSourceID, Key: key})
	}
	if params.DeleteOriginal && photo.Path != nil && strings.TrimSpace(*photo.Path) != "" {
		if err := deleteKey(*photo.Path); err != nil {
			return fmt.Errorf("删除原图对象失败: %w", err)
		}
	} else if params.DeleteOriginal {
		return errors.New("桌面插件照片缺少原图对象路径")
	}
	if params.DeleteThumbnail {
		key := ""
		if photo.ThumbPath != nil {
			key = *photo.ThumbPath
		} else if photo.Path != nil {
			key = media.PluginThumbnailObjectKey(*photo.Path)
		}
		if strings.TrimSpace(key) == "" {
			return errors.New("桌面插件照片缺少缩略图对象 key")
		}
		if err := deleteKey(key); err != nil {
			return fmt.Errorf("删除缩略图对象失败: %w", err)
		}
	}
	return nil
}
func (a *App) BatchUpdateShowFlag(photoIDs []string, showFlag bool) (*media.BatchResult, error) {
	return a.Photo.BatchUpdateShowFlag(photoIDs, showFlag)
}

func (a *App) GetAllPhotos() ([]media.PhotoDTO, error) {
	return a.Photo.ListAll()
}
func (a *App) GetTags() ([]string, error) {
	return a.Photo.GetTags()
}
func (a *App) GetCameras() ([]media.CameraDTO, error) {
	return a.Photo.GetCameras()
}
func (a *App) GetLenses() ([]media.LensDTO, error) {
	return a.Photo.GetLenses()
}

// ─── Albums ──────────────────────────────────────────

func (a *App) GetAlbums() ([]media.AlbumDTO, error)        { return a.Album.List() }
func (a *App) GetAlbum(id string) (*media.AlbumDTO, error) { return a.Album.GetByID(id) }
func (a *App) CreateAlbum(params media.CreateAlbumParams) (*media.AlbumDTO, error) {
	return a.Album.Create(params)
}
func (a *App) UpdateAlbum(id string, params media.UpdateAlbumParams) (*media.AlbumDTO, error) {
	return a.Album.Update(id, params)
}
func (a *App) DeleteAlbum(id string) error { return a.Album.Delete(id) }
func (a *App) AddPhotosToAlbum(id string, photoIDs []string) (*media.AlbumDTO, error) {
	return a.Album.AddPhotos(id, photoIDs)
}
func (a *App) RemovePhotoFromAlbum(albumID, photoID string) (*media.AlbumDTO, error) {
	return a.Album.RemovePhoto(albumID, photoID)
}
func (a *App) SetAlbumCover(albumID, photoID string) (*media.AlbumDTO, error) {
	return a.Album.SetCover(albumID, photoID)
}

// ─── Stories ─────────────────────────────────────────

func (a *App) GetStories() ([]content.StoryDTO, error)       { return a.Story.List() }
func (a *App) GetStory(id string) (*content.StoryDTO, error) { return a.Story.GetByID(id) }
func (a *App) CreateStory(params content.CreateStoryParams) (*content.StoryDTO, error) {
	result, err := a.Story.Create(params)
	if err != nil {
		a.Logger.Error(core.LogCategoryStory, "create_story_failed", "创建叙事失败", err.Error())
	} else {
		a.Logger.Info(core.LogCategoryStory, "create_story", "创建叙事: "+params.Title, "")
	}
	return result, err
}
func (a *App) UpdateStory(id string, params content.UpdateStoryParams) (*content.StoryDTO, error) {
	result, err := a.Story.Update(id, params)
	if err != nil {
		a.Logger.Error(core.LogCategoryStory, "update_story_failed", "更新叙事失败", "ID: "+id+", 错误: "+err.Error())
	} else {
		a.Logger.Info(core.LogCategoryStory, "update_story", "更新叙事", "ID: "+id)
	}
	return result, err
}
func (a *App) DeleteStory(id string) error {
	err := a.Story.Delete(id)
	if err != nil {
		a.Logger.Error(core.LogCategoryStory, "delete_story_failed", "删除叙事失败", "ID: "+id+", 错误: "+err.Error())
	} else {
		a.Logger.Info(core.LogCategoryStory, "delete_story", "删除叙事", "ID: "+id)
	}
	return err
}
func (a *App) AddStoryPhoto(storyID, photoID string) error {
	return a.Story.AddStoryPhoto(storyID, photoID)
}
func (a *App) RemoveStoryPhoto(storyID, photoID string) error {
	return a.Story.RemoveStoryPhoto(storyID, photoID)
}
func (a *App) ReorderStoryPhotos(storyID string, photoIDs []string) (*content.StoryDTO, error) {
	return a.Story.ReorderPhotos(storyID, photoIDs)
}

// ─── Blogs ───────────────────────────────────────────

func (a *App) GetBlogs() ([]content.BlogDTO, error)        { return a.Blog.List() }
func (a *App) GetBlog(id string) (*content.BlogDTO, error) { return a.Blog.GetByID(id) }
func (a *App) CreateBlog(params content.CreateBlogParams) (*content.BlogDTO, error) {
	result, err := a.Blog.Create(params)
	if err != nil {
		a.Logger.Error(core.LogCategoryBlog, "create_blog_failed", "创建博客失败", err.Error())
	} else {
		a.Logger.Info(core.LogCategoryBlog, "create_blog", "创建博客: "+params.Title, "")
	}
	return result, err
}
func (a *App) UpdateBlog(id string, params content.UpdateBlogParams) (*content.BlogDTO, error) {
	result, err := a.Blog.Update(id, params)
	if err != nil {
		a.Logger.Error(core.LogCategoryBlog, "update_blog_failed", "更新博客失败", "ID: "+id+", 错误: "+err.Error())
	} else {
		a.Logger.Info(core.LogCategoryBlog, "update_blog", "更新博客", "ID: "+id)
	}
	return result, err
}
func (a *App) DeleteBlog(id string) error {
	err := a.Blog.Delete(id)
	if err != nil {
		a.Logger.Error(core.LogCategoryBlog, "delete_blog_failed", "删除博客失败", "ID: "+id+", 错误: "+err.Error())
	} else {
		a.Logger.Info(core.LogCategoryBlog, "delete_blog", "删除博客", "ID: "+id)
	}
	return err
}

// ─── Film Rolls ──────────────────────────────────────

func (a *App) GetFilmRolls() ([]content.FilmRollDTO, error)        { return a.FilmRoll.List() }
func (a *App) GetFilmRoll(id string) (*content.FilmRollDTO, error) { return a.FilmRoll.GetByID(id) }
func (a *App) CreateFilmRoll(params content.CreateFilmRollParams) (*content.FilmRollDTO, error) {
	return a.FilmRoll.Create(params)
}
func (a *App) UpdateFilmRoll(id string, params content.UpdateFilmRollParams) (*content.FilmRollDTO, error) {
	return a.FilmRoll.Update(id, params)
}
func (a *App) DeleteFilmRoll(id string) error { return a.FilmRoll.Delete(id) }
func (a *App) AddPhotosToFilmRoll(id string, photoIDs []string) (*content.FilmRollDTO, error) {
	return a.FilmRoll.AddPhotos(id, photoIDs)
}
func (a *App) RemovePhotoFromFilmRoll(rollID, photoID string) (*content.FilmRollDTO, error) {
	return a.FilmRoll.RemovePhoto(rollID, photoID)
}
func (a *App) ReorderFilmRollFrames(id string) (*content.FilmRollDTO, error) {
	return a.FilmRoll.ReorderFrames(id)
}
func (a *App) SetFilmRollFrameOrder(id string, filmPhotoIDs []string) (*content.FilmRollDTO, error) {
	return a.FilmRoll.SetFrameOrder(id, filmPhotoIDs)
}

// ─── Friends ─────────────────────────────────────────

func (a *App) GetFriends() ([]content.FriendDTO, error) { return a.Friend.List() }
func (a *App) CreateFriend(params content.CreateFriendParams) (*content.FriendDTO, error) {
	return a.Friend.Create(params)
}
func (a *App) UpdateFriend(id string, params content.UpdateFriendParams) (*content.FriendDTO, error) {
	return a.Friend.Update(id, params)
}
func (a *App) DeleteFriend(id string) error { return a.Friend.Delete(id) }
func (a *App) ReorderFriends(items []content.ReorderFriendItem) error {
	return a.Friend.Reorder(items)
}

// FetchURLMetadataResult holds extracted metadata from a website.
//
// Avatar 是历史字段（友链表单用它当站点图标，取 favicon 与 og:image 中先出现的一个）；
// 链接卡需要「封面大图」与「站点图标」两样东西分别排版，所以另外补了 Icon / Image 与
// SiteName 三个字段，Avatar 的行为保持不变，老调用方不受影响。
type FetchURLMetadataResult struct {
	Title       string `json:"title"`
	Description string `json:"description"`
	Avatar      string `json:"avatar"`
	SiteName    string `json:"siteName"`
	Image       string `json:"image"`
	Icon        string `json:"icon"`
}
