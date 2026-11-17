package official

import (
	"encoding/json"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/core"
)

// WeChatWebSessionVault 是**按账号**保存公众号网页会话的保险箱。
//
// 与 WeChatWebSessionStore（单账号、文件 wechat-web-session.json）的区别只有一条：同一台机器上
// 可以同时存在多个公众号账号，每个账号一份会话，键就是运营账号的 ID（与 platformweb 的
// `wechat_mp#<账号ID>` 实例键、OpsPlatformAccount.ID 三处一致）。
//
// 加密口径与单账号版完全相同：每份会话各自 config.EncryptPassword，密文分开存，
// 因此改一个账号不会重写其它账号的密文。
//
// 落盘格式：
//
//	{"v":"2","sessions":{"<账号ID>":"<密文>"}}
//
// 老版本的单账号文件不会被这里自动读取；迁移由 App 层调用 AdoptLegacy 完成（它知道账号表）。
type WeChatWebSessionVault struct {
	mu   sync.Mutex
	path string
}

// NewWeChatWebSessionVault 使用默认配置目录。
func NewWeChatWebSessionVault() *WeChatWebSessionVault {
	return &WeChatWebSessionVault{path: configFile("wechat-web-sessions.json")}
}

// NewWeChatWebSessionVaultAt 供测试指定路径。
func NewWeChatWebSessionVaultAt(path string) *WeChatWebSessionVault {
	return &WeChatWebSessionVault{path: path}
}

type wechatVaultPayload struct {
	V        string            `json:"v"`
	Sessions map[string]string `json:"sessions"`
}

// SaveFor 加密写入某个账号的会话。空会话等价于删除该账号的条目。
func (v *WeChatWebSessionVault) SaveFor(accountID string, session WeChatWebSession) error {
	accountID = trimAccountID(accountID)
	if accountID == "" {
		return nil
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	payload := v.readLocked()
	if !session.Valid() {
		delete(payload.Sessions, accountID)
		return v.writeLocked(payload)
	}
	if session.SavedAt == 0 {
		session.SavedAt = time.Now().UnixMilli()
	}
	raw, err := json.Marshal(session)
	if err != nil {
		return err
	}
	cipher, err := config.EncryptPassword(string(raw))
	if err != nil {
		return err
	}
	payload.Sessions[accountID] = cipher
	return v.writeLocked(payload)
}

// LoadFor 读取某个账号的会话；不存在/损坏返回 ok=false，不报错（界面按未登录处理）。
func (v *WeChatWebSessionVault) LoadFor(accountID string) (WeChatWebSession, bool) {
	accountID = trimAccountID(accountID)
	if accountID == "" {
		return WeChatWebSession{}, false
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	cipher := v.readLocked().Sessions[accountID]
	if cipher == "" {
		return WeChatWebSession{}, false
	}
	plain, err := config.DecryptPassword(cipher)
	if err != nil || plain == "" {
		return WeChatWebSession{}, false
	}
	var session WeChatWebSession
	if json.Unmarshal([]byte(plain), &session) != nil {
		return WeChatWebSession{}, false
	}
	return session, session.Valid()
}

// List 返回所有有效会话（账号ID → 会话）。损坏的条目直接跳过。
func (v *WeChatWebSessionVault) List() map[string]WeChatWebSession {
	v.mu.Lock()
	payload := v.readLocked()
	v.mu.Unlock()
	out := make(map[string]WeChatWebSession, len(payload.Sessions))
	for id, cipher := range payload.Sessions {
		plain, err := config.DecryptPassword(cipher)
		if err != nil || plain == "" {
			continue
		}
		var session WeChatWebSession
		if json.Unmarshal([]byte(plain), &session) != nil || !session.Valid() {
			continue
		}
		out[id] = session
	}
	return out
}

// ClearFor 删除某个账号的会话。
func (v *WeChatWebSessionVault) ClearFor(accountID string) error {
	accountID = trimAccountID(accountID)
	if accountID == "" {
		return nil
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	payload := v.readLocked()
	delete(payload.Sessions, accountID)
	return v.writeLocked(payload)
}

// ClearAll 清空全部会话（退出全部账号时用）。
func (v *WeChatWebSessionVault) ClearAll() error {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.writeLocked(wechatVaultPayload{V: "2", Sessions: map[string]string{}})
}

// AdoptLegacy 把老版本的单账号会话迁移到某个账号键下（一次性）。
// 返回是否真的迁移了。调用方负责保证 accountID 对应的账号记录存在。
func (v *WeChatWebSessionVault) AdoptLegacy(accountID string, legacy *WeChatWebSessionStore) bool {
	if legacy == nil {
		return false
	}
	session, ok := legacy.Load()
	if !ok {
		return false
	}
	if err := v.SaveFor(accountID, session); err != nil {
		return false
	}
	_ = legacy.Clear()
	return true
}

// LegacyStore 已由 NewWeChatWebSessionStore 提供（老版本单账号存储，只用于迁移）。

func (v *WeChatWebSessionVault) readLocked() wechatVaultPayload {
	payload := wechatVaultPayload{V: "2", Sessions: map[string]string{}}
	data, err := core.ReadFile(v.path)
	if err != nil || len(data) == 0 {
		return payload
	}
	var parsed wechatVaultPayload
	if json.Unmarshal(data, &parsed) != nil {
		return payload
	}
	if parsed.Sessions == nil {
		parsed.Sessions = map[string]string{}
	}
	parsed.V = "2"
	return parsed
}

func (v *WeChatWebSessionVault) writeLocked(payload wechatVaultPayload) error {
	if payload.Sessions == nil {
		payload.Sessions = map[string]string{}
	}
	payload.V = "2"
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return core.WriteFile(v.path, data)
}

func trimAccountID(id string) string {
	return strings.TrimSpace(id)
}
