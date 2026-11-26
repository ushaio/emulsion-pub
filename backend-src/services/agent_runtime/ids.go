package agent_runtime

// 会话 id 的小工具。原先长在 DSH 运行时里，DSH 下线后只剩外部 CLI 与 Mastra 两个
// 调用点，因此抽成一个独立文件，避免再挂在某个具体后端上。

import (
	"crypto/rand"
	"encoding/hex"
)

// randomID 返回一个带前缀的 128 位随机 id（"external-…" / "mastra-…"）。
func randomID(prefix string) (string, error) {
	bytes := make([]byte, 16)
	if _, err := rand.Read(bytes); err != nil {
		return "", err
	}
	return prefix + "-" + hex.EncodeToString(bytes), nil
}
