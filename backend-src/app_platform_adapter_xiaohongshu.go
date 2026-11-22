package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
)

// 小红书账号资料只走「创作平台我的信息接口」这一个权威来源，不做页面猜测兜底。
//
// 历史问题：账号 ID 曾取自 `location.pathname`，但登录窗口打开的是创作平台
// creator.xiaohongshu.com，登录成功后页面停在 `/new/home`，于是「小红书号」被写成了
// `/new/home`（页面反馈）。
//
// 现方案：借创作页自带的签名函数（_webmsxyw）算 X-s/X-t，由 Go 侧 GET
// `/api/galaxy/user/info`（创作平台「我的信息」）。昵称 / 小红书号(redId) / userId /
// 头像都在这份返回里，与当前停在哪个页面无关；签名算法用平台页面里的现成实现，抗改版。
// 接口失败（页面没加载完 / 签名函数缺失 / 未登录）就如实返回空，由调用方报「未能读取到
// 账号信息」，绝不拿页面路由或选择器猜一个假 ID。

func init() {
	platformAdapters["xiaohongshu"] = &platformLoginAdapter{
		Slug:                 "xiaohongshu",
		FetchProfileWithConn: fetchXhsProfile,
		// 禁用通用页面表达式兜底（那会把 location.pathname 当成 ID）。
		NoPageFallback: true,
		// 登录态检测只用本机 cookie 判断，**不发任何网络请求**（避免惊动小红书风控、影响随后的发布）：
		// web_session 是唯一登录凭据，手动退出后会被清空（行可能还在但值为空，通用判定已忽略空值）。
		AuthCookie: func(name string) bool { return strings.EqualFold(name, "web_session") },
		LoginHint:  "请用手机号验证码或扫码登录",
	}
}

// xhsSelfInfoPath 是创作平台的「我的信息」接口（/api/galaxy/user/info），
// 返回 {success, data:{userName,userId,redId,userImage,...}}。
const xhsSelfInfoPath = "/api/galaxy/user/info"

// fetchXhsProfile 借创作页签名后 GET 「我的信息」，得到昵称 / 小红书号 / 头像。
// 任何一步失败都返回 ok=false（不提供兜底假数据）。
func fetchXhsProfile(ctx context.Context, conn PlatformConn, cookies map[string]string) (platformProfile, bool) {
	if conn == nil || len(cookies) == 0 {
		return platformProfile{}, false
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
