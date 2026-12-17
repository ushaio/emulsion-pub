package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"

	"mo-gallery-desktop/services/core"
	"mo-gallery-desktop/services/official"
)

//go:embed runtime/wechat/worker.py
var wechatPythonSource string

func wechatPythonBinary() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	arch := runtime.GOARCH
	if arch == "amd64" {
		arch = "x64"
	}
	dir := filepath.Join(filepath.Dir(exe), "wechat-python", runtime.GOOS+"-"+arch, "3.13.12")
	if runtime.GOOS == "windows" {
		return filepath.Join(dir, "python.exe"), nil
	}
	return filepath.Join(dir, "bin", "python3.13"), nil
}

type wechatPythonMessage struct {
	Action  string
	State   string
	Message string
	Result  json.RawMessage
}

func callWechatPython(ctx context.Context, params map[string]string, result any, handle func(wechatPythonMessage) (any, error)) error {
	binary, err := wechatPythonBinary()
	if err != nil {
		return err
	}
	procCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(procCtx, binary, "-I", "-S", "-X", "utf8", "-c", wechatPythonSource)
	cmd.SysProcAttr = agentCommandSysProcAttr()
	return runWechatPython(ctx, cmd, params, result, handle)
}

type wechatStderr struct {
	buffer    bytes.Buffer
	truncated bool
}

func (buffer *wechatStderr) Write(p []byte) (int, error) {
	n := len(p)
	remaining := max(0, 8192-buffer.buffer.Len())
	buffer.buffer.Write(p[:min(n, remaining)])
	buffer.truncated = buffer.truncated || n > remaining
	return n, nil
}

func runWechatPython(ctx context.Context, cmd *exec.Cmd, params map[string]string, result any, handle func(wechatPythonMessage) (any, error)) (resultErr error) {
	start := time.Now()
	phase := "start"
	var stderr wechatStderr
	cmd.Stderr = &stderr
	core.LogWeChat(ctx, "python.start", map[string]any{"mode": params["mode"]})
	defer func() {
		fields := map[string]any{"mode": params["mode"], "phase": phase, "durationMs": time.Since(start).Milliseconds(), "error": resultErr, "stderr": stderr.buffer.String(), "stderrTruncated": stderr.truncated}
		if cmd.ProcessState != nil {
			fields["exitCode"] = cmd.ProcessState.ExitCode()
		}
		if ctx.Err() != nil {
			fields["cancellation"] = ctx.Err()
		}
		core.LogWeChat(ctx, "python.end", fields)
	}()
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("公众号 Python 无法启动：%w", err)
	}
	completed := false
	defer func() {
		in.Close()
		if !completed {
			_ = cmd.Process.Kill()
		}
		waitErr := cmd.Wait()
		if resultErr == nil && waitErr != nil {
			resultErr = fmt.Errorf("公众号 Python 执行失败：%w", waitErr)
		}
	}()
	write := json.NewEncoder(in)
	read := json.NewDecoder(out)
	if err := write.Encode(params); err != nil {
		return err
	}
	for {
		phase = "read"
		var msg wechatPythonMessage
		if err := read.Decode(&msg); err != nil {
			completed = errors.Is(err, io.EOF)
			return fmt.Errorf("公众号 Python 通信中断：%w", err)
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		switch msg.Action {
		case "done":
			phase, completed = "done", true
			return json.Unmarshal(msg.Result, result)
		case "error":
			phase, completed = "error", true
			return errors.New(msg.Message)
		}
		phase = msg.Action
		if handle == nil {
			return errors.New("公众号 Python 返回了意外的操作")
		}
		response, err := handle(msg)
		if err != nil {
			return err
		}
		phase = "write"
		if err := write.Encode(response); err != nil {
			return err
		}
	}
}

func (c *wechatWebController) pythonAccountClient(accountID, expected string) *official.WeChatWebClient {
	client := c.client.WithAccountRequest(func(req *http.Request) (*http.Response, error) {
		return wechatAccountRequest(accountID, req)
	})
	return client.WithHomeParser(func(ctx context.Context, page string) (official.WeChatWebSession, error) {
		var session official.WeChatWebSession
		err := callWechatPython(ctx, map[string]string{"mode": "profile", "page": page, "expected": expected}, &session, nil)
		return session, err
	})
}

