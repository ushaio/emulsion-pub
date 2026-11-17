package editorai

// 持久化输入图片（/ai/input-image/<id>）的回环地址解析。
//
// 背景：PersistInputImages 把 data: 图片存进 editor-ai.db 后，返回的引用是
// http://127.0.0.1:<port>/ai/input-image/<id>——端口是「写入那一刻」本地 HTTP 服务的随机
// 端口。这个 URL 会被原样写进消息 metadata 长期保存，而本地服务每次启动都重新随机分配端口，
// 于是旧会话里的地址在应用重启后必然指向一个已经不存在的端口，复制 / 另存 / 发图给 Agent
// 时就会报 `下载图片失败: ... dial tcp 127.0.0.1:52009: connectex: ... actively refused it`。
//
// 修法：图片字节本身就在本地库里，根本不需要真的走 HTTP。凡是 127.0.0.1/localhost 的
// /ai/input-image/<id> 引用，一律先按 id 直接读本地数据库；读不到再退回真实下载（覆盖测试
// 用 httptest 起的服务、以及与写入端口恰好一致的正常情况）。另在 toMessageDTO 处把 metadata
// 里的老端口改写成当前进程端口，让前端拿到的 URL 始终可用于渲染。

import (
	"errors"
	"fmt"
	"net/url"
	"strings"

	"mo-gallery-desktop/db"
)

// inputImagePathPrefix 是持久化输入图片的固定路由前缀（app.go 的 GET 路由与
// PersistInputImages 拼接时都以此为准）。
const inputImagePathPrefix = "/ai/input-image/"

// isLoopbackHost 判断主机名是否指向本机回环。
func isLoopbackHost(host string) bool {
	switch strings.ToLower(strings.TrimSpace(host)) {
	case "127.0.0.1", "localhost", "::1":
		return true
	}
	return false
}

// inputImageIDFromLoopbackURL 判断 source 是否为本机回环的持久化图片引用，是则返回图片 ID。
// 只认回环主机 + /ai/input-image/<id> 路径，且 ID 部分不能带斜杠（防路径穿越与误判）。
func inputImageIDFromLoopbackURL(source string) (string, bool) {
	parsed, err := url.Parse(strings.TrimSpace(source))
	if err != nil || parsed.Host == "" {
		return "", false
	}
	if !isLoopbackHost(parsed.Hostname()) {
		return "", false
	}
	if !strings.HasPrefix(parsed.Path, inputImagePathPrefix) {
		return "", false
	}
	id := strings.TrimPrefix(parsed.Path, inputImagePathPrefix)
	if id == "" || strings.Contains(id, "/") {
		return "", false
	}
	return id, true
}

// ReadLoopbackInputImage 按 ID 直接读本地库里的持久化图片，绕开已经失效的旧端口。
// 本地库未初始化或查不到时返回错误，由调用方退回真实 HTTP 下载。
func ReadLoopbackInputImage(id string) ([]byte, string, error) {
	if db.AiDB == nil {
		return nil, "", errors.New("本地图片库未初始化")
	}
	return readPersistedInputImage(db.AiDB, id)
}

// rewriteLoopbackInputImageURL 把回环持久化图片引用的端口改写成当前进程端口。
// httpPort <= 0（服务未启动 / 测试）时不改写，返回 changed=false。
func rewriteLoopbackInputImageURL(source string, httpPort int) (string, bool) {
	if httpPort <= 0 {
		return source, false
	}
	id, ok := inputImageIDFromLoopbackURL(source)
	if !ok {
		return source, false
	}
	return fmt.Sprintf("http://127.0.0.1:%d%s%s", httpPort, inputImagePathPrefix, id), true
}

// normalizeMetadataImageURLs 递归改写 metadata（map / slice 嵌套）里所有回环图片地址的端口。
// 生成图片消息的 images 是数组，用户附带图片的消息也是数组，故必须递归下行。
func normalizeMetadataImageURLs(value interface{}, httpPort int) {
	if httpPort <= 0 {
		return
	}
	switch typed := value.(type) {
	case map[string]interface{}:
		for key, item := range typed {
			if text, ok := item.(string); ok {
				if rewritten, changed := rewriteLoopbackInputImageURL(text, httpPort); changed {
					typed[key] = rewritten
					continue
				}
			}
			normalizeMetadataImageURLs(item, httpPort)
		}
	case []interface{}:
		for index, item := range typed {
			if text, ok := item.(string); ok {
				if rewritten, changed := rewriteLoopbackInputImageURL(text, httpPort); changed {
					typed[index] = rewritten
					continue
				}
			}
			normalizeMetadataImageURLs(item, httpPort)
		}
	}
}

// sameMessageImageReference 判断消息 metadata 里存下的图片引用与前端传来的引用是否指向同一张图。
// 端口会被归一化改写，因此字符串可能不等；此时按 /ai/input-image/<id> 的 ID 比较。
func sameMessageImageReference(stored, requested string) bool {
	if stored == requested {
		return true
	}
	storedID, storedOK := inputImageIDFromLoopbackURL(stored)
	requestedID, requestedOK := inputImageIDFromLoopbackURL(requested)
	return storedOK && requestedOK && storedID == requestedID
}
