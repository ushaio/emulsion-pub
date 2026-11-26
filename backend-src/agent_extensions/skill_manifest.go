package agent_extensions

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const skillManifestFilename = "skill.manifest.json"

type SkillManifest struct {
	SchemaVersion   int      `json:"schemaVersion"`
	RequiredTools   []string `json:"requiredTools"`
	RequiredRuntime string   `json:"requiredRuntime,omitempty"`
}

func parseSkillManifest(data []byte) (*SkillManifest, error) {
	var manifest SkillManifest
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&manifest); err != nil {
		return nil, fmt.Errorf("%s 格式无效: %w", skillManifestFilename, err)
	}
	if err := decoder.Decode(new(any)); !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("%s 必须只包含一个 JSON 对象", skillManifestFilename)
	}
	if manifest.SchemaVersion != 1 {
		return nil, fmt.Errorf("%s 不支持 schemaVersion %d", skillManifestFilename, manifest.SchemaVersion)
	}
	if manifest.RequiredTools == nil {
		return nil, fmt.Errorf("%s 必须声明 requiredTools 数组，无工具依赖时使用 []", skillManifestFilename)
	}
	if manifest.RequiredRuntime != "" && manifest.RequiredRuntime != "external" {
		return nil, fmt.Errorf("%s 不支持 requiredRuntime %q", skillManifestFilename, manifest.RequiredRuntime)
	}
	seen := make(map[string]bool, len(manifest.RequiredTools))
	for _, name := range manifest.RequiredTools {
		if name == "" || strings.TrimSpace(name) != name || strings.ContainsAny(name, " \t\r\n") {
			return nil, fmt.Errorf("%s 包含无效工具名 %q", skillManifestFilename, name)
		}
		if seen[name] {
			return nil, fmt.Errorf("%s 重复声明工具 %s", skillManifestFilename, name)
		}
		seen[name] = true
	}
	return &manifest, nil
}

func readSkillManifest(root string) (*SkillManifest, error) {
	filename := filepath.Join(root, skillManifestFilename)
	info, err := os.Lstat(filename)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("读取 %s 失败: %w", skillManifestFilename, err)
	}
	if !info.Mode().IsRegular() || info.Size() > 64<<10 {
		return nil, fmt.Errorf("%s 必须是 64 KiB 以内的普通文件", skillManifestFilename)
	}
	data, err := os.ReadFile(filename)
	if err != nil {
		return nil, fmt.Errorf("读取 %s 失败: %w", skillManifestFilename, err)
	}
	return parseSkillManifest(data)
}

func readInstalledSkillManifest(skill Skill) (*SkillManifest, error) {
	manifest, err := readSkillManifest(skill.InstallPath)
	if err != nil {
		return nil, fmt.Errorf("Skill %s: %w", skill.Name, err)
	}
	if manifest == nil && skill.SourceType == SourceTypeBuiltin {
		return nil, fmt.Errorf("内置 Skill %s 缺少工具依赖清单，请在专家广场更新专家与技能或重新安装该 Skill", skill.Name)
	}
	return manifest, nil
}

func ValidateSkillTools(resource SkillResource, available map[string]bool) error {
	if resource.Manifest == nil {
		return nil
	}
	missing := make([]string, 0)
	for _, name := range resource.Manifest.RequiredTools {
		if !available[name] {
			missing = append(missing, name)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("Skill %s 缺少可用工具：%s；请启用对应服务后重试", resource.Skill.Name, strings.Join(missing, "、"))
	}
	return nil
}
