package aitools

import (
	"context"
	"errors"
	"io"
	"mo-gallery-desktop/services/official"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// decisionAnswerBody 是一份成功响应，形状抄自 decision-service 的真实输出：
// 三类问题各一个答案，含概率与等级下标。
const decisionAnswerBody = `{"success":true,"data":{"id":"dec_1","model":"typesafe/jev-latest",` +
	`"answers":{"damaged":{"type":"noul","noul":0.93},` +
	`"category":{"type":"choice","choice":"book","probability":0.96,"confidence":0.96,"probabilities":{"book":0.96,"other":0.04}},` +
	`"severity":{"type":"score","score":1.15,"levels":["无损伤","轻微损伤","严重损伤"],"probabilities":[0.02,0.81,0.17]}},` +
	`"usage":{"input_tokens":512,"output_tokens":64},"degraded":false,"note":null,"cached":false,"provider_error":null}}`

func newDecisionTestInput() DecisionInput {
	return DecisionInput{
		State: map[string]any{"description": "一本书，封面有轻微划痕，内页完整"},
		Questions: map[string]DecisionQuestion{
			"damaged": {Type: "noul", Instructions: "商品本体是否损坏？"},
			"category": {
				Type:         "choice",
				Instructions: "商品属于哪类？",
				Criteria:     map[string]any{"book": "书籍", "other": "其他"},
			},
			"severity": {
				Type:         "score",
				Instructions: "外观损伤程度",
				Criteria:     []string{"无损伤", "轻微损伤", "严重损伤"},
			},
		},
	}
}

func TestDecideForwardsSessionAndParsesAnswers(t *testing.T) {
	var gotPath, gotAuth string
	var gotBody string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		buf := new(strings.Builder)
		_, _ = io.Copy(buf, r.Body)
		gotBody = buf.String()
		_, _ = w.Write([]byte(decisionAnswerBody))
	}))
	defer upstream.Close()

	service := NewOfficialDecisionService(nil)
	result, err := service.Decide(context.Background(),
		official.OfficialCloudSession{BaseURL: upstream.URL, Token: "owner-token"},
		newDecisionTestInput())
	if err != nil {
		t.Fatalf("decide: %v", err)
	}
	if gotPath != "/api/decision" {
		t.Fatalf("path = %q", gotPath)
	}
	if gotAuth != "Bearer owner-token" {
		t.Fatalf("auth = %q", gotAuth)
	}
	// 桌面端刻意不指定 model：留空交给官网解析，请求体里就不该出现这个字段。
	if strings.Contains(gotBody, `"model"`) {
		t.Fatalf("empty model should be omitted, body = %s", gotBody)
	}
	if !strings.Contains(gotBody, `"state"`) || !strings.Contains(gotBody, `"questions"`) {
		t.Fatalf("body missing fields: %s", gotBody)
	}

	if result.ID != "dec_1" || result.Model != "typesafe/jev-latest" {
		t.Fatalf("result = %+v", result)
	}
	if result.Usage.InputTokens != 512 || result.Usage.OutputTokens != 64 {
		t.Fatalf("usage = %+v", result.Usage)
	}
	if result.Degraded || result.Cached {
		t.Fatalf("unexpected flags: %+v", result)
	}
	// 概率必须原样到达调用方：这里改一位，阈值分流就会失真。
	damaged, _ := result.Answers["damaged"].(map[string]any)
	if damaged == nil || damaged["noul"] != 0.93 {
		t.Fatalf("noul answer = %#v", result.Answers["damaged"])
	}
	category, _ := result.Answers["category"].(map[string]any)
	if category == nil || category["choice"] != "book" {
		t.Fatalf("choice answer = %#v", result.Answers["category"])
	}
	severity, _ := result.Answers["severity"].(map[string]any)
	if severity == nil || severity["score"] != 1.15 {
		t.Fatalf("score answer = %#v", result.Answers["severity"])
	}
}

func TestDecideSurfacesDeploymentAndAuthFailures(t *testing.T) {
	cases := []struct {
		name       string
		status     int
		body       string
		wantCode   string
		wantMsgHas string
	}{
		{
			name:   "官网未接入决策服务",
			status: http.StatusServiceUnavailable,
			body: `{"success":false,"code":"DECISION_NOT_CONFIGURED",` +
				`"message":"未配置 DECISION_SERVICE_API_KEY：决策服务未接入本环境"}`,
			wantCode:   "DECISION_NOT_CONFIGURED",
			wantMsgHas: "未接入",
		},
		{
			name:   "上游额度超限",
			status: http.StatusTooManyRequests,
			body: `{"success":false,"code":"DAILY_TOKEN_BUDGET_EXCEEDED",` +
				`"message":"今日决策额度已用完","quota":{"remainingToday":0},"retryAfter":3600}`,
			wantCode:   "DAILY_TOKEN_BUDGET_EXCEEDED",
			wantMsgHas: "额度",
		},
		{
			name:       "上游返回 5xx 且无 message",
			status:     http.StatusBadGateway,
			body:       `{"success":false,"code":"DECISION_UPSTREAM_ERROR"}`,
			wantCode:   "DECISION_UPSTREAM_ERROR",
			wantMsgHas: "HTTP 502",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer upstream.Close()

			service := NewOfficialDecisionService(nil)
			_, err := service.Decide(context.Background(),
				official.OfficialCloudSession{BaseURL: upstream.URL, Token: "owner-token"},
				newDecisionTestInput())
			if err == nil {
				t.Fatal("expected error")
			}
			var officErr *official.OfficialAuthError
			if !errors.As(err, &officErr) {
				t.Fatalf("error type = %T: %v", err, err)
			}
			if officErr.Code != tc.wantCode {
				t.Fatalf("code = %q, want %q", officErr.Code, tc.wantCode)
			}
			if !strings.Contains(officErr.Msg, tc.wantMsgHas) {
				t.Fatalf("message = %q, want contains %q", officErr.Msg, tc.wantMsgHas)
			}
		})
	}
}

func TestDecideRequiresLoginAndQuestions(t *testing.T) {
	service := NewOfficialDecisionService(nil)
	if _, err := service.Decide(context.Background(),
		official.OfficialCloudSession{BaseURL: "http://127.0.0.1:3001", Token: ""},
		newDecisionTestInput()); !errors.Is(err, official.ErrCloudServiceLoginRequired) {
		t.Fatalf("未登录时应返回 official.ErrCloudServiceLoginRequired，实际 %v", err)
	}

	// 空 questions 在本地就拦掉：省一次往返，也免得让上游回一句笼统的 400。
	empty := newDecisionTestInput()
	empty.Questions = nil
	if _, err := service.Decide(context.Background(),
		official.OfficialCloudSession{BaseURL: "http://127.0.0.1:3001", Token: "token"}, empty); err == nil {
		t.Fatal("空 questions 应报错")
	}
}

func TestDecideTreatsUpstream401AsLoginExpired(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"success":false,"code":"AUTH_REQUIRED"}`))
	}))
	defer upstream.Close()

	service := NewOfficialDecisionService(nil)
	_, err := service.Decide(context.Background(),
		official.OfficialCloudSession{BaseURL: upstream.URL, Token: "stale"}, newDecisionTestInput())
	// 官网自己的 401 才代表会话失效；上游 401 已被官网转成 502，不会走到这里。
	// 这条断言守的是「别把服务 Key 配错也当成人要重新登录」。
	if !errors.Is(err, official.ErrOfficialTokenInvalid) {
		t.Fatalf("401 = %v", err)
	}
}
