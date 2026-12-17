package core

import (
	"context"
	"encoding/json"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/config"
)

type wechatTraceKey struct{}

type wechatObservation struct {
	value string
	at    time.Time
	count int
}

type wechatTrace struct {
	mu                                       sync.Mutex
	sessionID, accountID, operation, draftID string
	observations                             map[string]wechatObservation
}

var wechatLogMu sync.Mutex
var wechatLogURL = regexp.MustCompile(`https?://[^\s<>"']+`)
var wechatLogSecret = regexp.MustCompile(`(?i)\b(access_token|refresh_token|token|t|ticket|password|secret|slave_sid|slave_user|sessionid|authorization|cookie)["']?\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;&}]+)`)
var wechatLogBearer = regexp.MustCompile(`(?i)Bearer\s+[^\s,"'}]+`)
var wechatLogCookie = regexp.MustCompile(`(?im)(?:set-cookie|cookie)\s*:\s*[^\r\n]+`)
var wechatLogImage = regexp.MustCompile(`(?i)data:image/[^\s"']+`)

func WithWeChatTrace(ctx context.Context, sessionID, accountID, operation string) context.Context {
	return context.WithValue(ctx, wechatTraceKey{}, &wechatTrace{sessionID: sessionID, accountID: accountID, operation: operation, observations: make(map[string]wechatObservation)})
}

func SetWeChatTraceDraft(ctx context.Context, id string) {
	if trace, ok := ctx.Value(wechatTraceKey{}).(*wechatTrace); ok {
		trace.mu.Lock()
		trace.draftID = id
		trace.mu.Unlock()
	}
}

func SetWeChatTraceAccount(ctx context.Context, id string) {
	if trace, ok := ctx.Value(wechatTraceKey{}).(*wechatTrace); ok {
		trace.mu.Lock()
		trace.accountID = id
		trace.mu.Unlock()
	}
}

func WeChatLogText(value string) string {
	value = wechatLogURL.ReplaceAllStringFunc(value, func(raw string) string {
		parsed, err := url.Parse(raw)
		if err != nil {
			return "[url]"
		}
		return parsed.Scheme + "://" + parsed.Host + parsed.Path
	})
	value = wechatLogImage.ReplaceAllString(value, "[image]")
	value = wechatLogCookie.ReplaceAllString(value, "Cookie: [redacted]")
	value = wechatLogBearer.ReplaceAllString(value, "Bearer [redacted]")
	value = wechatLogSecret.ReplaceAllString(value, "$1=[redacted]")
	chars := []rune(value)
	if len(chars) > 1024 {
		value = string(chars[:1024]) + "…"
	}
	return value
}

func wechatSafeFields(fields map[string]any) map[string]any {
	safe := make(map[string]any, len(fields))
	for key, value := range fields {
		switch strings.ToLower(key) {
		case "cookie", "cookies", "set-cookie", "authorization", "token", "access_token", "refresh_token", "ticket", "confirmationpng", "contenthtml", "page", "password", "secret":
			continue
		}
		switch v := value.(type) {
		case string:
			safe[key] = WeChatLogText(v)
		case error:
			safe[key] = WeChatLogText(v.Error())
		case bool, int, int64, float64, nil:
			safe[key] = v
		}
	}
	return safe
}

func LogWeChat(ctx context.Context, event string, fields map[string]any) {
	trace, ok := ctx.Value(wechatTraceKey{}).(*wechatTrace)
	if !ok {
		return
	}
	trace.mu.Lock()
	defer trace.mu.Unlock()
	writeWeChatLog(trace, event, wechatSafeFields(fields))
}

func ObserveWeChat(ctx context.Context, event string, fields map[string]any) {
	trace, ok := ctx.Value(wechatTraceKey{}).(*wechatTrace)
	if !ok {
		return
	}
	safe := wechatSafeFields(fields)
	encoded, _ := json.Marshal(safe)
	trace.mu.Lock()
	defer trace.mu.Unlock()
	previous := trace.observations[event]
	if previous.value == string(encoded) && time.Since(previous.at) < 30*time.Second {
		previous.count++
		trace.observations[event] = previous
		return
	}
	trace.observations[event] = wechatObservation{value: string(encoded), at: time.Now()}
	safe["suppressed"] = previous.count
	writeWeChatLog(trace, event, safe)
}

func writeWeChatLog(trace *wechatTrace, event string, fields map[string]any) {
	fields["time"] = time.Now().Format(time.RFC3339Nano)
	fields["event"] = event
	fields["sessionId"] = trace.sessionID
	fields["accountId"] = trace.accountID
	fields["operation"] = trace.operation
	fields["appMsgId"] = trace.draftID
	data, err := json.Marshal(fields)
	if err != nil {
		return
	}
	wechatLogMu.Lock()
	defer wechatLogMu.Unlock()
	err = os.MkdirAll(config.LogDir(), 0o700)
	if err == nil {
		var file *os.File
		file, err = os.OpenFile(filepath.Join(config.LogDir(), "wechat.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
		if err == nil {
			_, err = file.Write(append(data, '\n'))
			closeErr := file.Close()
			if err == nil {
				err = closeErr
			}
		}
	}
	if err != nil {
		log.Printf("[wechat-log] write failed: %v", err)
	}
}
