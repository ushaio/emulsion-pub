package ops

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

// RFC 7636 附录 B 的官方测试向量：挑战值算错，X（以及任何符合规范的平台）都会
// 在换 token 那一步返回 invalid_grant，而错误信息只说"验证失败"，极难反查。
func TestPKCEChallengeMatchesRFC7636(t *testing.T) {
	verifier := "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
	want := "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
	if got := pkceChallenge(verifier); got != want {
		t.Fatalf("pkceChallenge = %q, want %q", got, want)
	}
}

func TestHTMLTitle(t *testing.T) {
	cases := []struct {
		body string
		want string
	}{
		{`<html><head><title>  Mark   on X </title></head></html>`, "Mark on X"},
		{`<TITLE>A &amp; B</TITLE>`, "A & B"},
		{`<html></html>`, ""},
	}
	for index, testCase := range cases {
		if got := htmlTitle([]byte(testCase.body)); got != testCase.want {
			t.Fatalf("case %d: htmlTitle = %q, want %q", index, got, testCase.want)
		}
	}
}

func TestBeginAuthRejectsPlatformsWithoutClientFlow(t *testing.T) {
	service := &OpsAccountService{credentials: map[string]OpsAccountCredential{}}

	if _, err := service.BeginAuth("weibo", "client-id"); err == nil {
		t.Fatal("微博这类需要服务端密钥的平台不该允许在客户端发起授权")
	}
	if _, err := service.BeginAuth("x", "  "); err == nil {
		t.Fatal("缺少 Client ID 时应当报错，而不是带着空 client_id 去开浏览器")
	}
}

// 回调里的 state 与发起时不一致必须直接判失败：否则任何人构造一个 GET
// 就能把别人的授权码塞进正在等待的会话里。
func TestCallbackRejectsMismatchedState(t *testing.T) {
	service := &OpsAccountService{credentials: map[string]OpsAccountCredential{}}
	start, err := service.BeginAuth("x", "test-client")
	if err != nil {
		t.Skipf("回环端口不可用，跳过: %v", err)
	}

	response, err := http.Get(fmt.Sprintf("http://127.0.0.1:8787/callback?code=abc&state=%s", "wrong-state"))
	if err != nil {
		t.Fatalf("回调请求失败: %v", err)
	}
	defer response.Body.Close()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		status := service.GetAuthStatus(start.State)
		if status.Status == "failed" {
			if !strings.Contains(status.Message, "state") {
				t.Fatalf("失败原因应提到 state，实际是 %q", status.Message)
			}
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("state 不一致时状态没有变成 failed")
}
