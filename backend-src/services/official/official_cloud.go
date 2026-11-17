package official

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const OfficialCloudPrefix = "/__mo-cloud/"

var cloudImageID = regexp.MustCompile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

// Scope binds local asset URLs and queued downloads to one official session.
// It is not accepted by the official API and never contains a bearer token.
func OfficialCloudScope(base, token string) string {
	if token == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(strings.TrimRight(base, "/") + "\x00" + token))
	return hex.EncodeToString(sum[:])
}

type OfficialCloudSession struct{ BaseURL, Token string }
type OfficialCloudClient struct {
	Session OfficialCloudSession
	Current func() OfficialCloudSession
	Client  *http.Client
}
type OfficialCloudImage struct {
	ID           string `json:"id"`
	FileName     string `json:"fileName"`
	Size         int64  `json:"size"`
	RequiresAuth bool   `json:"requiresAuth"`
}

func NewOfficialCloudClient(current func() OfficialCloudSession, scope string) (*OfficialCloudClient, error) {
	session := current()
	if session.Token == "" || scope == "" || OfficialCloudScope(session.BaseURL, session.Token) != scope {
		return nil, errors.New("MO云 会话已变更，请刷新资源库或重新登录")
	}
	base, err := url.Parse(session.BaseURL)
	if err != nil || base.Host == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" || (base.Scheme != "https" && base.Scheme != "http") {
		return nil, errors.New("官方服务器地址无效")
	}
	return &OfficialCloudClient{Session: session, Current: current, Client: &http.Client{
		Timeout:       5 * time.Minute,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

func (c *OfficialCloudClient) StillCurrent() bool {
	s := c.Current()
	return s.BaseURL == c.Session.BaseURL && s.Token == c.Session.Token && s.Token != ""
}

// request constructs the only allowed upstream path; renderer URLs are never used.
func (c *OfficialCloudClient) request(ctx context.Context, method, id, suffix string) (*http.Response, error) {
	if !cloudImageID.MatchString(id) {
		return nil, errors.New("无效的 MO云 文件标识")
	}
	if !c.StillCurrent() {
		return nil, errors.New("MO云 会话已变更")
	}
	target := strings.TrimRight(c.Session.BaseURL, "/") + "/api/cloud/images/" + id + suffix
	req, err := http.NewRequestWithContext(ctx, method, target, nil)
	if err != nil {
		return nil, errors.New("无法创建 MO云 请求")
	}
	req.Header.Set("Authorization", "Bearer "+c.Session.Token)
	SetClientHeader(req)
	resp, err := c.Client.Do(req)
	if err != nil {
		return nil, errors.New("无法连接 MO云 服务器")
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		if resp.StatusCode == 401 {
			return nil, errors.New("官方登录已过期，请重新登录")
		}
		if resp.StatusCode == 403 || resp.StatusCode == 404 {
			return nil, errors.New("文件不存在或无权访问")
		}
		return nil, fmt.Errorf("MO云 请求失败（%d）", resp.StatusCode)
	}
	if !c.StillCurrent() {
		resp.Body.Close()
		return nil, errors.New("MO云 会话已变更")
	}
	return resp, nil
}

func (c *OfficialCloudClient) Image(ctx context.Context, id string) (*OfficialCloudImage, error) {
	resp, err := c.request(ctx, http.MethodGet, id, "")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var body struct {
		Success bool               `json:"success"`
		Data    OfficialCloudImage `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&body); err != nil {
		return nil, errors.New("MO云 文件信息无效")
	}
	if !body.Success || body.Data.ID != id || !body.Data.RequiresAuth {
		return nil, errors.New("请先升级官网的 MO云 文件服务")
	}
	return &body.Data, nil
}

func (c *OfficialCloudClient) Content(ctx context.Context, id string, head bool) (*http.Response, error) {
	method := http.MethodGet
	if head {
		method = http.MethodHead
	}
	return c.request(ctx, method, id, "/content")
}

// Thumbnail fetches the 800px AVIF preview of one cloud image.
//
// 资源库网格只该拉这个：原图是 4096px 的 AVIF（约 11MP），滚动时一屏几十张同时
// 解码，主线程跟不上，手感就是「不跟手」；缩略图约 0.4MP，解码开销差一个数量级。
// 官网没有缩略图的行（改造前的存量图、外部占位图）会 404，调用方按需回落原图。
func (c *OfficialCloudClient) Thumbnail(ctx context.Context, id string, head bool) (*http.Response, error) {
	method := http.MethodGet
	if head {
		method = http.MethodHead
	}
	return c.request(ctx, method, id, "/thumbnail")
}

func NewOfficialCloudAssetHandler(current func() OfficialCloudSession) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		// Wails serves assets in-process. Reject cross-site browser requests if a
		// development host forwards assets to this handler.
		if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" {
			u, err := url.Parse(origin)
			if err != nil || !strings.EqualFold(u.Host, r.Host) {
				w.WriteHeader(http.StatusForbidden)
				return
			}
		}
		parts := strings.Split(strings.TrimPrefix(r.URL.Path, OfficialCloudPrefix), "/")
		if len(parts) != 3 || !cloudImageID.MatchString(parts[1]) {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		// 只认两种下游路径：原图 /content、缩略图 /thumbnail。渲染进程不能借这个
		// 前缀拼出别的官网接口，因此这里用白名单而不是把 parts[2] 直接透传。
		kind := parts[2]
		if kind != "content" && kind != "thumbnail" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		client, err := NewOfficialCloudClient(current, parts[0])
		if err != nil {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		fetch := client.Content
		if kind == "thumbnail" {
			fetch = client.Thumbnail
		}
		resp, err := fetch(r.Context(), parts[1], r.Method == http.MethodHead)
		if err != nil {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		defer resp.Body.Close()
		for _, key := range []string{"Content-Type", "Content-Length", "Content-Disposition", "Content-Security-Policy", "Referrer-Policy"} {
			if value := resp.Header.Get(key); value != "" {
				w.Header().Set(key, value)
			}
		}
		w.Header().Set("Accept-Ranges", "none")
		if r.Method != http.MethodHead {
			_, _ = io.Copy(w, &officialSessionReader{Reader: resp.Body, current: client.StillCurrent})
		}
	})
}

type officialSessionReader struct {
	io.Reader
	current func() bool
}

func (r *officialSessionReader) Read(p []byte) (int, error) {
	if !r.current() {
		return 0, errors.New("MO云 会话已变更")
	}
	return r.Reader.Read(p)
}

func (c *OfficialCloudClient) CopyContent(ctx context.Context, id string, target io.Writer, progress func(int64, int64)) error {
	resp, err := c.Content(ctx, id, false)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	var copied int64
	buffer := make([]byte, 64*1024)
	for {
		if !c.StillCurrent() {
			return errors.New("MO云 会话已变更，下载已取消")
		}
		n, readErr := resp.Body.Read(buffer)
		if n > 0 {
			written, writeErr := target.Write(buffer[:n])
			copied += int64(written)
			if writeErr != nil {
				return writeErr
			}
			if written != n {
				return io.ErrShortWrite
			}
			if progress != nil {
				progress(copied, resp.ContentLength)
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return readErr
		}
	}
	if !c.StillCurrent() {
		return errors.New("MO云 会话已变更，下载已取消")
	}
	return nil
}
