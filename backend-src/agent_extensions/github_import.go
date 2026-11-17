package agent_extensions

// 从 GitHub 地址导入 Skill。
//
// 只做「下载 zip → 交给既有导入器」这两步，不新写一套解压/校验：
// `prepareSkillSources` 已经处理了 zip slip、符号链接、重复路径与「一个包里多个 Skill」，
// 另起一条解析路径只会让安全边界出现第二个版本。
//
// 只支持公开仓库、只允许 https 与三个 GitHub 域名：这是导入第三方**指令与脚本**的入口，
// 地址越自由，用户越容易把某个「镜像站」当成 GitHub 本身。

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const (
	githubSkillTimeout    = 90 * time.Second
	githubSkillMaxBytes   = 48 << 20 // 48 MB：比任何正常 Skill 仓库都宽，又不至于把内存/磁盘拖死
	githubSkillUserAgent  = "mo-gallery-desktop"
	githubSkillDefaultURL = "https://github.com"
)

var githubSegmentPattern = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)

// GitHubSkillSource 是解析后的下载计划。
type GitHubSkillSource struct {
	Owner      string
	Repo       string
	Branch     string
	SubPath    string
	ArchiveURL string
	// DisplayURL 记进 Skill.SourcePath：用户以后能看出这个 Skill 是从哪个地址来的。
	// 不记临时 zip 路径，那个文件导入完就被删了。
	DisplayURL string
}

// ParseGitHubSkillURL 解析用户输入的地址。纯函数，便于单测。
//
// 支持：
//   - https://github.com/{owner}/{repo}
//   - https://github.com/{owner}/{repo}/tree/{branch}[/{sub/path}]
//   - https://github.com/{owner}/{repo}/archive/refs/heads/{branch}.zip
//   - https://codeload.github.com/{owner}/{repo}/zip/refs/heads/{branch}
//
// 不支持带斜杠的分支名（`tree/feature/x` 与 `tree/feature` + 子路径无法区分）：
// 那种情况让用户直接粘 archive 链接。
func ParseGitHubSkillURL(raw string) (GitHubSkillSource, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return GitHubSkillSource{}, errors.New("请填写 GitHub 地址")
	}

	candidate := trimmed
	if !strings.Contains(candidate, "://") {
		candidate = "https://" + candidate
	}
	parsed, err := url.Parse(candidate)
	if err != nil || parsed.Host == "" {
		return GitHubSkillSource{}, fmt.Errorf("无法识别的地址：%s", trimmed)
	}
	if parsed.Scheme != "https" && parsed.Scheme != "http" {
		return GitHubSkillSource{}, errors.New("只支持 http(s) 地址")
	}

	host := strings.ToLower(parsed.Host)
	segments := splitPathSegments(parsed.Path)

	switch host {
	case "codeload.github.com":
		// 已经是可直接下载的 zip 归档：原样使用。
		// 真实地址形如 /owner/repo/zip/refs/heads/main（不带 .zip 后缀），所以两种形式都认。
		lowerPath := strings.ToLower(parsed.Path)
		if len(segments) < 2 || (!strings.Contains(lowerPath, "/zip/") && !strings.HasSuffix(lowerPath, ".zip")) {
			return GitHubSkillSource{}, errors.New("codeload 地址需要指向仓库归档（/zip/refs/heads/<branch>）")
		}
		return GitHubSkillSource{
			ArchiveURL: "https://" + host + parsed.EscapedPath(),
			DisplayURL: "https://" + host + parsed.EscapedPath(),
		}, nil
	case "github.com", "www.github.com":
	default:
		return GitHubSkillSource{}, fmt.Errorf("只支持 github.com 的公开仓库地址，不支持 %s", parsed.Host)
	}

	if len(segments) < 2 {
		return GitHubSkillSource{}, errors.New("地址缺少仓库名，应形如 github.com/owner/repo")
	}
	owner := segments[0]
	repo := strings.TrimSuffix(segments[1], ".git")
	if !githubSegmentPattern.MatchString(owner) || !githubSegmentPattern.MatchString(repo) {
		return GitHubSkillSource{}, errors.New("owner / repo 含不支持的字符")
	}

	source := GitHubSkillSource{
		Owner:      owner,
		Repo:       repo,
		DisplayURL: fmt.Sprintf("%s/%s/%s", githubSkillDefaultURL, owner, repo),
	}

	if len(segments) == 2 {
		return source, nil
	}

	switch segments[2] {
	case "tree":
		if len(segments) < 4 || segments[3] == "" {
			return GitHubSkillSource{}, errors.New("tree 地址需要分支名，例如 /tree/main/skills/my-skill")
		}
		source.Branch = segments[3]
		if len(segments) > 4 {
			source.SubPath = strings.Join(segments[4:], "/")
			source.DisplayURL = fmt.Sprintf("%s/%s/%s/tree/%s/%s", githubSkillDefaultURL, owner, repo, source.Branch, source.SubPath)
		}
	case "blob":
		return GitHubSkillSource{}, errors.New("请用 /tree/ 指向 Skill 目录；单个文件不支持带资源一并导入")
	case "archive":
		if !strings.HasSuffix(strings.ToLower(parsed.Path), ".zip") {
			return GitHubSkillSource{}, errors.New("archive 地址需要以 .zip 结尾")
		}
		source.ArchiveURL = "https://github.com" + parsed.EscapedPath()
		source.DisplayURL = trimmed
		// archive/refs/heads/<branch>.zip → 记下分支，仅用于「地址里没找到 Skill」时的提示。
		if len(segments) >= 5 && segments[3] == "refs" && segments[4] == "heads" && len(segments) >= 6 {
			source.Branch = strings.TrimSuffix(segments[5], ".zip")
		}
	default:
		return GitHubSkillSource{}, fmt.Errorf("无法识别的地址形式：/%s", segments[2])
	}

	return source, nil
}

