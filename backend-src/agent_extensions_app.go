package main

import (
	"errors"
	"fmt"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"

	agent_extensions "mo-gallery-desktop/agent_extensions"
	"mo-gallery-desktop/services/aitools"
	"mo-gallery-desktop/services/mcp"
)

// builtinMCPBridge 是三条内置桥共同的只读视图：拿得到启动命令，也能判断
// 监听是否真的起来了（监听失败时 app.startXxxMCPServer 会直接返回、字段留空）。
type builtinMCPBridge interface {
	bridgeCommand() (string, []string)
	bridgeReady() bool
}

func (a *App) agentExtensionManager() (*agent_extensions.Manager, error) {
	if a.AgentExtensions == nil {
		return nil, errors.New("Agent 扩展服务未初始化")
	}
	return a.AgentExtensions, nil
}

func (a *App) GetAgentExtensionSnapshot() (agent_extensions.AgentExtensionSnapshot, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return agent_extensions.AgentExtensionSnapshot{}, err
	}
	snapshot := manager.Snapshot()
	snapshot.BuiltinMCPServers = a.builtinMCPServers()
	return snapshot, nil
}

// builtinMCPServers 把三条内置桥以只读形式交给设置页展示。它们由应用自己注入
// （见 app.go 的 startXxxMCPServer 与 AgentRuntimeService.externalMCPServers），
// 不落盘、没有开关，所以这里只提供描述与工具清单，前端不渲染任何可编辑控件。
func (a *App) builtinMCPServers() []agent_extensions.BuiltinMCPServer {
	entries := []struct {
		id          string
		name        string
		description string
		bridge      builtinMCPBridge
		tools       []agent_extensions.BuiltinMCPTool
	}{
		{
			id:          mcp.DesktopMCPServerName,
			name:        "Desktop",
			description: "文章场景：读当前打开的页面，改写走带差异确认的 page_apply_edit。",
			bridge:      a.desktopMCP,
			tools:       builtinMCPTools(mcp.DesktopMCPTools()),
		},
		{
			id:          mcp.ZineMCPServerName,
			name:        "Zine",
			description: "影集场景：读影集结构，整批改动走可整体撤销的 zine_submit_operations。",
			bridge:      a.zineMCP,
			tools:       builtinMCPTools(mcp.ZineMCPTools()),
		},
		{
			id:          mcp.EditorMCPServerName,
			name:        "Editor",
			description: "编辑器场景：读实时选区与格式，editor_* 直接作用于打开的文档。",
			bridge:      a.editorMCP,
			tools:       builtinMCPTools(mcp.EditorMCPTools()),
		},
	}
	servers := make([]agent_extensions.BuiltinMCPServer, 0, len(entries))
	for _, entry := range entries {
		server := agent_extensions.BuiltinMCPServer{
			ID:          entry.id,
			Name:        entry.name,
			Description: entry.description,
			Tools:       entry.tools,
		}
		if entry.bridge != nil {
			command, args := entry.bridge.bridgeCommand()
			server.Command = command
			server.Args = args
			server.Available = command != "" && entry.bridge.bridgeReady()
		}
		servers = append(servers, server)
	}
	return servers
}

// builtinMCPTools 把内置桥的工具定义转成设置页要展示的形状。
// 说明直接用工具定义里的 description，与 Agent 实际看到的一致，
// 免得两处各写一份、改了一边忘了另一边。
func builtinMCPTools(tools []mcp.MCPTool) []agent_extensions.BuiltinMCPTool {
	result := make([]agent_extensions.BuiltinMCPTool, 0, len(tools))
	for _, tool := range tools {
		result = append(result, agent_extensions.BuiltinMCPTool{Name: tool.Name, Description: tool.Description})
	}
	return result
}

func (a *App) SelectAndImportSkillDirectory() ([]agent_extensions.Skill, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return nil, err
	}
	path, err := a.openFileDialog(&application.OpenFileDialogOptions{
		Title:                "选择 Skill 目录",
		CanChooseDirectories: true,
		CanChooseFiles:       false,
	}).PromptForSingleSelection()
	if err != nil || path == "" {
		return nil, err
	}
	return manager.ImportSkills(path)
}

func (a *App) SelectAndImportSkillArchive() ([]agent_extensions.Skill, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return nil, err
	}
	path, err := a.openFileDialog(&application.OpenFileDialogOptions{
		Title:          "选择 Skill 压缩包",
		CanChooseFiles: true,
		Filters:        []application.FileFilter{{DisplayName: "Skill archive (*.zip;*.skill)", Pattern: "*.zip;*.skill"}},
	}).PromptForSingleSelection()
	if err != nil || path == "" {
		return nil, err
	}
	return manager.ImportSkills(path)
}

// ImportAgentSkillFromURL 从 GitHub 公开仓库地址导入 Skill（可指定 /tree/<分支>/<子目录>）。
//
// 下载与解压都在 Go 侧：渲染层直连 github.com 会被 CORS 挡掉，而且第三方归档应该
// 落在受控的临时目录里、走与其它导入方式同一套安全校验（zip slip / 符号链接 / 体积上限）。
func (a *App) ImportAgentSkillFromURL(sourceURL string) ([]agent_extensions.Skill, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return nil, err
	}
	return manager.ImportSkillsFromURL(sourceURL)
}

func (a *App) ReadAgentSkill(id string) (agent_extensions.SkillContent, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return agent_extensions.SkillContent{}, err
	}
	return manager.ReadSkill(id)
}

