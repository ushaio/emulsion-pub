package agent_extensions

import (
	"embed"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
)

// 内置 Skill 套件：以 go:embed 打进二进制，用户点一下「安装内置套件」即可全部落地到
// configDir/extensions/agent/skills 下。走的是与手动导入完全相同的落盘与校验路径
// （importSkillRoot），因此内置与手工导入的 Skill 在数据上没有区别，唯一的标记是
// SourceType = SourceTypeBuiltin，便于界面区分和「批量卸载」。
//
//go:embed builtin_skills
var builtinSkillsFS embed.FS

const (
	builtinSkillsDir  = "builtin_skills"
	SourceTypeBuiltin = "builtin"
)

// BuiltinSkillDescriptor 描述一个尚未安装（或已安装）的内置 Skill，供前端列表展示。
type BuiltinSkillDescriptor struct {
	ID          string         `json:"id"`
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Installed   bool           `json:"installed"`
	Manifest    *SkillManifest `json:"manifest,omitempty"`
}

// ListBuiltinSkills 只读地枚举 embed 内的内置 Skill，不触碰磁盘与快照。
func ListBuiltinSkills() ([]BuiltinSkillDescriptor, error) {
	entries, err := fs.ReadDir(builtinSkillsFS, builtinSkillsDir)
	if err != nil {
		return nil, fmt.Errorf("读取内置 Skill 目录失败: %w", err)
	}
	descriptors := make([]BuiltinSkillDescriptor, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		id := entry.Name()
		instructions, metadata, readErr := readSkillMarkdownFromFS(path.Join(builtinSkillsDir, id, "SKILL.md"))
		if readErr != nil {
			return nil, fmt.Errorf("内置 Skill %s 无效: %w", id, readErr)
		}
		_ = instructions
		data, err := builtinSkillsFS.ReadFile(path.Join(builtinSkillsDir, id, skillManifestFilename))
		if err != nil {
			return nil, fmt.Errorf("内置 Skill %s 缺少有效工具依赖清单: %w", id, err)
		}
		manifest, err := parseSkillManifest(data)
		if err != nil {
			return nil, fmt.Errorf("内置 Skill %s: %w", id, err)
		}
		name := metadata["name"]
		if name == "" {
			name = id
		}
		descriptors = append(descriptors, BuiltinSkillDescriptor{
			ID:          id,
			Name:        name,
			Description: metadata["description"],
			Manifest:    manifest,
		})
	}
	sort.Slice(descriptors, func(i, j int) bool { return descriptors[i].ID < descriptors[j].ID })
	return descriptors, nil
}

// BuiltinSkillCatalog 在内置清单上叠加「当前是否已安装」标记。
func (m *Manager) BuiltinSkillCatalog() ([]BuiltinSkillDescriptor, error) {
	descriptors, err := ListBuiltinSkills()
	if err != nil {
		return nil, err
	}
	snapshot := m.Snapshot()
	installed := make(map[string]bool, len(snapshot.Skills))
	for _, skill := range snapshot.Skills {
		installed[skill.ID] = true
	}
	for index := range descriptors {
		descriptors[index].Installed = installed[descriptors[index].ID]
	}
	return descriptors, nil
}

// InstallBuiltinSkills 安装全部内置 Skill，逐个走标准导入路径；某个失败不影响其余。
func (m *Manager) InstallBuiltinSkills() ([]Skill, error) {
	descriptors, err := ListBuiltinSkills()
	if err != nil {
		return nil, err
	}
	installed := make([]Skill, 0, len(descriptors))
	var failures []string
	for _, descriptor := range descriptors {
		skill, installErr := m.InstallBuiltinSkill(descriptor.ID)
		if installErr != nil {
			failures = append(failures, fmt.Sprintf("%s: %v", descriptor.ID, installErr))
			continue
		}
		installed = append(installed, skill)
	}
	if len(failures) > 0 {
		return installed, fmt.Errorf("部分内置 Skill 安装失败: %s", strings.Join(failures, "; "))
	}
	return installed, nil
}

