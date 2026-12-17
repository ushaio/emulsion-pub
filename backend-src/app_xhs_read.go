package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// 小红书创作平台的只读接口：话题联想 / 地点搜索 / 合集列表 / 活动列表 / 已发布笔记。
//
// 这些调用都借用账号自己页面里的签名函数（`xhsPageSign`），HTTP 由 Go 发；
// cookie 不离开本机、不落前端。页面就是该账号的 WebView2 实例，因此登录态、
// 风控头与人工操作完全一致。
//
// 注意：本文件只负责「读」。写入创作页仍由 `app_xhs_fields.go` 在页面里完成，
// 避免接口写入与页面状态不一致。

const (
	xhsTopicsSuggestPath  = "/api/galaxy/v2/creator/recommend/suggest/topics"
	xhsTopicsSearchPath   = "/api/galaxy/v2/creator/servicegw/v2/search/topics"
	xhsPoiSearchPath      = "/web_api/sns/v1/local/poi/creator/search"
	xhsCollectionListPath = "/api/sns/v1/note/collection/pc/list_v2"
	xhsActivityListPath   = "/api/galaxy/v2/creator/activity_center/list?sort=1&type=1&source=3&topic_activity=0"
	xhsPostedNotesPath    = "/api/galaxy/v2/creator/note/user/posted"
)

// xhsTopicOption 是话题联想/搜索结果里给用户看的一项。
type xhsTopicOption struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Link           string `json:"link,omitempty"`
	DiscussNumDesc string `json:"discussNumDesc,omitempty"`
	Hot            bool   `json:"hot,omitempty"`
}

// xhsPoiOption 是地点搜索的一项。
type xhsPoiOption struct {
	PoiID       string `json:"poiId"`
	PoiType     int    `json:"poiType,omitempty"`
	Name        string `json:"name"`
	Subname     string `json:"subname,omitempty"`
	CityName    string `json:"cityName,omitempty"`
	Address     string `json:"address,omitempty"`
	FullAddress string `json:"fullAddress,omitempty"`
}

// xhsCollectionOption 是账号下的一个合集。
type xhsCollectionOption struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Desc    string `json:"desc,omitempty"`
	NoteNum int    `json:"noteNum,omitempty"`
	Type    int    `json:"type,omitempty"`
}

// xhsActivityOption 是官方活动中心的一项。
type xhsActivityOption struct {
	ActivityID     int64            `json:"activityId"`
	ActivityName   string           `json:"activityName"`
	ActivityReward string           `json:"activityReward,omitempty"`
	PictureLink    string           `json:"pictureLink,omitempty"`
	StartTime      int64            `json:"startTime,omitempty"`
	EndTime        int64            `json:"endTime,omitempty"`
	TopicInfos     []xhsTopicOption `json:"topicInfos,omitempty"`
}

// xhsPostedNote 是从创作平台「笔记管理」读回的已发布笔记。
type xhsPostedNote struct {
	ID               string   `json:"id"`
	Title            string   `json:"title"`
	Time             string   `json:"time,omitempty"`
	VisibleTime      int64    `json:"visibleTime,omitempty"`
	ViewCount        int64    `json:"viewCount,omitempty"`
	Likes            int64    `json:"likes,omitempty"`
	CommentsCount    int64    `json:"commentsCount,omitempty"`
	CollectedCount   int64    `json:"collectedCount,omitempty"`
	PermissionMsg    string   `json:"permissionMsg,omitempty"`
	SchedulePostTime int64    `json:"schedulePostTime,omitempty"`
	Images           []string `json:"images,omitempty"`
	XsecToken        string   `json:"xsecToken,omitempty"`
	Link             string   `json:"link,omitempty"`
}

// xhsReadConn 拿到该账号可用的创作页连接；没有实例时按既有策略开一个。
// 只读接口不导航页面，避免用户正在编辑的内容被刷掉。
func xhsReadConn(ctx context.Context, accountId string) (PlatformConn, error) {
	key := "xiaohongshu#" + accountId
	port, _, err := xhsEnsurePortWithOwnership(key)
	if err != nil {
		return nil, err
	}
	conn, _, err := xhsWaitPageConn(ctx, fmt.Sprintf("http://127.0.0.1:%d", port), key)
	if err != nil {
		return nil, err
	}
	return conn, nil
}

