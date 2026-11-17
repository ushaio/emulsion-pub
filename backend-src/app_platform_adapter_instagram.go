package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"mo-gallery-desktop/services/core"
)

// Instagram：登录态 cookie 是 sessionid（未登录不下发），ds_user_id 是数字用户 ID。
//
// 取账号信息为什么要「页面内 fetch」优先：
//   - Instagram 的 /api/v1/* 对非浏览器请求校验很严（UA / TLS 指纹 / Origin / csrf），
//     从 Go 直接请求 i.instagram.com 大概率被拒（真机验证过：拿不到任何字段，
//     于是账号被建成占位名，点「信息更新」报「未能从页面读取到账号信息」）。
//   - 在页面里 fetch 同源接口，cookie、UA、Origin、csrftoken 全都是真的，通过率最高。
//     这需要 CDP `Runtime.evaluate` 开 awaitPromise（见 app_platform_adapters.go 的 evalExpr）。
//   - 页面内还留两层 DOM 兜底：左栏个人入口（img alt 里带 profile picture）、个人页 og:title。
//
// Go 侧 FetchProfile 保留为兜底（接口能通时更快、不依赖页面状态），用
// `GET /api/v1/accounts/edit/web_form_data/`（当前登录用户，只需要 sessionid + csrftoken）。
func init() {
	platformAdapters["instagram"] = &platformLoginAdapter{
		Slug: "instagram",
		AuthCookie: func(name string) bool {
			return strings.EqualFold(name, "sessionid") || strings.EqualFold(name, "ds_user_id")
		},
		FetchProfile: fetchInstagramProfile,
		ProfileExpr:  instagramProfileExpr,
		LoginHint:    "请用账号密码登录，并按提示完成安全验证",
	}
}

// instagramAppID 是 Instagram Web 端自己的 x-ig-app-id（公开常量，页面请求里都带）。
const instagramAppID = "936619743392459"

// instagramProfileEndpoints 按优先级尝试；用变量便于单测替换成 httptest 地址。
var instagramProfileEndpoints = []string{
	"https://www.instagram.com/api/v1/accounts/edit/web_form_data/",
	"https://i.instagram.com/api/v1/accounts/edit/web_form_data/",
}

// instagramWebProfileEndpoint 按 username 取公开资料（主要用来补头像）；%s 是 url-encoded username。
var instagramWebProfileEndpoint = "https://www.instagram.com/api/v1/users/web_profile_info/?username=%s"

// instagramHTTPClient 默认用 core.HTTPClient；单测里可替换。
var instagramHTTPClient = core.HTTPClient

// instagramCookieHeader 组装接口请求所需的 cookie。sessionid 是登录凭据，
// ds_user_id 指定目标用户，其余用于通过风控。
func instagramCookieHeader(cookies map[string]string) string {
	keys := []string{"sessionid", "ds_user_id", "csrftoken", "mid", "ig_did", "datr", "dpr", "ig_nrcb"}
	var b strings.Builder
	for _, k := range keys {
		if v, ok := cookies[k]; ok && v != "" {
			if b.Len() > 0 {
				b.WriteString("; ")
			}
			b.WriteString(k)
			b.WriteString("=")
			b.WriteString(v)
		}
	}
	return b.String()
}

// fetchInstagramProfile 用 cookie 请求「当前登录用户」接口取用户名/昵称/头像。
// 未登录或全部端点失败返回 ok=false。
//
// 只要求 sessionid 或 ds_user_id 之一：真机上看过只有 ds_user_id 的 profile
// （sessionid 缺失时仍然可能已登录），早退会让整条链路白跑。
func fetchInstagramProfile(ctx context.Context, cookies map[string]string) (platformProfile, bool) {
	hasSession := strings.TrimSpace(cookies["sessionid"]) != ""
	hasUID := strings.TrimSpace(cookies["ds_user_id"]) != ""
	if !hasSession && !hasUID {
		return platformProfile{}, false
	}
	for _, endpoint := range instagramProfileEndpoints {
		p, ok := fetchInstagramProfileAt(ctx, endpoint, cookies)
		if !ok {
			continue
		}
		if p.Avatar == "" {
			if username := instagramUsernameFromID(p.ID); username != "" {
				p.Avatar = fetchInstagramAvatar(ctx, username, cookies)
			}
		}
		return p, true
	}
	return platformProfile{}, false
}

