package appdata

import "path/filepath"

type Layout struct {
	Config, DB, State, Assets, Models, AIImages string
	Plugins, AgentExtensions, Runtimes          string
	Cache, Marketplace, Updates, Logs, ZineLogs string
	Workspaces, Articles, ZineWorkspace, Temp   string
}

func New(root string) Layout {
	return Layout{
		Config:          filepath.Join(root, "config"),
		DB:              filepath.Join(root, "db"),
		State:           filepath.Join(root, "state"),
		Assets:          filepath.Join(root, "assets"),
		Models:          filepath.Join(root, "assets", "models"),
		AIImages:        filepath.Join(root, "assets", "ai-images"),
		Plugins:         filepath.Join(root, "extensions", "plugin"),
		AgentExtensions: filepath.Join(root, "extensions", "agent"),
		Runtimes:        filepath.Join(root, "runtimes"),
		Cache:           filepath.Join(root, "cache"),
		Marketplace:     filepath.Join(root, "cache", "plugin-marketplace"),
		Updates:         filepath.Join(root, "cache", "updates"),
		Logs:            filepath.Join(root, "logs"),
		ZineLogs:        filepath.Join(root, "logs", "zine"),
		Workspaces:      filepath.Join(root, "workspaces"),
		Articles:        filepath.Join(root, "workspaces", "articles"),
		ZineWorkspace:   filepath.Join(root, "workspaces", "zine-agent"),
		Temp:            filepath.Join(root, ".tmp"),
	}
}
