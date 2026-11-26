package mcp

// 工具目录的唯一来源。
//
// desktop / zine / editor 三台 MCP 服务对模型暴露的东西是同一类：场景说明 + 工具名 +
// 描述 + JSON Schema。把这些写进 catalog.json 而不是 Go 字面量，理由有三：
//
//  1. 描述本身就是提示词，改动频率远高于代码，纯文本 diff 才看得清「模型可见的变化」；
//  2. 渲染层要按名字注册执行器（renderer/src/lib/agent-tools/executors），同一份 JSON
//     两边都能读，不必再手抄第二遍；
//  3. 新增工具只改一处，不会出现「Go 有、渲染层没有」的错位 —— 这正是四套后端能力
//     面不齐的根源。
//
// 约束：catalog.json 的 inputSchema 直接就是 MCP 交给模型的 JSON Schema（顶层
// type=object、additionalProperties=false），不做任何转换；数组顺序就是 tools/list
// 的顺序，不能打乱（模型看到的顺序会变，行为也会变）。

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"sync"
)

const (
	catalogSceneDesktop    = "desktop"
	catalogSceneZine       = "zine"
	catalogSceneEditor     = "editor"
	catalogSceneExtensions = "extensions"
)

type toolCatalog struct {
	Desktop    catalogScene `json:"desktop"`
	Zine       catalogScene `json:"zine"`
	Editor     catalogScene `json:"editor"`
	Extensions catalogScene `json:"extensions"`
}

type catalogScene struct {
	Instructions string        `json:"instructions"`
	Tools        []catalogTool `json:"tools"`
}

type catalogTool struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"inputSchema"`
}

//go:embed catalog.json
var toolCatalogJSON []byte

var (
	toolCatalogOnce sync.Once
	toolCatalogData map[string]catalogScene
)

func loadToolCatalog() {
	var file toolCatalog
	if err := json.Unmarshal(toolCatalogJSON, &file); err != nil {
		panic(fmt.Sprintf("mcp catalog: catalog.json 解析失败: %v", err))
	}
	toolCatalogData = map[string]catalogScene{
		catalogSceneDesktop:    file.Desktop,
		catalogSceneZine:       file.Zine,
		catalogSceneEditor:     file.Editor,
		catalogSceneExtensions: file.Extensions,
	}
	for scene, entry := range toolCatalogData {
		if len(entry.Tools) == 0 {
			panic("mcp catalog: 场景 " + scene + " 没有工具")
		}
		// catalog.json 里的 schema 是缩进格式（人要读）；下发前压回紧凑 JSON，
		// 这样模型收到的字节与手写 era 完全一致，不因排版产生无意义的 diff。
		for i := range entry.Tools {
			compacted, err := compactSchema(entry.Tools[i].InputSchema)
			if err != nil {
				panic(fmt.Sprintf("mcp catalog: 场景 %s 工具 %s 的 schema 无法压缩: %v", scene, entry.Tools[i].Name, err))
			}
			entry.Tools[i].InputSchema = compacted
		}
		toolCatalogData[scene] = entry
	}
}

func compactSchema(raw json.RawMessage) (json.RawMessage, error) {
	var buffer bytes.Buffer
	if err := json.Compact(&buffer, raw); err != nil {
		return nil, err
	}
	return json.RawMessage(buffer.Bytes()), nil
}

func catalogEntry(scene string) catalogScene {
	toolCatalogOnce.Do(loadToolCatalog)
	entry, ok := toolCatalogData[scene]
	if !ok {
		panic("mcp catalog: 未知场景 " + scene)
	}
	return entry
}

// catalogTools 返回某场景的工具目录副本：调用方拿到的是自己的切片，改不动共享数据。
func catalogTools(scene string) []MCPTool {
	entry := catalogEntry(scene)
	tools := make([]MCPTool, 0, len(entry.Tools))
	for _, tool := range entry.Tools {
		tools = append(tools, MCPTool{
			Name:        tool.Name,
			Description: tool.Description,
			InputSchema: tool.InputSchema,
		})
	}
	return tools
}

// catalogInstructions 是随 initialize 交给 Agent 的场景说明。
func catalogInstructions(scene string) string {
	return catalogEntry(scene).Instructions
}