func splitPathSegments(path string) []string {
	raw := strings.Split(strings.Trim(path, "/"), "/")
	segments := make([]string, 0, len(raw))
	for _, segment := range raw {
		if segment == "" {
			continue
		}
		decoded, err := url.PathUnescape(segment)
		if err != nil {
			decoded = segment
		}
		segments = append(segments, decoded)
	}
	return segments
}

// ImportSkillsFromURL 下载 GitHub 仓库归档并导入其中的 Skill。
//
// 一次可能导入多个：仓库里每个含 SKILL.md 的目录都会被识别（与「导入压缩包」一致）。
// 用户给了 `/tree/<branch>/<sub>` 时只导入该子路径下的。
func (m *Manager) ImportSkillsFromURL(rawURL string) ([]Skill, error) {
	source, err := ParseGitHubSkillURL(rawURL)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(m.installRoot, 0755); err != nil {
		return nil, err
	}

	archivePath, err := downloadGitHubSkillArchive(source, m.installRoot)
	if err != nil {
		return nil, err
	}
	defer func() { _ = os.Remove(archivePath) }()

	contentRoots, cleanup, err := prepareSkillSources(archivePath, m.installRoot)
	if err != nil {
		return nil, err
	}
	defer cleanup()

	if len(contentRoots) == 0 {
		return nil, errors.New("这个仓库里没有找到 SKILL.md")
	}
	if source.SubPath != "" {
		contentRoots = filterSkillRootsBySubPath(contentRoots, source.SubPath)
		if len(contentRoots) == 0 {
			return nil, fmt.Errorf("地址指向的目录里没有 SKILL.md：%s", source.SubPath)
		}
	}

	imported := make([]Skill, 0, len(contentRoots))
	for _, root := range contentRoots {
		skill, importErr := m.importSkillRoot(source.DisplayURL, root)
		if importErr != nil {
			return nil, importErr
		}
		imported = append(imported, skill)
	}
	return imported, nil
}

// filterSkillRootsBySubPath 只保留位于子路径下的 Skill 根目录。
//
// 解压后的绝对路径形如 `<临时目录>/<repo>-<branch>/skills/foo`，而子路径只是
// 用户地址里那几段，所以按「以该子路径结尾」或「路径中包含该子路径/」匹配。
// 边界必须带 `/`：子路径 `skills` 不能把 `skills-old` 也算进来。
func filterSkillRootsBySubPath(roots []string, subPath string) []string {
	normalized := strings.Trim(strings.TrimSpace(filepath.ToSlash(subPath)), "/")
	if normalized == "" {
		return roots
	}
	matched := make([]string, 0, len(roots))
	for _, root := range roots {
		slashed := filepath.ToSlash(root)
		if strings.HasSuffix(slashed, "/"+normalized) || strings.Contains(slashed, "/"+normalized+"/") {
			matched = append(matched, root)
		}
	}
	return matched
}