// InstallBuiltinSkill 安装单个内置 Skill（已安装则按内容哈希覆盖更新）。
func (m *Manager) InstallBuiltinSkill(id string) (Skill, error) {
	id = strings.TrimSpace(id)
	if id == "" || strings.ContainsAny(id, `/\`) {
		return Skill{}, fmt.Errorf("非法的内置 Skill 标识: %q", id)
	}
	sourceRoot := path.Join(builtinSkillsDir, id)
	if info, err := fs.Stat(builtinSkillsFS, sourceRoot); err != nil || !info.IsDir() {
		return Skill{}, fmt.Errorf("内置 Skill 不存在: %s", id)
	}

	// 解到临时目录再走标准导入，复用 copyDirectory / hashDirectory / readSkillMarkdown 的
	// 全部校验（含符号链接拒绝、frontmatter 必填项检查），避免内置路径另开一套逻辑。
	tempRoot, err := os.MkdirTemp("", "emulsion-builtin-skill-")
	if err != nil {
		return Skill{}, fmt.Errorf("创建临时目录失败: %w", err)
	}
	defer os.RemoveAll(tempRoot)

	contentRoot := filepath.Join(tempRoot, id)
	if err := extractFSDirectory(builtinSkillsFS, sourceRoot, contentRoot); err != nil {
		return Skill{}, err
	}
	skill, err := m.importSkillRoot(SourceTypeBuiltin+"://"+id, contentRoot)
	if err != nil {
		return Skill{}, err
	}
	skill.SourceType = SourceTypeBuiltin
	if err := m.markSourceType(skill.ID, SourceTypeBuiltin); err != nil {
		return Skill{}, err
	}
	skill.SourceType = SourceTypeBuiltin
	return skill, nil
}

// markSourceType 把已落盘的 Skill 的来源标记改为内置（importSkillRoot 固定写 SourceTypeSkill）。
func (m *Manager) markSourceType(id, sourceType string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for index := range m.snapshot.Skills {
		if m.snapshot.Skills[index].ID != id {
			continue
		}
		if m.snapshot.Skills[index].SourceType == sourceType {
			return nil
		}
		m.snapshot.Skills[index].SourceType = sourceType
		return m.saveLocked()
	}
	return nil
}

// extractFSDirectory 把 embed.FS 中的一个目录递归写到磁盘目标目录。
func extractFSDirectory(source fs.FS, sourceRoot, targetRoot string) error {
	return fs.WalkDir(source, sourceRoot, func(current string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		relative, relErr := filepath.Rel(filepath.FromSlash(sourceRoot), filepath.FromSlash(current))
		if relErr != nil {
			return relErr
		}
		destination := filepath.Join(targetRoot, relative)
		if entry.IsDir() {
			return os.MkdirAll(destination, 0755)
		}
		data, readErr := fs.ReadFile(source, current)
		if readErr != nil {
			return readErr
		}
		if mkErr := os.MkdirAll(filepath.Dir(destination), 0755); mkErr != nil {
			return mkErr
		}
		return os.WriteFile(destination, data, 0644)
	})
}

// readSkillMarkdownFromFS 与 readSkillMarkdown 同语义，但读取 embed.FS 中的文件。
func readSkillMarkdownFromFS(name string) (string, map[string]string, error) {
	data, err := fs.ReadFile(builtinSkillsFS, name)
	if err != nil {
		return "", nil, fmt.Errorf("读取 SKILL.md 失败: %w", err)
	}
	return parseSkillFrontmatter(string(data))
}

// readBuiltinSkillReadme 读 embed 内某个内置 Skill 的 README.md（面向用户的简介）。
// README 是随版本补上的：用户机器上早先安装的内置 Skill 目录里可能没有这个文件，
// 界面在磁盘上读不到时回落到二进制里的同名文件，不必让用户重装整个套件。
// 文件不存在（或 ID 为空）时返回空串，调用方按「未提供 README」处理。
func readBuiltinSkillReadme(id string) string {
	if strings.TrimSpace(id) == "" {
		return ""
	}
	data, err := fs.ReadFile(builtinSkillsFS, path.Join(builtinSkillsDir, id, "README.md"))
	if err != nil {
		return ""
	}
	return string(data)
}
