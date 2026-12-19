package ops

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/core"
)

// 运营账号：内容运营要发布/互动到的**社媒平台账号**，一个平台可以有多个。
//
// 与「设置 · 账户」里的东西不是一回事：那边是站点连接与第三方登录绑定（Linux DO、
// 微信公众号凭据），回答的是「我是谁、能不能用这个站点」；这里是运营的**投放对象
// 清单**，回答的是「我这篇内容要发到哪几个账号去」。两者可以指向同一个公众号，但
// 语义不同——那边管凭据，这边管"有哪几个号要发"。
//
// 只存人可读的元信息，不存任何 token / cookie / AppSecret：真正的授权凭据属于各平台
// 与官网，桌面端拿到手的只有"我绑定过它"这件事。所以 BinMethodOAuth 与 Manual 的差别
// 只在于**这条记录是怎么来的**，不代表桌面端持有登录态。
type OpsPlatformAccount struct {
	ID string `json:"id"`
	// Platform 是平台 slug（见 opsPlatforms），未知平台按原样保存而不是丢弃：
	// 新增一个平台不该要求用户先把旧数据迁一遍。
	Platform    string `json:"platform"`
	DisplayName string `json:"displayName"`
	// CustomName 只用于本客户端展示；留空时使用 DisplayName，不发送到社媒平台。
	CustomName string `json:"customName,omitempty"`
	// Group 是客户端侧的自定义分组（如「品牌号 / 矩阵号」），仅用于组织账号清单，
	// 不发送到社媒平台；留空表示未分组。
	Group string `json:"group,omitempty"`
	// Handle 是平台上的人可读 ID：微信号、小红书号、UID 等。
	Handle     string `json:"handle,omitempty"`
	ProfileURL string `json:"profileUrl,omitempty"`
	// AvatarURL 是登录后从平台抓到的头像地址（用于列表/卡片展示，供后续发布等场景复用）。
	AvatarURL string `json:"avatarUrl,omitempty"`
	// BindMethod: "manual"（手动登记，仅存资料、无登录态）| "login"（应用内登录窗口接入，
	// 本机持有登录态）| "oauth"（走平台授权，凭据在本机加密保存）。
	BindMethod string    `json:"bindMethod"`
	Note       string    `json:"note,omitempty"`
	CreatedAt  time.Time `json:"createdAt"`
	UpdatedAt  time.Time `json:"updatedAt"`

	// Connected / ConnectedAt / RemoteName 是**授权结果**，由服务端写入，前端只读。
	// 与 BindMethod 的区别：手动登记的号也可以「已连接」——连接指的是本机持有可用凭据，
	// 不是「用户当时点了哪个选项」。
	Connected   bool      `json:"connected"`
	ConnectedAt time.Time `json:"connectedAt,omitempty"`
	// RemoteName 是平台上真实的显示名（X 的 name），用来对照用户自己起的清单名。
	RemoteName string `json:"remoteName,omitempty"`
}

const (
	OpsBindMethodManual = "manual"
	OpsBindMethodOAuth  = "oauth"
	// OpsBindMethodLogin：通过应用内登录窗口接入的账号（公众号 / 小红书 / 微博 / B站 …）。
	// 与 manual 的区别是「本机持有该账号的登录态」，可以使用信息更新 / 自动发布等能力；
	// manual 只是手工登记一条资料，不建立登录态。
	OpsBindMethodLogin = "login"
)

// normalizeOpsBindMethod 只接受已知的三种；旧数据/未知值一律按手动登记处理。
func normalizeOpsBindMethod(v string) string {
	switch strings.TrimSpace(v) {
	case OpsBindMethodOAuth:
		return OpsBindMethodOAuth
	case OpsBindMethodLogin:
		return OpsBindMethodLogin
	default:
		return OpsBindMethodManual
	}
}

