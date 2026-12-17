package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
)

// xhsLoginProfileExpr 读取小红书官网（www.xiaohongshu.com）页面已加载的本人用户状态。
// 登录判定和「信息更新」都先读这份页面状态，不为此额外请求资料接口。
const xhsLoginProfileExpr = `(() => {
  if (location.hostname !== 'www.xiaohongshu.com') return '{}';
  const user = window.__INITIAL_STATE__?.user;
  const profile = user?.userInfo?.value;
  if (user?.loggedIn?.value !== true || profile?.guest !== false) return '{}';
  if (typeof profile.userId !== 'string' || !profile.userId.trim() ||
      typeof profile.nickname !== 'string' || !profile.nickname.trim() ||
      typeof profile.redId !== 'string' || !profile.redId.trim()) return '{}';
  return JSON.stringify({
    name: profile.nickname.trim(),
    id: profile.redId.trim(),
    avatar: typeof profile.images === 'string' ? profile.images : ''
  });
})()`

func init() {
	platformAdapters["xiaohongshu"] = &platformLoginAdapter{
		Slug:                 "xiaohongshu",
		LoginProfileExpr:     xhsLoginProfileExpr,
		FetchProfileWithConn: fetchXhsProfile,
		// 禁用通用页面表达式兜底（那会把 location.pathname 当成 ID）。
		NoPageFallback: true,
		AuthCookie:     func(name string) bool { return strings.EqualFold(name, "web_session") },
		LoginHint:      "请用手机号验证码或扫码登录",
	}
}

// xhsSelfInfoPath 是创作平台的「我的信息」接口（/api/galaxy/user/info），
// 返回 {success, data:{userName,userId,redId,userImage,...}}。
const xhsSelfInfoPath = "/api/galaxy/user/info"

// fetchXhsProfile 借创作页签名后 GET 「我的信息」，得到昵称 / 小红书号 / 头像。
// 首页改为 www.xiaohongshu.com 后，先读官网页面已有的用户状态；用户正在创作页时，
// 再沿用原来的页面签名 + 「我的信息」接口。任何一步失败都返回 ok=false（不提供兜底假数据）。
func fetchXhsProfile(ctx context.Context, conn PlatformConn, cookies map[string]string) (platformProfile, bool) {
	if conn == nil || len(cookies) == 0 {
		return platformProfile{}, false
	}
	if p := conn.evalExpr(ctx, xhsLoginProfileExpr); p.Name != "" {
		return p, true
	}
	headers, err := xhsPageSign(ctx, conn, xhsSelfInfoPath, "")
	if err != nil {
		logLW("xhs profile: sign failed: %v", err)
		return platformProfile{}, false
	}
	// 创作平台接口按同源请求处理，Referer 用创作后台首页，比发布页更像正常浏览。
	headers["Referer"] = xhsCreatorOrigin + "/new/home"
	status, data, err := xhsHTTP(ctx, http.MethodGet, xhsCreatorOrigin+xhsSelfInfoPath, nil, cookies, headers)
	if err != nil {
		logLW("xhs profile: request failed: %v", err)
		return platformProfile{}, false
	}
	if status != http.StatusOK {
		logLW("xhs profile: HTTP %d: %s", status, brief(data, 300))
		return platformProfile{}, false
	}
	return parseXhsProfile(data)
}

// parseXhsProfile 解析 /api/galaxy/user/info 的返回。
// 字段名按创作平台历史上出现过的多种写法兜底：
//   - 昵称：userName / nickname / name / nick_name
//   - 小红书号：redId / red_id / redNumber
//   - 内部 userId：userId / user_id / id
//   - 头像：userImage / image / images / avatar / userAvatar / headPhoto
//
// Handle(ID) 优先用「小红书号(redId)」，没有再用内部 userId：前者才是用户认得的账号 ID。
func parseXhsProfile(data []byte) (platformProfile, bool) {
	var out struct {
		Success bool           `json:"success"`
		Data    map[string]any `json:"data"`
	}
	if err := json.Unmarshal(data, &out); err != nil || !out.Success || len(out.Data) == 0 {
		return platformProfile{}, false
	}
	str := func(keys ...string) string {
		for _, k := range keys {
			v, ok := out.Data[k]
			if !ok {
				continue
			}
			switch t := v.(type) {
			case string:
				if strings.TrimSpace(t) != "" {
					return strings.TrimSpace(t)
				}
			case float64:
				// 小红书号 / userId 偶尔以数字返回，避免带小数点的科学计数。
				return strconv.FormatInt(int64(t), 10)
			case json.Number:
				return t.String()
			}
		}
		return ""
	}
	name := str("userName", "nickname", "name", "nick_name", "nickName")
	if name == "" {
		return platformProfile{}, false
	}
	id := str("redId", "red_id", "redNumber")
	if id == "" {
		id = str("userId", "user_id", "id")
	}
	avatar := str("userImage", "image", "images", "avatar", "userAvatar", "headPhoto")
	return platformProfile{Name: name, ID: id, Avatar: avatar}, true
}
