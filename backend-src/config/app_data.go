package config

import (
	"fmt"
	"mo-gallery-desktop/appdata"
	"os"
	"path/filepath"
)

func resolveAppDataDir() (string, error) {
	root, explicit := os.LookupEnv("EMULSION_DATA_DIR")
	if !explicit {
		base, err := os.UserConfigDir()
		if err != nil {
			return "", fmt.Errorf("resolve application data directory: %w", err)
		}
		root = filepath.Join(base, "Emulsion")
	}
	if !filepath.IsAbs(root) {
		return "", fmt.Errorf("EMULSION_DATA_DIR must be a non-empty absolute directory: %q", root)
	}
	root = filepath.Clean(root)
	if filepath.Dir(root) == root {
		return "", fmt.Errorf("EMULSION_DATA_DIR cannot be a filesystem root: %q", root)
	}
	return root, nil
}

func InitializeAppData() error {
	root, err := resolveAppDataDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return fmt.Errorf("create application data directory: %w", err)
	}
	return os.Setenv("EMULSION_DATA_DIR", root)
}

func AppDataDir() string {
	root, err := resolveAppDataDir()
	if err != nil {
		panic(err)
	}
	return root
}

func Paths() appdata.Layout {
	return appdata.New(ConfigDir())
}

func StateDir() string {
	return Paths().State
}

func WebviewDataDir() string {
	return filepath.Join(AppDataDir(), "webview2")
}