func (c *wechatWebController) pythonDraftOrPublish(ctx context.Context, accountID string, input wechatWebPublishInput, s *wechatPublishSession) (string, error) {
	expected := c.expectedWechatUser(accountID)
	if expected == "" {
		return "", errors.New("未找到所选公众号的账号身份")
	}
	// 发布流程的账号身份校验：临时想跳过这一步时改成 false 即可，实现保留；
	// 恢复时改回 true。会话/session 仍由 CheckAuth 加载，跳过的只是「当前后台账号
	// 是否等于所选账号」的比对。
	const validateWechatAccountIdentity = true
	client := c.pythonAccountClient(accountID, expected)
	session, err := client.CheckAuth(ctx, official.WeChatWebSession{})
	if err != nil {
		return "", fmt.Errorf("校验公众号登录态失败：%w", err)
	}
	mode := "draft"
	var conn PlatformConn
	if s != nil {
		mode = "publish"
		conn = newElectronPlatformConn(s.key + "/publish-" + s.id)
	}
	progress := func(stage int, state, message, png string) {
		if s != nil && s.setState(stage, state, message, png) {
			c.app.emitWeChatPublish(s)
		}
	}
	draftID := input.AppMsgID
	var qr, result string
	params := map[string]string{"mode": mode, "expected": expected, "current": session.UserName, "draftId": draftID}
	if !validateWechatAccountIdentity {
		params["skipIdentity"] = "1"
	}
	err = callWechatPython(ctx, params, &result, func(msg wechatPythonMessage) (any, error) {
		if msg.Action == "draft" {
			var err error
			draftID, err = createWechatArticleDraft(ctx, client, session, input, func(stage int, message string) {
				if s == nil {
					c.emitDraftProgress(ctx, accountID, stage, message)
				} else {
					progress(wechatStageDraft, wechatPublishDraftCreated, message, "")
				}
			})
			if err == nil && s != nil {
				s.setAppMsgID(draftID)
			}
			return draftID, err
		}
		if s == nil {
			return nil, errors.New("存草稿时收到意外的发表操作")
		}
		switch msg.Action {
		case "ready":
			progress(wechatStageCheck, wechatPublishDraftCreated, "正在连接该公众号的后台", "")
			return nil, wechatWaitPublishPage(ctx, conn, "")
		case "open":
			progress(wechatStageSubmit, wechatPublishDraftCreated, "草稿已保存，正在打开这篇文章的微信草稿", "")
			query := url.Values{"t": {"media/appmsg_edit"}, "action": {"edit"}, "type": {"77"}, "appmsgid": {draftID}, "token": {session.Token}, "lang": {"zh_CN"}}
			if _, err := conn.call(ctx, "Page.navigate", map[string]any{"url": official.WeChatWebBase + "/cgi-bin/appmsg?" + query.Encode()}); err != nil {
				return nil, err
			}
			return nil, wechatWaitPublishPage(ctx, conn, draftID)
		case "start", "confirm", "observe":
			if msg.Action == "start" {
				progress(wechatStageSubmit, wechatPublishDraftCreated, "正在向微信提交发布请求", "")
			}
			probe, err := wechatReadProbe(ctx, conn, draftID, msg.Action, input.GroupSend)
			if err != nil {
				return nil, fmt.Errorf("读取微信发表页面失败，请核对草稿及发表记录：%w", err)
			}
			qr = probe.ConfirmationPNG
			return map[string]any{"official": probe.Official, "clicked": probe.Clicked, "published": probe.Published, "scanned": probe.Scanned, "failure": probe.Failure, "qr": qr != ""}, nil
		case "progress":
			progress(wechatStageConfirm, msg.State, msg.Message, qr)
			return nil, nil
		default:
			return nil, errors.New("未知公众号发表步骤")
		}
	})
	return result, err
}
