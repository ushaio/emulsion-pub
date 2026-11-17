package storage_plugins

import "testing"

// 签名策略：未签名只做标志、不禁止使用，只有签名存在却校验失败才拒绝。
// 这条断言是产品决定（2026-10）的守卫：以前 unsigned 在生产构建里是被拒的，
// 只有 developerMode 打开着才放行，装好的插件在正式版里就起不来。
func TestSignatureUsable(t *testing.T) {
	cases := []struct {
		status string
		want   bool
	}{
		{"verified", true},
		{"unsigned", true},
		{"development", true},
		{"", true},
		{"  unsigned  ", true},
		{"invalid", false},
		{"Invalid", false},
	}
	for _, tc := range cases {
		if got := signatureUsable(tc.status); got != tc.want {
			t.Errorf("signatureUsable(%q) = %v, want %v", tc.status, got, tc.want)
		}
	}
}