func (a *App) ReadAgentSkillResource(id, path string) (agent_extensions.SkillResource, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return agent_extensions.SkillResource{}, err
	}
	resource, err := manager.ReadSkillResource(id, path)
	if err != nil {
		return agent_extensions.SkillResource{}, err
	}
	if err := a.validateSkillDependencies(resource, a.availableSkillTools()); err != nil {
		return agent_extensions.SkillResource{}, err
	}
	return resource, nil
}

func (a *App) PrepareAgentSkills(skillIDs []string) ([]agent_extensions.SkillResource, error) {
	resources := make([]agent_extensions.SkillResource, 0, len(skillIDs))
	if len(skillIDs) == 0 {
		return resources, nil
	}
	manager, err := a.agentExtensionManager()
	if err != nil {
		return nil, err
	}
	available := a.availableSkillTools()
	seen := make(map[string]bool, len(skillIDs))
	for _, rawID := range skillIDs {
		id := strings.TrimSpace(rawID)
		if id == "" {
			return nil, fmt.Errorf("所选 Skill 的标识不能为空")
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		resource, err := manager.ReadSkillResource(id, "SKILL.md")
		if err != nil {
			return nil, err
		}
		if err := a.validateSkillDependencies(resource, available); err != nil {
			return nil, err
		}
		resources = append(resources, resource)
	}
	return resources, nil
}

func (a *App) availableSkillTools() map[string]bool {
	available := make(map[string]bool)
	for _, server := range a.builtinMCPServers() {
		if !server.Available {
			continue
		}
		for _, tool := range server.Tools {
			available[tool.Name] = true
		}
	}
	if a.extensionsMCP.bridgeReady() {
		for _, tool := range a.extensionsMCPTools() {
			available[tool.Name] = true
		}
	}
	return available
}

func (a *App) validateSkillDependencies(resource agent_extensions.SkillResource, available map[string]bool) error {
	if resource.Manifest != nil {
		for _, name := range resource.Manifest.RequiredTools {
			if name != "web_search" && name != "generate_image" {
				continue
			}
			if a.cfg == nil {
				return fmt.Errorf("Skill %s 所需工具 %s 的 AI 配置未就绪", resource.Skill.Name, name)
			}
			var err error
			if name == "web_search" {
				err = aitools.ValidateWebSearchConfig(a.cfg.AI.Search)
			} else {
				_, _, _, err = a.cfg.AI.ResolveImageModel("")
			}
			if err != nil {
				return fmt.Errorf("Skill %s 所需工具 %s 不可用：%w", resource.Skill.Name, name, err)
			}
		}
	}
	return agent_extensions.ValidateSkillTools(resource, available)
}

func (a *App) SetAgentSkillEnabled(id string, enabled bool) error {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return err
	}
	return manager.SetSkillEnabled(id, enabled)
}

func (a *App) SetAgentSkillScriptExecution(id string, enabled bool) error {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return err
	}
	return manager.SetSkillScriptExecution(id, enabled)
}

func (a *App) SetAgentSkillType(id, skillType string) error {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return err
	}
	return manager.SetSkillType(id, skillType)
}

func (a *App) RemoveAgentSkill(id string) error {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return err
	}
	return manager.RemoveSkill(id)
}

// GetBuiltinSkillCatalog 返回随应用打包的内置 Skill 套件清单（含是否已安装）。
func (a *App) GetBuiltinSkillCatalog() ([]agent_extensions.BuiltinSkillDescriptor, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return nil, err
	}
	return manager.BuiltinSkillCatalog()
}

// InstallBuiltinAgentSkills 一键安装全部内置 Skill 套件，已安装的按内容哈希覆盖更新。
func (a *App) InstallBuiltinAgentSkills() ([]agent_extensions.Skill, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return nil, err
	}
	return manager.InstallBuiltinSkills()
}

// InstallBuiltinAgentSkill 安装单个内置 Skill（用于在清单里逐个挑着装）。
func (a *App) InstallBuiltinAgentSkill(id string) (agent_extensions.Skill, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return agent_extensions.Skill{}, err
	}
	return manager.InstallBuiltinSkill(id)
}

func (a *App) SaveAgentMCPServer(input agent_extensions.MCPServerInput) (agent_extensions.MCPServer, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return agent_extensions.MCPServer{}, err
	}
	return manager.SaveMCPServer(input)
}

func (a *App) ImportAgentMCPServers(data string) ([]agent_extensions.MCPServer, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return nil, err
	}
	return manager.ImportMCPServers(data)
}

func (a *App) SetAgentMCPServerEnabled(id string, enabled bool) error {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return err
	}
	return manager.SetMCPServerEnabled(id, enabled)
}

func (a *App) RemoveAgentMCPServer(id string) error {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return err
	}
	return manager.RemoveMCPServer(id)
}

func (a *App) TestAgentMCPServer(id string) (agent_extensions.MCPServer, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return agent_extensions.MCPServer{}, err
	}
	return manager.TestMCPServer(id)
}

func (a *App) DiscoverAgentMCPServerTools(id string) (agent_extensions.MCPServer, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return agent_extensions.MCPServer{}, err
	}
	return manager.DiscoverMCPServerTools(id)
}

func (a *App) CallAgentMCPTool(input agent_extensions.MCPToolCallInput) (agent_extensions.MCPToolCallResult, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return agent_extensions.MCPToolCallResult{}, err
	}
	return manager.CallMCPTool(input)
}

func (a *App) CancelAgentMCPTool(invocationID string) (bool, error) {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return false, err
	}
	return manager.CancelMCPToolInvocation(invocationID), nil
}

func (a *App) RevokeAgentAuthorization(id string) error {
	manager, err := a.agentExtensionManager()
	if err != nil {
		return err
	}
	return manager.RevokeAuthorization(id)
}