// opsPlatforms 是界面能认的平台清单。顺序即界面顺序：国内常用在前。
//
// 放在 Go 侧而不是前端常量里，是为了让「校验、默认名、字段占位、后续的发布通道」共用
// 同一份事实；前端只负责显示。每个平台都带它的**接入方式**（AuthKind）与两处占位文案
// （IdHint / UrlHint），因为「账号 ID 填什么」在各平台并不一样：微信号、小红书号、
// 微博 UID、@handle 是四种东西。
//
// AuthKind 三档的含义是「**桌面端此刻能不能真的接通**」，不是「这个平台有没有开放平台」：
//   - pkce：公开客户端 OAuth，客户端自己就能完成——目前只有 X
//   - server：需要一台固定出口 IP / 持有 secret 的服务端换 token（微博、B站、抖音、
//     Meta 系、微信公众号），桌面端只登记身份，接通要等官网那一端
//   - manual：没有可用的发布通道，只能手动登记（小红书、知乎）
//
// 把「有没有开放平台」写死成能力判断会让界面撒谎：开放平台不等于我们能连上它。
var opsPlatforms = []struct {
	Slug     string
	Name     string
	AuthKind string
	AuthHint string
	IdHint   string
	UrlHint  string
}{
	{
		Slug: "wechat_mp", Name: "微信公众号", AuthKind: OpsAuthServer,
		AuthHint: "微信要求调接口的 IP 在后台白名单里，桌面端 IP 不固定，只能在固定 IP 的服务端接入；这里先登记身份",
		IdHint:   "微信号 / 原始 ID", UrlHint: "https://mp.weixin.qq.com/…",
	},
	{
		Slug: "xiaohongshu", Name: "小红书", AuthKind: OpsAuthManual,
		AuthHint: "没有面向第三方的发布接口，手动登记即可",
		IdHint:   "小红书号", UrlHint: "https://www.xiaohongshu.com/user/profile/…",
	},
	{
		Slug: "weibo", Name: "微博", AuthKind: OpsAuthServer,
		AuthHint: "开放平台要用应用密钥在服务端换取令牌，客户端接入需要先把密钥公开，只能由服务端接入",
		IdHint:   "微博 UID", UrlHint: "https://weibo.com/u/…",
	},
	{
		Slug: "bilibili", Name: "哔哩哔哩", AuthKind: OpsAuthServer,
		AuthHint: "开放平台要用应用密钥在服务端换取令牌，只能由服务端接入",
		IdHint:   "B 站 UID", UrlHint: "https://space.bilibili.com/…",
	},
	{
		Slug: "douyin", Name: "抖音", AuthKind: OpsAuthServer,
		AuthHint: "开放平台要用应用密钥在服务端换取令牌，只能由服务端接入",
		IdHint:   "抖音号", UrlHint: "https://www.douyin.com/user/…",
	},
	{
		Slug: "zhihu", Name: "知乎", AuthKind: OpsAuthManual,
		AuthHint: "没有面向第三方的发布接口，手动登记即可",
		IdHint:   "知乎 ID", UrlHint: "https://www.zhihu.com/people/…",
	},
	{
		Slug: "shipinhao", Name: "微信视频号", AuthKind: OpsAuthServer,
		AuthHint: "与公众号同一套服务端凭据，只能在固定 IP 的服务端接入",
		IdHint:   "视频号 ID", UrlHint: "https://channels.weixin.qq.com/…",
	},
	{
		Slug: "instagram", Name: "Instagram", AuthKind: OpsAuthServer,
		AuthHint: "Meta 要求用应用密钥在服务端换取令牌，只能由服务端接入",
		IdHint:   "@handle", UrlHint: "https://instagram.com/…",
	},
	{
		Slug: "threads", Name: "Threads", AuthKind: OpsAuthServer,
		AuthHint: "Meta 要求用应用密钥在服务端换取令牌，只能由服务端接入",
		IdHint:   "@handle", UrlHint: "https://www.threads.net/@…",
	},
	{
		Slug: "x", Name: "X", AuthKind: OpsAuthPkce,
		AuthHint: "OAuth 2.0 + PKCE 公开客户端，可以在本机直接授权，授权后令牌加密保存在这台机器",
		IdHint:   "@handle", UrlHint: "https://x.com/…",
	},
	{
		Slug: "other", Name: "其他平台", AuthKind: OpsAuthManual,
		AuthHint: "手动登记", IdHint: "账号 ID", UrlHint: "https://",
	},
}

// 授权方式三档，见 opsPlatforms 上方说明。
const (
	OpsAuthPkce   = "pkce"
	OpsAuthServer = "server"
	OpsAuthManual = "manual"
)

