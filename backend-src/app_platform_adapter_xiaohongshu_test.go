package main

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
)

// 小红书「我的信息」接口返回里，ID 必须取小红书号(redId)，而不是位置路径。
func TestParseXhsProfile_PrefersRedId(t *testing.T) {
	raw := []byte(`{"success":true,"data":{
		"userId":"5f1a2b3c4d5e6f7a8b9c0d1e",
		"redId":"9527001",
		"userName":"一杯咖啡",
		"userImage":"https://sns-avatar.xhscdn.com/abc.jpg",
		"fansCount":12
	}}`)
	got, ok := parseXhsProfile(raw)
	if !ok {
		t.Fatal("应解析成功")
	}
	if got.Name != "一杯咖啡" {
		t.Fatalf("昵称不对: %q", got.Name)
	}
	if got.ID != "9527001" {
		t.Fatalf("ID 应取小红书号(redId)，实际 %q", got.ID)
	}
	if got.Avatar != "https://sns-avatar.xhscdn.com/abc.jpg" {
		t.Fatalf("头像不对: %q", got.Avatar)
	}
}

// 没有小红书号时退回内部 userId，且字段名兼容 snake_case。
func TestParseXhsProfile_FallsBackToUserId(t *testing.T) {
	raw := []byte(`{"success":true,"data":{"user_id":"5f1a2b3c4d5e","nickname":"昵称","images":""}}`)
	got, ok := parseXhsProfile(raw)
	if !ok {
		t.Fatal("应解析成功")
	}
	if got.ID != "5f1a2b3c4d5e" {
		t.Fatalf("应退回 userId，实际 %q", got.ID)
	}
}

// 数字型 redId 不能掉精度 / 带小数点。
func TestParseXhsProfile_NumericRedId(t *testing.T) {
	raw := []byte(`{"success":true,"data":{"userId":"x","redId":9527001,"userName":"n"}}`)
	got, ok := parseXhsProfile(raw)
	if !ok {
		t.Fatal("应解析成功")
	}
	if got.ID != "9527001" {
		t.Fatalf("数字型 redId 应原样输出，实际 %q", got.ID)
	}
}

// 失败 / 未登录（success=false 或没有昵称）不能返回伪数据，必须让调用方降级。
func TestParseXhsProfile_RejectsFailureOrNoName(t *testing.T) {
	for _, raw := range []string{
		`{"success":false,"data":{"userId":"x"}}`,
		`{"success":true,"data":{"userId":"x"}}`,
		`not json`,
		`{"success":true,"data":{}}`,
	} {
		if _, ok := parseXhsProfile([]byte(raw)); ok {
			t.Fatalf("不应解析成功: %s", raw)
		}
	}
}

// 小红书配置必须是「只有权威接口」：没有页面表达式，并禁用通用页面兜底
// （否则仍会退回 defaultProfileExpr，把 location.pathname 当成 ID）。
func TestXhsAdapter_HasNoPageFallback(t *testing.T) {
	ad := adapterFor("xiaohongshu")
	if ad.FetchProfileWithConn == nil {
		t.Fatal("小红书应配置 FetchProfileWithConn")
	}
	if !ad.NoPageFallback {
		t.Fatal("小红书应禁用通用页面兜底")
	}
	if ad.expr() != "" {
		t.Fatalf("小红书不应有页面表达式，实际 %q", ad.expr())
	}
}

type xhsProfileStateConn struct {
	profile platformProfile
	calls   int
}

func (c *xhsProfileStateConn) Close() {}
func (c *xhsProfileStateConn) call(context.Context, string, any) (json.RawMessage, error) {
	c.calls++
	return nil, errors.New("首页资料读取不应调用创作页接口")
}
func (c *xhsProfileStateConn) getAllCookies(context.Context) (map[string]string, error) {
	return map[string]string{"web_session": "x"}, nil
}
func (c *xhsProfileStateConn) getAllCookiesAll(context.Context) (map[string]string, error) {
	return map[string]string{"web_session": "x"}, nil
}
func (c *xhsProfileStateConn) evalExpr(_ context.Context, expr string) platformProfile {
	if expr != xhsLoginProfileExpr {
		return platformProfile{}
	}
	return c.profile
}

func TestFetchXhsProfile_PrefersHomepageState(t *testing.T) {
	conn := &xhsProfileStateConn{profile: platformProfile{Name: "官网昵称", ID: "123456", Avatar: "https://example.test/a.jpg"}}
	got, ok := fetchXhsProfile(context.Background(), conn, map[string]string{"web_session": "x"})
	if !ok || got != conn.profile {
		t.Fatalf("应直接读取官网页面用户状态: ok=%v got=%+v", ok, got)
	}
	if conn.calls != 0 {
		t.Fatalf("首页用户状态已有时不应再请求创作页接口: calls=%d", conn.calls)
	}
}
