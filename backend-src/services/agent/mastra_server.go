package agent

// Mastra 常驻服务的生命周期管家。
//
// 为什么是 Go 管而不是 Node 自管：桌面里所有本机子进程都在 Go 侧（随包 Node 的解析、
// 下载与校验、外部 CLI、MCP stdio 桥、/v1 代理端口），再让 Node 自己当 supervisor 就会
// 出现两套「谁负责重启」。Node 进程本身没有能力处理「自己崩了」这类事件，真正的自管
// 需要外部 supervisor，而桌面里那个 supervisor 就是 Go。
//
// 这一层只负责：挑端口、发 token、拉起、探活、崩了重来、退出回收。Agent 循环与工具
// 调用全在 Node 里，这里一行编排都不写。
import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	agent_runtime "mo-gallery-desktop/services/agent_runtime"
)

const (
	// mastraStartupTimeout 覆盖「node 冷启动 + 依赖加载 + MCP 未连接」的最坏情况。
	mastraStartupTimeout = 30 * time.Second
	// mastraHealthTimeout 是探活单次上限：本地回环，正常是毫秒级。
	mastraHealthTimeout = 1500 * time.Millisecond
	// mastraLogTailLines 是保留的诊断行数：够定位启动失败，又不至于吃内存。
	mastraLogTailLines = 200
	// mastraStopTimeout 是退出时等待进程树消失的上限。
	mastraStopTimeout = 5 * time.Second
)

// MastraServer 是一个进程级单例，跨轮次复用。它不持有任何一轮的上下文。
type MastraServer struct {
	root string
	node string
	// nodeEnv 是让 node 按 Node 运行所需的额外环境（应用自带 Electron 时是
	// ELECTRON_RUN_AS_NODE=1）。与 root/node 一样在服务生命周期内固定。
	nodeEnv []string
	logf    func(format string, args ...any)

	mu       sync.Mutex
	cmd      *exec.Cmd
	waitDone chan struct{}
	waitErr  error
	port     int
	token    string
	logs     *lineRing
	stopped  bool
}

// NewMastraServer 构造管家。root 是运行时根目录（含 dist/index.js 与 node_modules），
// node 是随包 Node 可执行文件；logf 为 nil 时退回空实现。
func NewMastraServer(root, node string, logf func(format string, args ...any)) *MastraServer {
	if logf == nil {
		// 这里必须补一个空实现，而不是「调用前判断」：s.logf 的调用点分散在探活、就绪、
		// 停止三处，漏一处就是空指针 panic。生产调用方（AgentRuntimeService.mastraEndpoint）
		// 传的就是 nil —— 之前漏补，服务刚拉起来走到「service ready」那一行就 panic，
		// net/http 只好掐掉这条连接，界面显示「network error」；进程其实已经起来了，
		// 再点一次走的是「复用手短路径」，所以第二次必然成功。
		logf = func(string, ...any) {}
	}
	return &MastraServer{root: root, node: node, logf: logf, logs: newLineRing(mastraLogTailLines)}
}

// SetNodeRuntimeEnv 登记 node 进入 Node 模式所需的环境。必须在第一次 Endpoint 之前
// 设置；运行时重新解析后由 AgentRuntimeService 刷新。
func (s *MastraServer) SetNodeRuntimeEnv(env []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.nodeEnv = append([]string(nil), env...)
}

// Endpoint 返回可用的服务地址与令牌，必要时拉起进程。
//
// 已活着就复用；进程死了就重启；探活失败也重启一次——比起把「上次崩溃留下的半死
// 进程」继续用下去，重来一轮更便宜，也更容易解释。
func (s *MastraServer) Endpoint(ctx context.Context) (agent_runtime.MastraEndpoint, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped {
		return agent_runtime.MastraEndpoint{}, errors.New("Mastra 服务已关闭")
	}
	if s.cmd != nil && s.exitedLocked() {
		s.cmd = nil
	}
	if s.cmd != nil {
		if err := s.probeLocked(); err == nil {
			return s.endpointLocked(), nil
		} else {
			s.logf("mastra: health check failed, restarting: %v", err)
		}
		s.killLocked("健康检查失败")
	}
	return s.startLocked(ctx)
}

// Stop 回收进程树。应用退出时调用；重复调用无副作用。
func (s *MastraServer) Stop() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.stopped = true
	s.killLocked("应用退出")
}

func (s *MastraServer) endpointLocked() agent_runtime.MastraEndpoint {
	return agent_runtime.MastraEndpoint{
		BaseURL: fmt.Sprintf("http://127.0.0.1:%d", s.port),
		Token:   s.token,
	}
}

