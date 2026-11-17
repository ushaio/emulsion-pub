package storage_plugins

import (
	"context"
	"math"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestLibraryParameterValidation(t *testing.T) {
	lo, hi := 0.0, 64.0
	command := LibraryCommand{ID: "compare", ResultType: "asset-groups", Parameters: []LibraryParameter{{Key: "threshold", Type: "integer", Default: 8, Minimum: &lo, Maximum: &hi}}}
	out, err := ValidateLibraryParameters(command, nil)
	if err != nil || out["threshold"] != float64(8) {
		t.Fatalf("defaults: %v %v", out, err)
	}
	for _, value := range []any{-1, 65, 1.5, "8", true, nil, math.NaN(), math.Inf(1)} {
		if _, err = ValidateLibraryParameters(command, map[string]any{"threshold": value}); err == nil {
			t.Errorf("accepted %v", value)
		}
	}
	if _, err = ValidateLibraryParameters(command, map[string]any{"unknown": 1}); err == nil {
		t.Fatal("unknown key accepted")
	}
	if err = validateLibraryCommands([]LibraryCommand{command, command}); err == nil {
		t.Fatal("duplicate command accepted")
	}
	command.ResultType = "script"
	if err = validateLibraryCommands([]LibraryCommand{command}); err == nil {
		t.Fatal("unsupported result accepted")
	}
}
func TestLibraryInstalledPluginHandshakeAndDisable(t *testing.T) {
	manager, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager.SetDeveloperMode(true)
	path, err := filepath.Abs("../../mo-gallery-plugin/plugins/image-similarity")
	if err != nil {
		t.Fatal(err)
	}
	descriptor, err := manager.InstallPlugin(path)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	runtime, commands, err := manager.OpenLibraryRuntime(ctx, descriptor.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer runtime.Close()
	if len(commands) != 1 || commands[0].Parameters[0].Default != float64(8) {
		t.Fatal(commands)
	}
	if _, err = runtime.Run(ctx, LibraryRunRequest{Phase: "object.delete"}); err == nil {
		t.Fatal("arbitrary method accepted")
	}
	if _, err = runtime.Run(ctx, LibraryRunRequest{Phase: "start", CommandID: commands[0].ID}); err != nil {
		t.Fatal(err)
	}
	if _, err = runtime.Run(ctx, LibraryRunRequest{Phase: "batch", Images: []LibraryImage{{ID: "a", SourceVersion: "v1", Pixels: make([]byte, 1024)}, {ID: "b", SourceVersion: "v1", Pixels: make([]byte, 1024)}}}); err != nil {
		t.Fatal(err)
	}
	out, err := runtime.Run(ctx, LibraryRunRequest{Phase: "finish"})
	if err != nil || out.Total != 1 {
		t.Fatalf("finish: %+v %v", out, err)
	}
	page, err := runtime.Run(ctx, LibraryRunRequest{Phase: "results", Limit: 1})
	if err != nil || len(page.Groups) != 1 {
		t.Fatalf("results: %+v %v", page, err)
	}
	second, _, err := manager.OpenLibraryRuntime(ctx, descriptor.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	listedUnderLoad := manager.ListLibraryExtensions(ctx)
	if len(listedUnderLoad) != 1 || len(listedUnderLoad[0].Commands) != 1 {
		t.Fatal("discovery blocked by long-task slots")
	}
	if err = manager.SetLibraryExtensionEnabled(descriptor.ID, false); err != nil {
		t.Fatal(err)
	}
	if _, err = manager.LibraryPluginVersion(descriptor.ID); err == nil {
		t.Fatal("disabled plugin usable")
	}
	listed := manager.ListLibraryExtensions(ctx)
	if len(listed) != 1 || listed[0].Enabled {
		t.Fatal("disabled descriptor missing")
	}
	if err = manager.SetLibraryExtensionEnabled(descriptor.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err = manager.LibraryPluginVersion(descriptor.ID); err != nil {
		t.Fatal(err)
	}
	cancelled, stop := context.WithCancel(ctx)
	stop()
	if _, err = runtime.Run(cancelled, LibraryRunRequest{Phase: "finish"}); err == nil {
		t.Fatal("cancelled RPC succeeded")
	}
	third, _, err := manager.OpenLibraryRuntime(ctx, descriptor.ID)
	if err != nil {
		t.Fatal(err)
	}
	var cleanup sync.WaitGroup
	cleanup.Add(2)
	go func() { defer cleanup.Done(); manager.StopAll() }()
	go func() { defer cleanup.Done(); _ = third.Close() }()
	cleanup.Wait()
	manager.mu.Lock()
	defer manager.mu.Unlock()
	if len(manager.libraryRuntimes) != 0 || len(manager.librarySlots) != 0 {
		t.Fatal("library runtimes survived cleanup")
	}
}
