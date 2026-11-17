// Package official 是「官网 / MO 云」侧的账号与资源域：站点登录、官方账号鉴权、
// 云端图片下载、微信公众号素材与桌面用量上报。
//
// 依赖方向：official → core。官方侧的错误与 URL 规范化（OfficialAPIError /
// NormalizeOfficialBaseURL / ErrCloudServiceLoginRequired）也由本包提供，
// ops 与 aitools 直接复用，不要各自再写一份。
package official