// exitedLocked 判断子进程是否已经退出；只有 waitDone 关闭后才读 waitErr。
func (s *MastraServer) exitedLocked() bool {
	if s.waitDone == nil {
		return false
	}
	select {
	case <-s.waitDone:
		return true
	default:
		return false
	}
}

func (s *MastraServer) startLocked(ctx context.Context) (agent_runtime.MastraEndpoint, error) {
	root := strings.TrimSpace(s.root)
	if root == "" {
		return agent_runtime.MastraEndpoint{}, errors.New("Mastra 运行时未安装；请重新安装桌面端（开发态先在 runtime/mastra 执行 pnpm install && pnpm build）")
	}
	entry := filepath.Join(root, agent_runtime.MastraRuntimeEntryFile)
	if err := regularFile(entry, "Mastra 服务入口"); err != nil {
		return agent_runtime.MastraEndpoint{}, fmt.Errorf("Mastra 运行时未安装: %v（开发态先执行 pnpm build）", err)
	}
	modules := filepath.Join(root, agent_runtime.MastraRuntimeModulesDir)
	if info, err := os.Stat(modules); err != nil || !info.IsDir() {
		return agent_runtime.MastraEndpoint{}, errors.New("Mastra 运行时缺少依赖树 node_modules；开发态先在 runtime/mastra 执行 pnpm install")
	}
	node := strings.TrimSpace(s.node)
	if node == "" {
		return agent_runtime.MastraEndpoint{}, errors.New("Mastra 运行时缺少 Node 可执行文件；请重新安装桌面端或在设置中安装 Node 运行时")
	}
	if err := regularFile(node, "Mastra Node runtime"); err != nil {
		return agent_runtime.MastraEndpoint{}, err
	}
	port, err := freeLoopbackPort()
	if err != nil {
		return agent_runtime.MastraEndpoint{}, fmt.Errorf("分配 Mastra 服务端口失败: %w", err)
	}
	token, err := randomToken()
	if err != nil {
		return agent_runtime.MastraEndpoint{}, fmt.Errorf("生成 Mastra 访问令牌失败: %w", err)
	}

	// CommandContext 而不是 Command：os/exec 只允许「由 CommandContext 创建的 Cmd」带
	// 自定义 Cancel，而进程树终止正是靠这个 Cancel（Windows 上是 taskkill /T）。
	// 这里给 Background：服务的生死由 Stop 决定，不跟任何一轮的 ctx 走。
	command := exec.CommandContext(context.Background(), node, entry)
	command.Dir = root
	command.Env = append(os.Environ(), s.nodeEnv...)
	command.Env = append(command.Env,
		fmt.Sprintf("EMULSION_MASTRA_PORT=%d", port),
		"EMULSION_MASTRA_TOKEN="+token,
		fmt.Sprintf("EMULSION_MASTRA_PARENT_PID=%d", os.Getpid()),
		"EMULSION_MASTRA_LOG_LEVEL=info",
	)
	agent_runtime.ConfigureChildProcess(command)
	s.logs.reset()
	command.Stdout = s.logs
	command.Stderr = s.logs
	if err := command.Start(); err != nil {
		return agent_runtime.MastraEndpoint{}, fmt.Errorf("启动 Mastra 服务失败: %w", err)
	}

	s.cmd, s.port, s.token = command, port, token
	waitDone := make(chan struct{})
	s.waitDone = waitDone
	go func() {
		s.waitErr = command.Wait()
		close(waitDone)
	}()

	deadline := time.Now().Add(mastraStartupTimeout)
	for {
		if err := s.probeLocked(); err == nil {
			s.logf("mastra: service ready on port %d (pid %d)", port, command.Process.Pid)
			return s.endpointLocked(), nil
		} else if s.exitedLocked() {
			diagnostics := s.logs.tail()
			s.cmd = nil
			return agent_runtime.MastraEndpoint{}, fmt.Errorf("Mastra 服务启动后立即退出: %v%s", s.waitErr, diagnostics)
		} else if ctx != nil && ctx.Err() != nil {
			s.killLocked("启动被取消")
			return agent_runtime.MastraEndpoint{}, ctx.Err()
		} else if time.Now().After(deadline) {
			diagnostics := s.logs.tail()
			s.killLocked("启动超时")
			return agent_runtime.MastraEndpoint{}, fmt.Errorf("Mastra 服务在 %s 内未就绪%s", mastraStartupTimeout, diagnostics)
		}
		time.Sleep(120 * time.Millisecond)
	}
}