// OpsPlatformDescriptor 是给界面用的平台元信息。
type OpsPlatformDescriptor struct {
	Slug string `json:"slug"`
	Name string `json:"name"`
	// AuthKind: server_console | oauth | manual，见上方常量。
	AuthKind string `json:"authKind"`
	// AuthHint 是一句人话，说明这个平台怎么接；界面在「授权绑定」不可用时直接引用它，
	// 免得前端再写一份平台知识。
	AuthHint string `json:"authHint"`
	// IdHint / UrlHint 是该平台的字段占位文案。
	IdHint  string `json:"idHint"`
	UrlHint string `json:"urlHint"`
}

type OpsAccountService struct {
	mu       sync.Mutex
	path     string
	accounts []OpsPlatformAccount

	// 凭据单独一个文件、单独一把锁域的字段：`List` 永远不碰它，界面上就没有
	// 拿到令牌的路径。`credentials` 里的 AccessToken / RefreshToken 都是密文。
	credentialsPath string
	credentials     map[string]OpsAccountCredential

	// 进行中的授权会话（本机回环 OAuth），见 ops_account_auth.go。
	authMu       sync.Mutex
	authSessions map[string]*opsAuthSession
}

func NewOpsAccountService() *OpsAccountService {
	dir := config.SettingsDir()
	s := &OpsAccountService{
		path:            filepath.Join(dir, "ops-accounts.json"),
		credentialsPath: filepath.Join(dir, "ops-account-credentials.json"),
		credentials:     make(map[string]OpsAccountCredential, 4),
	}
	_ = s.load()
	s.loadCredentials()
	return s
}

func (s *OpsAccountService) load() error {
	data, err := core.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, core.ErrFileNotFound) {
			return nil
		}
		return err
	}
	// 解码到新切片，避免 omitempty 字段清空后重载时沿用旧元素中的值。
	var accounts []OpsPlatformAccount
	if err := json.Unmarshal(data, &accounts); err != nil {
		return err
	}
	s.accounts = accounts
	return nil
}