// downloadGitHubSkillArchive 把仓库 zip 落到 installRoot 下的临时文件，返回其路径。
func downloadGitHubSkillArchive(source GitHubSkillSource, dir string) (string, error) {
	client := &http.Client{Timeout: githubSkillTimeout}
	display := source.DisplayURL
	if display == "" {
		display = fmt.Sprintf("%s/%s/%s", githubSkillDefaultURL, source.Owner, source.Repo)
	}

	// 地址已经给出确切的 zip：只试这一个。
	if source.ArchiveURL != "" {
		return fetchGitHubArchive(client, source.ArchiveURL, display, dir)
	}

	// 未指定分支：先试 main 再试 master。GitHub 改名后两者都存在，逐个 404 比查 API 更省事，
	// 也不吃未认证 API 的 60 次/小时限流。
	branches := []string{source.Branch}
	if source.Branch == "" {
		branches = []string{"main", "master"}
	}
	var lastErr error
	for _, branch := range branches {
		archiveURL := fmt.Sprintf("https://codeload.github.com/%s/%s/zip/refs/heads/%s", source.Owner, source.Repo, url.PathEscape(branch))
		path, err := fetchGitHubArchive(client, archiveURL, display, dir)
		if err == nil {
			return path, nil
		}
		lastErr = err
		// 只有「分支不存在」才值得换下一个分支；网络错误、超限、私库都直接上报。
		if !errors.Is(err, errGitHubBranchMissing) {
			return "", err
		}
	}
	if lastErr == nil {
		lastErr = errors.New("下载失败")
	}
	if source.Branch == "" {
		return "", fmt.Errorf("%w；如果默认分支不是 main / master，请用 /tree/<分支名> 指定", lastErr)
	}
	return "", lastErr
}

var errGitHubBranchMissing = errors.New("分支或仓库不存在")

func fetchGitHubArchive(client *http.Client, archiveURL, display, dir string) (string, error) {
	request, err := http.NewRequest(http.MethodGet, archiveURL, nil)
	if err != nil {
		return "", err
	}
	request.Header.Set("User-Agent", githubSkillUserAgent)
	request.Header.Set("Accept", "application/zip")

	response, err := client.Do(request)
	if err != nil {
		return "", fmt.Errorf("下载 %s 失败（网络不可达或超时）", display)
	}
	defer response.Body.Close()

	switch response.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound:
		return "", fmt.Errorf("%w：%s", errGitHubBranchMissing, display)
	case http.StatusForbidden, http.StatusTooManyRequests:
		return "", fmt.Errorf("GitHub 拒绝了这次下载（可能是访问频率限制），稍后再试：%s", display)
	case http.StatusUnauthorized:
		return "", fmt.Errorf("这个仓库需要登录才能访问，当前只支持公开仓库：%s", display)
	default:
		return "", fmt.Errorf("GitHub 返回 HTTP %d：%s", response.StatusCode, display)
	}

	file, err := os.CreateTemp(dir, "github-skill-*.zip")
	if err != nil {
		return "", err
	}
	path := file.Name()

	// 多读 1 字节用来判断是否超限：正好等于上限时不能误判。
	written, copyErr := io.Copy(file, io.LimitReader(response.Body, githubSkillMaxBytes+1))
	closeErr := file.Close()
	if copyErr != nil {
		_ = os.Remove(path)
		return "", fmt.Errorf("下载中断：%v", copyErr)
	}
	if closeErr != nil {
		_ = os.Remove(path)
		return "", closeErr
	}
	if written > githubSkillMaxBytes {
		_ = os.Remove(path)
		return "", fmt.Errorf("仓库归档超过 %d MB，拒绝下载（Skill 不该这么大）", githubSkillMaxBytes>>20)
	}

	// 确认拿到的是 zip：GitHub 在重定向失败时可能回一段 HTML，交给解压器只会得到
	// 「zip: not a valid zip file」这种与真实原因无关的报错。
	if err := assertZipArchive(path); err != nil {
		_ = os.Remove(path)
		return "", err
	}
	return path, nil
}

func assertZipArchive(path string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()

	header := make([]byte, 4)
	if _, err := io.ReadFull(file, header); err != nil {
		return errors.New("下载内容为空，不是有效的 zip 归档")
	}
	if header[0] != 'P' || header[1] != 'K' || header[2] != 0x03 || header[3] != 0x04 {
		return errors.New("下载到的不是 zip 归档（可能地址指向了网页而不是仓库归档）")
	}
	return nil
}