// probeLocked 探活；不复用 r.client 是因为它属于某一轮，而探活属于进程。
func (s *MastraServer) probeLocked() error {
	if s.port <= 0 || s.token == "" {
		return errors.New("服务尚未启动")
	}
	client := &http.Client{Timeout: mastraHealthTimeout}
	request, err := http.NewRequest(http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d/health", s.port), nil)
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+s.token)
	response, err := client.Do(request)
	if err != nil {
		return err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(response.Body, 512))
		return fmt.Errorf("健康检查返回 %d: %s", response.StatusCode, strings.TrimSpace(string(body)))
	}
	var payload struct {
		OK bool `json:"ok"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&payload); err != nil {
		return fmt.Errorf("健康检查响应不合法: %w", err)
	}
	if !payload.OK {
		return errors.New("健康检查未返回 ok")
	}
	return nil
}

// killLocked 终止进程树并等待回收；超时就不再等，进程已被 taskkill /T 处理过。
func (s *MastraServer) killLocked(reason string) {
	command := s.cmd
	if command == nil || command.Process == nil {
		s.cmd, s.waitDone, s.port, s.token = nil, nil, 0, ""
		return
	}
	s.logf("mastra: stopping service (%s)", reason)
	if command.Cancel != nil {
		_ = command.Cancel()
	} else {
		_ = command.Process.Kill()
	}
	if s.waitDone != nil {
		select {
		case <-s.waitDone:
		case <-time.After(mastraStopTimeout):
			s.logf("mastra: service did not exit within %s", mastraStopTimeout)
		}
	}
	s.cmd, s.waitDone, s.port, s.token = nil, nil, 0, ""
}

func regularFile(path, label string) error {
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("%s 不存在: %v", label, err)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%s 不是普通文件", label)
	}
	return nil
}

// freeLoopbackPort 先占一个端口再释放，把端口交给 Node。这里存在极小的竞态窗口，
// 但比「让 Node 选端口再回读日志」简单得多，失败时下一次 Ensure 会重新挑。
func freeLoopbackPort() (int, error) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	port := 0
	if address, ok := listener.Addr().(*net.TCPAddr); ok {
		port = address.Port
	}
	_ = listener.Close()
	if port <= 0 {
		return 0, errors.New("未能解析到空闲端口")
	}
	return port, nil
}

func randomToken() (string, error) {
	buffer := make([]byte, 24)
	if _, err := rand.Read(buffer); err != nil {
		return "", err
	}
	return hex.EncodeToString(buffer), nil
}

// lineRing 是保留最近 N 行的环形缓冲。Node 的日志走 stderr，启动失败时这几行就是
// 用户能看到的全部诊断——不保留就等于让人对着「服务未就绪」猜。
type lineRing struct {
	mu    sync.Mutex
	lines []string
	next  int
	full  bool
	limit int
	carry []byte
}

func newLineRing(limit int) *lineRing {
	return &lineRing{limit: limit, lines: make([]string, limit)}
}

func (r *lineRing) reset() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lines = make([]string, r.limit)
	r.next, r.full, r.carry = 0, false, nil
}

func (r *lineRing) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.carry = append(r.carry, p...)
	for {
		index := strings.IndexByte(string(r.carry), '\n')
		if index < 0 {
			// 单行过长时截断，避免一个刷屏的依赖把内存吃光。
			if len(r.carry) > 4096 {
				r.carry = r.carry[len(r.carry)-4096:]
			}
			break
		}
		line := strings.TrimRight(string(r.carry[:index]), "\r")
		r.carry = r.carry[index+1:]
		r.lines[r.next] = line
		r.next = (r.next + 1) % r.limit
		if r.next == 0 {
			r.full = true
		}
	}
	return len(p), nil
}

func (r *lineRing) tail() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.full {
		ordered := append(append([]string{}, r.lines[r.next:]...), r.lines[:r.next]...)
		return formatTail(ordered)
	}
	return formatTail(r.lines[:r.next])
}

func formatTail(lines []string) string {
	const maxLines = 20
	if len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}
	trimmed := make([]string, 0, len(lines))
	for _, line := range lines {
		if strings.TrimSpace(line) == "" {
			continue
		}
		trimmed = append(trimmed, line)
	}
	if len(trimmed) == 0 {
		return ""
	}
	return "；日志末尾: " + strings.Join(trimmed, " | ")
}