// instagramUsernameFromID 从 `@name` 或 `@name (123)` 里剥出 name。
func instagramUsernameFromID(id string) string {
	s := strings.TrimSpace(id)
	s = strings.TrimPrefix(s, "@")
	if i := strings.IndexByte(s, ' '); i > 0 {
		s = s[:i]
	}
	return strings.TrimSpace(s)
}

// fetchInstagramAvatar 按 username 取高清头像；取不到返回空串（不当作失败）。
func fetchInstagramAvatar(ctx context.Context, username string, cookies map[string]string) string {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		fmt.Sprintf(instagramWebProfileEndpoint, url.QueryEscape(username)), nil)
	if err != nil {
		return ""
	}
	req.Header.Set("X-IG-App-ID", instagramAppID)
	req.Header.Set("Cookie", instagramCookieHeader(cookies))
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36")
	req.Header.Set("Referer", "https://www.instagram.com/")
	req.Header.Set("Accept", "*/*")
	if csrf := strings.TrimSpace(cookies["csrftoken"]); csrf != "" {
		req.Header.Set("X-CSRFToken", csrf)
	}
	resp, err := instagramHTTPClient().Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ""
	}
	var out struct {
		Data struct {
			User struct {
				ProfilePicURL   string `json:"profile_pic_url"`
				ProfilePicURLHD string `json:"profile_pic_url_hd"`
			} `json:"user"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil {
		return ""
	}
	if hd := strings.TrimSpace(out.Data.User.ProfilePicURLHD); hd != "" {
		return hd
	}
	return strings.TrimSpace(out.Data.User.ProfilePicURL)
}

func fetchInstagramProfileAt(ctx context.Context, endpoint string, cookies map[string]string) (platformProfile, bool) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return platformProfile{}, false
	}
	req.Header.Set("X-IG-App-ID", instagramAppID)
	req.Header.Set("Cookie", instagramCookieHeader(cookies))
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36")
	req.Header.Set("Referer", "https://www.instagram.com/")
	req.Header.Set("Accept", "*/*")
	if csrf := strings.TrimSpace(cookies["csrftoken"]); csrf != "" {
		req.Header.Set("X-CSRFToken", csrf)
	}
	resp, err := instagramHTTPClient().Do(req)
	if err != nil {
		return platformProfile{}, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return platformProfile{}, false
	}
	var out struct {
		FormData struct {
			Username      string `json:"username"`
			FullName      string `json:"full_name"`
			ProfilePicURL string `json:"profile_pic_url"`
			ProfilePicHD  string `json:"profile_pic_url_hd"`
			HDPic         struct {
				URL string `json:"url"`
			} `json:"hd_profile_pic_url_info"`
		} `json:"form_data"`
		// /users/{id}/info/ 形状（旧端点，作为兼容保留）。
		User struct {
			PK            int64  `json:"pk"`
			Username      string `json:"username"`
			FullName      string `json:"full_name"`
			ProfilePicURL string `json:"profile_pic_url"`
			HDPic         struct {
				URL string `json:"url"`
			} `json:"hd_profile_pic_url_info"`
		} `json:"user"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil {
		return platformProfile{}, false
	}
	username := strings.TrimSpace(out.FormData.Username)
	fullName := strings.TrimSpace(out.FormData.FullName)
	avatar := strings.TrimSpace(out.FormData.HDPic.URL)
	if avatar == "" {
		avatar = strings.TrimSpace(out.FormData.ProfilePicHD)
	}
	if avatar == "" {
		avatar = strings.TrimSpace(out.FormData.ProfilePicURL)
	}
	pk := int64(0)
	if username == "" {
		username = strings.TrimSpace(out.User.Username)
		fullName = strings.TrimSpace(out.User.FullName)
		avatar = strings.TrimSpace(out.User.HDPic.URL)
		if avatar == "" {
			avatar = strings.TrimSpace(out.User.ProfilePicURL)
		}
		pk = out.User.PK
	}
	if username == "" {
		// 未登录时接口返回 {"message":"login_required"} 或空对象，交给调用方回退到页面取数。
		return platformProfile{}, false
	}
	name := fullName
	if name == "" {
		name = username
	}
	id := "@" + username
	if pk != 0 {
		id = fmt.Sprintf("@%s (%s)", username, strconv.FormatInt(pk, 10))
	}
	return platformProfile{Name: name, Avatar: avatar, ID: id}, true
}

// instagramProfileExpr 是页面内取数（async，需要 awaitPromise）。
//
// 真机实测（2026-11，中文界面、信息流页、窄版侧栏）得到的三条硬约束：
//  1. `edit/web_form_data` 的 `form_data` 里**没有任何头像字段**（21 个表单字段全是姓名/邮箱/生日/简介等），
//     所以头像必须另外取；且该接口有风控，账号被 checkpoint 时会直接 400。
//  2. 信息流页**没有「个人主页」入口**（窄版侧栏只有 首页/Reels/消息/搜索/通知/新帖子/设置），
//     DOM 里所有 `img[alt]` 都是**信息流里别人的**头像（alt 形如「某某的头像」）。
//     ⚠ 所以绝不能凭 `img[alt*="profile picture"]` 之类的宽匹配取头像——那会把别人的头像当成自己的。
//  3. `og:title` / `og:image` 只在**个人主页**才有，信息流页是空的。
//
// 因此取数顺序是「先确定 username，再只取与这个 username 严格对应的头像」：
//  1. `edit/web_form_data` 取 username（可能失败/风控）。
//  2. 有 username 就 `web_profile_info` 取高清头像（正常账号可用）。
//  3. 头像仍空时，只在**个人主页**（og:title 里出现 `(@username)`）才用 og:image。
//  4. 头像仍空时，找 alt 以「username的头像」/「username's profile picture」开头的那个 img
//     —— 必须锚定 username，否则宁可不给头像。
//  5. 名字仍空时才退 DOM：个人主页 og:title 的 `(@username)`。
const instagramProfileExpr = `(async function(){try{
var out={name:'',avatar:'',id:'',user:''};
function csrf(){try{var m=document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);return m?m[1]:'';}catch(e){return '';}}
function H(){return {'x-ig-app-id':'936619743392459','x-csrftoken':csrf()};}
function pack(){return JSON.stringify({name:String(out.name||'').slice(0,48),avatar:out.avatar||'',id:out.id||(out.name?'@'+out.name:'')});}
function pick(f){
  if(!f)return '';
  var hd=f.hd_profile_pic_url_info&&f.hd_profile_pic_url_info.url;
  return hd||f.profile_pic_url_hd||f.profile_pic_url||'';
}
function ogTitle(){try{var m=document.querySelector('meta[property="og:title"]');return m?(m.content||''):'';}catch(e){return '';}}
function ogImage(){try{var m=document.querySelector('meta[property="og:image"]');return m?(m.content||''):'';}catch(e){return '';}}
try{
  var r=await fetch('/api/v1/accounts/edit/web_form_data/',{credentials:'include',headers:H()});
  if(r&&r.ok){var j=await r.json();var f=j&&j.form_data;
    if(f&&f.username){out.user=f.username;out.name=f.full_name||f.username;out.id='@'+f.username;out.avatar=pick(f);}}
}catch(e){}
if(!out.avatar&&out.user){
  try{
    var r2=await fetch('/api/v1/users/web_profile_info/?username='+encodeURIComponent(out.user),{credentials:'include',headers:H()});
    if(r2&&r2.ok){var j2=await r2.json();var u=j2&&j2.data&&j2.data.user;
      if(u){if(!out.name)out.name=u.full_name||u.username;out.avatar=pick(u);}}
  }catch(e){}
}
var t=ogTitle();
if(!out.user&&t){var mt=t.match(/\(@([A-Za-z0-9._]+)\)/);if(mt){out.user=mt[1];out.id='@'+mt[1];if(!out.name)out.name=mt[1];}}
if(!out.avatar&&out.user&&t&&t.indexOf('(@'+out.user+')')>=0){out.avatar=ogImage();}
if(!out.avatar&&out.user){
  try{
    var alts=[out.user+'的头像',out.user+"'s profile picture",out.user+"'s avatar",'@'+out.user];
    var imgs=[].slice.call(document.querySelectorAll('img[alt]'));
    for(var i=0;i<imgs.length;i++){var a=imgs[i].alt||'';for(var k=0;k<alts.length;k++){if(a===alts[k]||a.indexOf(alts[k])===0){out.avatar=imgs[i].src||'';break;}}if(out.avatar)break;}
  }catch(e){}
}
if(!out.name&&t){var m2=t.match(/\(@([A-Za-z0-9._]+)\)/);if(m2){out.name=m2[1];out.id='@'+m2[1];}}
return pack();
}catch(e){return '{}'}})()`