// xhsReadJSON 借页面签名发一次只读请求，并解析成 JSON 对象。
func xhsReadJSON(ctx context.Context, conn PlatformConn, origin, method, pathWithQuery, bodyJSON string) (map[string]any, error) {
	cookies, err := conn.getAllCookiesAll(ctx)
	if err != nil {
		return nil, fmt.Errorf("读取小红书 cookie 失败：%w", err)
	}
	status, data, err := xhsSignedRequestAt(ctx, conn, origin, method, pathWithQuery, bodyJSON, cookies)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("小红书接口返回 HTTP %d：%s", status, brief(data, 300))
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fmt.Errorf("小红书接口返回无法解析：%s", brief(data, 300))
	}
	if success, ok := out["success"].(bool); ok && !success {
		message := firstNonEmptyStr(xhsDig(out, "msg"), xhsDig(out, "message"))
		if message == "" {
			message = brief(data, 300)
		}
		return nil, errors.New(message)
	}
	if result, ok := out["result"]; ok {
		if code, isNumber := result.(float64); isNumber && code != 0 {
			return nil, fmt.Errorf("小红书接口返回 result=%v：%s", int(code), brief(data, 300))
		}
	}
	return out, nil
}

// ListXhsTopics 返回话题联想或搜索结果。
// keyword 为空时按标题/正文推荐；非空时按关键词搜索。
func (a *App) ListXhsTopics(accountId, keyword, title, body string) ([]xhsTopicOption, error) {
	accountId = strings.TrimSpace(accountId)
	if accountId == "" {
		return nil, errors.New("缺少小红书账号")
	}
	keyword = strings.TrimSpace(keyword)
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	conn, err := xhsReadConn(ctx, accountId)
	if err != nil {
		return nil, err
	}
	defer conn.Close()

	now := time.Now().UnixMilli()
	if keyword == "" {
		bodyJSON, _ := json.Marshal(map[string]any{
			"title":                  strings.TrimSpace(title),
			"desc":                   strings.TrimSpace(body),
			"file_ids":               []string{},
			"topic_round_start_time": now,
		})
		out, err := xhsReadJSON(ctx, conn, xhsCreatorOrigin, http.MethodPost, xhsTopicsSuggestPath, string(bodyJSON))
		if err != nil {
			return nil, err
		}
		return parseXhsSuggestedTopics(out), nil
	}

	bodyJSON, _ := json.Marshal(map[string]any{
		"keyword":                keyword,
		"topic_round_start_time": now,
		"content":                strings.TrimSpace(strings.TrimSpace(title) + " " + body),
	})
	out, err := xhsReadJSON(ctx, conn, xhsCreatorOrigin, http.MethodPost, xhsTopicsSearchPath, string(bodyJSON))
	if err != nil {
		return nil, err
	}
	return parseXhsSearchedTopics(out), nil
}

func parseXhsSuggestedTopics(out map[string]any) []xhsTopicOption {
	list, _ := xhsDig(out, "data", "topic_dto_list").([]any)
	result := make([]xhsTopicOption, 0, len(list))
	seen := make(map[string]bool, len(list))
	for _, item := range list {
		m, _ := item.(map[string]any)
		topic := xhsTopicOption{
			ID:             firstNonEmptyStr(xhsDig(m, "id")),
			Name:           firstNonEmptyStr(xhsDig(m, "name")),
			Link:           firstNonEmptyStr(xhsDig(m, "link")),
			DiscussNumDesc: firstNonEmptyStr(xhsDig(m, "discuss_num_desc")),
			Hot:            xhsDig(m, "hot_topic") == true,
		}
		if topic.ID == "" || topic.Name == "" || seen[topic.ID] {
			continue
		}
		seen[topic.ID] = true
		result = append(result, topic)
	}
	return result
}

func parseXhsSearchedTopics(out map[string]any) []xhsTopicOption {
	list, _ := xhsDig(out, "data", "topics").([]any)
	result := make([]xhsTopicOption, 0, len(list))
	seen := make(map[string]bool, len(list))
	for _, item := range list {
		row, _ := item.(map[string]any)
		m, _ := xhsDig(row, "topic_info_dto").(map[string]any)
		if m == nil {
			m = row
		}
		topic := xhsTopicOption{
			ID:             firstNonEmptyStr(xhsDig(m, "id")),
			Name:           firstNonEmptyStr(xhsDig(m, "name")),
			Link:           firstNonEmptyStr(xhsDig(m, "link")),
			DiscussNumDesc: firstNonEmptyStr(xhsDig(m, "discuss_num_desc")),
			Hot:            xhsDig(m, "hot_topic") == true,
		}
		if topic.ID == "" || topic.Name == "" || seen[topic.ID] {
			continue
		}
		seen[topic.ID] = true
		result = append(result, topic)
	}
	return result
}