func (s *OpsAccountService) save() error {
	data, err := json.MarshalIndent(s.accounts, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	return core.WriteFile(s.path, data)
}

// ListPlatforms 返回平台清单，界面据此渲染选择项与各平台的字段占位。
func (s *OpsAccountService) ListPlatforms() []OpsPlatformDescriptor {
	out := make([]OpsPlatformDescriptor, 0, len(opsPlatforms))
	for _, platform := range opsPlatforms {
		out = append(out, OpsPlatformDescriptor{
			Slug:     platform.Slug,
			Name:     platform.Name,
			AuthKind: platform.AuthKind,
			AuthHint: platform.AuthHint,
			IdHint:   platform.IdHint,
			UrlHint:  platform.UrlHint,
		})
	}
	return out
}

// List 按平台顺序 + 创建时间返回，让同一平台的号挨在一起。
func (s *OpsAccountService) List() []OpsPlatformAccount {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := append([]OpsPlatformAccount{}, s.accounts...)
	order := make(map[string]int, len(opsPlatforms))
	for i, platform := range opsPlatforms {
		order[platform.Slug] = i
	}
	sort.SliceStable(out, func(i, j int) bool {
		left, lok := order[out[i].Platform]
		right, rok := order[out[j].Platform]
		// 未知平台排在已知平台之后，但彼此之间仍按创建时间排。
		if lok != rok {
			return lok
		}
		if lok && left != right {
			return left < right
		}
		return out[i].CreatedAt.Before(out[j].CreatedAt)
	})
	return out
}

// Save 是 upsert：ID 为空时新建，否则覆盖同 ID 的记录。
//
// DisplayName 保留平台名称；CustomName 是独立的本地别名，可清空恢复默认显示。
func (s *OpsAccountService) Save(input OpsPlatformAccount) (*OpsPlatformAccount, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	input.Platform = strings.TrimSpace(input.Platform)
	input.DisplayName = strings.TrimSpace(input.DisplayName)
	input.CustomName = strings.TrimSpace(input.CustomName)
	input.Group = strings.TrimSpace(input.Group)
	input.Handle = strings.TrimSpace(input.Handle)
	input.ProfileURL = strings.TrimSpace(input.ProfileURL)
	input.Note = strings.TrimSpace(input.Note)

	if input.Platform == "" {
		return nil, errors.New("请选择平台")
	}
	if input.DisplayName == "" {
		return nil, errors.New("请填写账号名称")
	}
	input.BindMethod = normalizeOpsBindMethod(input.BindMethod)

	now := time.Now()
	if input.ID == "" {
		input.ID = core.StableFeedID(fmt.Sprintf("%s|%s|%s|%d", input.Platform, input.DisplayName, input.Handle, now.UnixNano()))
		input.CreatedAt = now
		input.UpdatedAt = now
		s.accounts = append(s.accounts, input)
		if err := s.save(); err != nil {
			return nil, err
		}
		saved := input
		return &saved, nil
	}

	for i := range s.accounts {
		if s.accounts[i].ID != input.ID {
			continue
		}
		// 这些字段只有服务端能写：前端提交时一律是零值，覆盖掉就等于把授权结果清空。
		input.CreatedAt = s.accounts[i].CreatedAt
		input.Connected = s.accounts[i].Connected
		input.ConnectedAt = s.accounts[i].ConnectedAt
		input.RemoteName = s.accounts[i].RemoteName
		input.UpdatedAt = now
		s.accounts[i] = input
		if err := s.save(); err != nil {
			return nil, err
		}
		saved := input
		return &saved, nil
	}
	return nil, fmt.Errorf("账号不存在: %s", input.ID)
}

// Create 新建一条账号并保留调用方给定的 ID（用于「登录成功后才真正入库」：ID 与本次登录
// 使用的 WebView2 profile 目录一一对应，保证之后点进该账号能复用同一登录态）。ID 为空则自动生成。
func (s *OpsAccountService) Create(input OpsPlatformAccount) (*OpsPlatformAccount, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	input.Platform = strings.TrimSpace(input.Platform)
	input.DisplayName = strings.TrimSpace(input.DisplayName)
	input.CustomName = strings.TrimSpace(input.CustomName)
	input.Group = strings.TrimSpace(input.Group)
	input.Handle = strings.TrimSpace(input.Handle)
	input.Note = strings.TrimSpace(input.Note)
	if input.Platform == "" {
		return nil, errors.New("请选择平台")
	}
	if input.DisplayName == "" {
		return nil, errors.New("请填写账号名称")
	}
	input.BindMethod = normalizeOpsBindMethod(input.BindMethod)
	now := time.Now()
	if input.ID == "" {
		input.ID = core.StableFeedID(fmt.Sprintf("%s|%s|%s|%d", input.Platform, input.DisplayName, input.Handle, now.UnixNano()))
	}
	input.CreatedAt = now
	input.UpdatedAt = now
	s.accounts = append(s.accounts, input)
	if err := s.save(); err != nil {
		return nil, err
	}
	saved := input
	return &saved, nil
}

// getAccount 返回一条账号的副本。调用方不得持有 s.mu（它自己会加锁）。
func (s *OpsAccountService) getAccount(id string) (*OpsPlatformAccount, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.accounts {
		if s.accounts[i].ID == id {
			copied := s.accounts[i]
			return &copied, nil
		}
	}
	return nil, fmt.Errorf("账号不存在: %s", id)
}

// Delete 删除一条账号记录。**幂等**：记录本来就不存在时也返回 nil。
//
// 为什么：登录误建 / 自动创建留下的占位账号，可能在别处已被清理，但界面列表还残留一条
// （前端状态没来得及刷新）。用户点「删除 / 退出」时若因「账号不存在」报错，这条残留就
// 永远删不掉。删除不存在的记录本就应该安全成功，让调用方把残留条目从列表里一并清掉。
func (s *OpsAccountService) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	removed := false
	for i := range s.accounts {
		if s.accounts[i].ID == id {
			s.accounts = append(s.accounts[:i], s.accounts[i+1:]...)
			removed = true
			break
		}
	}
	// 删账号就是撤销本机持有：令牌一并清掉，否则凭据会留在一个没有主的文件里。
	delete(s.credentials, id)
	_ = s.saveCredentialsLocked()
	if !removed {
		return nil
	}
	return s.save()
}
