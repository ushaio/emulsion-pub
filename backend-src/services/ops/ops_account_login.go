package ops

import "time"

// OpsAccountLoginStatus 是一次「运营账号登录状态检测」的单条结果。
//
// Status 取值：
//   - logged_in  本机该账号的登录态仍有效
//   - logged_out 没有有效登录态
//   - no_login   手动登记 / OAuth 之外的平台，本机不持有网页登录态
//   - unknown    无法判定（如读取分区 cookie 失败）
type OpsAccountLoginStatus struct {
	AccountID string    `json:"accountId"`
	Platform  string    `json:"platform"`
	Status    string    `json:"status"`
	Message   string    `json:"message,omitempty"`
	CheckedAt time.Time `json:"checkedAt"`
}