// SearchXhsPoi 按关键词搜索地点。
func (a *App) SearchXhsPoi(accountId, keyword string) ([]xhsPoiOption, error) {
	accountId = strings.TrimSpace(accountId)
	keyword = strings.TrimSpace(keyword)
	if accountId == "" {
		return nil, errors.New("缺少小红书账号")
	}
	if keyword == "" {
		return nil, errors.New("请输入要搜索的地点")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	conn, err := xhsReadConn(ctx, accountId)
	if err != nil {
		return nil, err
	}
	defer conn.Close()

	bodyJSON, _ := json.Marshal(map[string]any{
		"latitude":  0,
		"longitude": 0,
		"keyword":   keyword,
		"page":      1,
		"size":      50,
		"source":    "WEB",
		"type":      3,
	})
	out, err := xhsReadJSON(ctx, conn, xhsEdithOrigin, http.MethodPost, xhsPoiSearchPath, string(bodyJSON))
	if err != nil {
		return nil, err
	}
	list, _ := xhsDig(out, "data", "poi_list").([]any)
	result := make([]xhsPoiOption, 0, len(list))
	for _, item := range list {
		m, _ := item.(map[string]any)
		poi := xhsPoiOption{
			PoiID:       firstNonEmptyStr(xhsDig(m, "poi_id")),
			PoiType:     toInt(xhsDig(m, "poi_type")),
			Name:        firstNonEmptyStr(xhsDig(m, "name")),
			Subname:     firstNonEmptyStr(xhsDig(m, "full_address"), xhsDig(m, "address")),
			CityName:    firstNonEmptyStr(xhsDig(m, "city_name")),
			Address:     firstNonEmptyStr(xhsDig(m, "address")),
			FullAddress: firstNonEmptyStr(xhsDig(m, "full_address")),
		}
		if poi.PoiID == "" || poi.Name == "" {
			continue
		}
		result = append(result, poi)
	}
	return result, nil
}

// ListXhsCollections 返回账号下可加入的普通合集。
func (a *App) ListXhsCollections(accountId string) ([]xhsCollectionOption, error) {
	accountId = strings.TrimSpace(accountId)
	if accountId == "" {
		return nil, errors.New("缺少小红书账号")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	conn, err := xhsReadConn(ctx, accountId)
	if err != nil {
		return nil, err
	}
	defer conn.Close()

	out, err := xhsReadJSON(ctx, conn, xhsEdithOrigin, http.MethodPost, xhsCollectionListPath,
		`{"cursor":"","need_type_list":[0],"target_uid":""}`)
	if err != nil {
		return nil, err
	}
	list, _ := xhsDig(out, "data", "collection_info_list").([]any)
	result := make([]xhsCollectionOption, 0, len(list))
	for _, item := range list {
		m, _ := item.(map[string]any)
		collection := xhsCollectionOption{
			ID:      firstNonEmptyStr(xhsDig(m, "id")),
			Name:    firstNonEmptyStr(xhsDig(m, "name")),
			Desc:    firstNonEmptyStr(xhsDig(m, "desc")),
			NoteNum: toInt(xhsDig(m, "note_num")),
			Type:    toInt(xhsDig(m, "type")),
		}
		if collection.ID == "" || collection.Name == "" {
			continue
		}
		result = append(result, collection)
	}
	return result, nil
}

// ListXhsActivities 返回创作平台活动中心的官方活动。
func (a *App) ListXhsActivities(accountId string) ([]xhsActivityOption, error) {
	accountId = strings.TrimSpace(accountId)
	if accountId == "" {
		return nil, errors.New("缺少小红书账号")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	conn, err := xhsReadConn(ctx, accountId)
	if err != nil {
		return nil, err
	}
	defer conn.Close()

	out, err := xhsReadJSON(ctx, conn, xhsCreatorOrigin, http.MethodGet, xhsActivityListPath, "")
	if err != nil {
		return nil, err
	}
	list, _ := xhsDig(out, "data", "activity_list").([]any)
	result := make([]xhsActivityOption, 0, len(list))
	for _, item := range list {
		m, _ := item.(map[string]any)
		activity := xhsActivityOption{
			ActivityID:     int64(toInt(xhsDig(m, "activity_id"))),
			ActivityName:   firstNonEmptyStr(xhsDig(m, "activity_name")),
			ActivityReward: firstNonEmptyStr(xhsDig(m, "activity_reward")),
			PictureLink:    firstNonEmptyStr(xhsDig(m, "picture_link")),
			StartTime:      int64(toInt64(xhsDig(m, "start_time"))),
			EndTime:        int64(toInt64(xhsDig(m, "end_time"))),
		}
		topics, _ := xhsDig(m, "topic_infos").([]any)
		for _, topicItem := range topics {
			tm, _ := topicItem.(map[string]any)
			topic := xhsTopicOption{
				ID:   firstNonEmptyStr(xhsDig(tm, "id")),
				Name: firstNonEmptyStr(xhsDig(tm, "name")),
				Link: firstNonEmptyStr(xhsDig(tm, "link")),
			}
			if topic.Name != "" {
				activity.TopicInfos = append(activity.TopicInfos, topic)
			}
		}
		if activity.ActivityID == 0 || activity.ActivityName == "" {
			continue
		}
		result = append(result, activity)
	}
	return result, nil
}

// ListXhsPostedNotes 返回账号「笔记管理」里的已发布笔记。
func (a *App) ListXhsPostedNotes(accountId string, page int) ([]xhsPostedNote, error) {
	accountId = strings.TrimSpace(accountId)
	if accountId == "" {
		return nil, errors.New("缺少小红书账号")
	}
	if page < 0 {
		page = 0
	}
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	conn, err := xhsReadConn(ctx, accountId)
	if err != nil {
		return nil, err
	}
	defer conn.Close()

	path := fmt.Sprintf("%s?tab=1&page=%d", xhsPostedNotesPath, page)
	out, err := xhsReadJSON(ctx, conn, xhsCreatorOrigin, http.MethodGet, path, "")
	if err != nil {
		return nil, err
	}
	list, _ := xhsDig(out, "data", "notes").([]any)
	result := make([]xhsPostedNote, 0, len(list))
	for _, item := range list {
		m, _ := item.(map[string]any)
		note := xhsPostedNote{
			ID:               firstNonEmptyStr(xhsDig(m, "id")),
			Title:            firstNonEmptyStr(xhsDig(m, "display_title"), xhsDig(m, "title")),
			Time:             firstNonEmptyStr(xhsDig(m, "time")),
			VisibleTime:      int64(toInt64(xhsDig(m, "visible_time"))),
			ViewCount:        int64(toInt64(xhsDig(m, "view_count"))),
			Likes:            int64(toInt64(xhsDig(m, "likes"))),
			CommentsCount:    int64(toInt64(xhsDig(m, "comments_count"))),
			CollectedCount:   int64(toInt64(xhsDig(m, "collected_count"))),
			PermissionMsg:    firstNonEmptyStr(xhsDig(m, "permission_msg")),
			SchedulePostTime: int64(toInt64(xhsDig(m, "schedule_post_time"))),
			XsecToken:        firstNonEmptyStr(xhsDig(m, "xsec_token")),
		}
		images, _ := xhsDig(m, "images_list").([]any)
		for _, imageItem := range images {
			im, _ := imageItem.(map[string]any)
			if u := firstNonEmptyStr(xhsDig(im, "url")); u != "" {
				note.Images = append(note.Images, u)
			}
		}
		if note.ID != "" {
			note.Link = xhsPostedNoteLink(note.ID, note.XsecToken)
		}
		if note.ID == "" && note.Title == "" {
			continue
		}
		result = append(result, note)
	}
	return result, nil
}

// xhsPostedNoteLink 拼出网页版笔记地址；xsec_token 是平台返回的访问参数，
// 不带它时部分笔记会要求重新登录或提示无权限。
func xhsPostedNoteLink(noteID, token string) string {
	link := "https://www.xiaohongshu.com/explore/" + url.PathEscape(noteID)
	if strings.TrimSpace(token) == "" {
		return link
	}
	return link + "?xsec_token=" + url.QueryEscape(token) + "&xsec_source=pc_creatormng"
}

func toInt64(v any) int64 {
	switch n := v.(type) {
	case float64:
		return int64(n)
	case int64:
		return n
	case int:
		return int64(n)
	case json.Number:
		i, _ := n.Int64()
		return i
	}
	return 0
}
