package agent_runtime

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

type dshProcessFixture struct {
	Mode   string `json:"mode"`
	Marker string `json:"marker"`
}

func TestMain(main *testing.M) {
	if os.Getenv("MO_GALLERY_DSH_FIXTURE") != "1" {
		os.Exit(main.Run())
	}
	data, err := os.ReadFile(os.Args[1])
	if err != nil {
		os.Exit(2)
	}
	var fixture dshProcessFixture
	if json.Unmarshal(data, &fixture) != nil {
		os.Exit(2)
	}
	if os.Getenv("MO_GALLERY_DSH_FIXTURE_CHILD") == "1" {
		for {
			_ = os.WriteFile(fixture.Marker, []byte(strconv.FormatInt(time.Now().UnixNano(), 10)), 0600)
			time.Sleep(30 * time.Millisecond)
		}
	}
	switch fixture.Mode {
	case "resolve":
		fmt.Print(ResolveDSHRuntimeRoot("", false))
	case "after-final-error":
		fmt.Println(`{"type":"final","text":"complete answer"}`)
		fmt.Fprintln(os.Stderr, "provider error: fixture-secret")
		os.Exit(7)
	case "flood":
		for index := 0; index < 100; index++ {
			fmt.Println(`{"type":"text","text":"pending"}`)
		}
		time.Sleep(time.Minute)
	case "child":
		child := exec.Command(os.Args[0], os.Args[1])
		child.Env = append(os.Environ(), "MO_GALLERY_DSH_FIXTURE_CHILD=1")
		if err := child.Start(); err != nil {
			os.Exit(3)
		}
		for {
			if _, err := os.Stat(fixture.Marker); err == nil {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
		fmt.Println(`{"type":"text","text":"ready"}`)
		time.Sleep(time.Minute)
	default:
		fmt.Println(`{"type":"status","phase":"turn_end","reason":{"kind":"completed"}}`)
		fmt.Println(`{"type":"final","text":"complete answer"}`)
	}
	os.Exit(0)
}

func newDSHProcessFixture(test *testing.T, fixture dshProcessFixture) *dshRuntime {
	test.Helper()
	test.Setenv("MO_GALLERY_DSH_FIXTURE", "1")
	node, err := os.Executable()
	if err != nil {
		test.Fatal(err)
	}
	root := test.TempDir()
	data, err := json.Marshal(fixture)
	if err != nil {
		test.Fatal(err)
	}
	entry := filepath.Join(root, filepath.FromSlash(dshEntry))
	if err := os.MkdirAll(filepath.Dir(entry), 0700); err != nil {
		test.Fatal(err)
	}
	if err := os.WriteFile(entry, data, 0600); err != nil {
		test.Fatal(err)
	}
	digest := sha256.Sum256(data)
	manifest, err := json.Marshal(map[string]string{"version": dshVersion, "platform": dshPlatformKey(), "entry": dshEntry, "sha256": hex.EncodeToString(digest[:])})
	if err != nil {
		test.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "runtime-manifest.json"), manifest, 0600); err != nil {
		test.Fatal(err)
	}
	return NewDSHRuntime(DSHOptions{Root: root, NodePath: node, WorkspaceRoot: test.TempDir(), Home: test.TempDir(), APIKey: "fixture-secret"}).(*dshRuntime)
}

func startDSHProcessFixture(test *testing.T, backend *dshRuntime, ctx context.Context) <-chan Event {
	test.Helper()
	if err := backend.Start(ctx); err != nil {
		test.Fatal(err)
	}
	session, err := backend.NewSession(ctx, SessionOptions{})
	if err != nil {
		test.Fatal(err)
	}
	events, err := backend.Prompt(ctx, session, "fixture task")
	if err != nil {
		test.Fatal(err)
	}
	return events
}

func TestDSHRuntimeFailsAfterFinalOnUnsuccessfulExit(test *testing.T) {
	backend := newDSHProcessFixture(test, dshProcessFixture{Mode: "after-final-error"})
	defer backend.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var events []Event
	for event := range startDSHProcessFixture(test, backend, ctx) {
		events = append(events, event)
	}
	if len(events) != 2 || events[0].Kind != EventMessageFinal || events[1].Kind != EventError || strings.Contains(events[1].Error, "fixture-secret") || !strings.Contains(events[1].Error, "[redacted]") {
		test.Fatalf("failed process events = %#v", events)
	}
}

func TestDSHRuntimeCloseWithFullEventBuffer(test *testing.T) {
	backend := newDSHProcessFixture(test, dshProcessFixture{Mode: "flood"})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	events := startDSHProcessFixture(test, backend, ctx)
	deadline := time.Now().Add(3 * time.Second)
	for len(events) < cap(events) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if len(events) != cap(events) {
		test.Fatal("fixture did not fill the event buffer")
	}
	if err := backend.Close(); err != nil {
		test.Fatal(err)
	}
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		backend.mu.Lock()
		active := len(backend.sessions)
		backend.mu.Unlock()
		if active == 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	test.Fatal("close left a turn blocked on a full event buffer")
}

func TestDSHRuntimeCancelTerminatesChild(test *testing.T) {
	marker := filepath.Join(test.TempDir(), "heartbeat")
	backend := newDSHProcessFixture(test, dshProcessFixture{Mode: "child", Marker: marker})
	defer backend.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	events := startDSHProcessFixture(test, backend, ctx)
	select {
	case event := <-events:
		if event.Text != "ready" {
			test.Fatalf("child fixture did not start: %#v", event)
		}
	case <-ctx.Done():
		test.Fatal("child fixture startup timed out")
	}
	cancel()
	finished := make(chan struct{})
	go func() {
		for range events {
		}
		close(finished)
	}()
	select {
	case <-finished:
	case <-time.After(3 * time.Second):
		test.Fatal("cancel did not close the event stream")
	}
	before, err := os.ReadFile(marker)
	if err != nil {
		test.Fatal(err)
	}
	time.Sleep(150 * time.Millisecond)
	after, err := os.ReadFile(marker)
	if err != nil || string(before) != string(after) {
		test.Fatalf("child process is still running after cancellation: %v", err)
	}
}

func TestDSHRuntimeManifestValidationAndAbsoluteCLI(test *testing.T) {
	backend := newDSHProcessFixture(test, dshProcessFixture{})
	_, args, workspace, err := backend.commandSpec()
	if err != nil || !filepath.IsAbs(args[0]) || workspace != backend.options.WorkspaceRoot {
		test.Fatalf("command = %v, %q, %v", args, workspace, err)
	}
	path := filepath.Join(backend.options.Root, "runtime-manifest.json")
	original, err := os.ReadFile(path)
	if err != nil {
		test.Fatal(err)
	}
	for _, field := range []string{"version", "platform", "entry", "sha256"} {
		test.Run(field, func(test *testing.T) {
			var manifest map[string]string
			if err := json.Unmarshal(original, &manifest); err != nil {
				test.Fatal(err)
			}
			manifest[field] = "invalid"
			data, err := json.Marshal(manifest)
			if err != nil {
				test.Fatal(err)
			}
			if err := os.WriteFile(path, data, 0600); err != nil {
				test.Fatal(err)
			}
			if err := backend.Start(context.Background()); err == nil {
				test.Fatal("invalid manifest was accepted")
			}
		})
	}
}

func TestDSHRuntimeInstalledResourceLayouts(test *testing.T) {
	node, err := os.Executable()
	if err != nil {
		test.Fatal(err)
	}
	executable, err := os.ReadFile(node)
	if err != nil {
		test.Fatal(err)
	}
	suffix := filepath.Ext(node)
	for _, layout := range []struct{ name, binary, root string }{
		{"portable", "emulsion", "resources/dsh"},
		{"app-bundle", "Contents/MacOS/emulsion", "Contents/Resources/dsh"},
		{"unix-prefix-installed", "usr/bin/emulsion", "usr/lib/emulsion/dsh"},
	} {
		test.Run(layout.name, func(test *testing.T) {
			prefix := test.TempDir()
			binary := filepath.Join(prefix, filepath.FromSlash(layout.binary)) + suffix
			root := filepath.Join(prefix, filepath.FromSlash(layout.root), dshPlatformKey())
			if err := os.MkdirAll(filepath.Dir(binary), 0700); err != nil {
				test.Fatal(err)
			}
			if err := os.WriteFile(binary, executable, 0700); err != nil {
				test.Fatal(err)
			}
			if err := os.MkdirAll(root, 0700); err != nil {
				test.Fatal(err)
			}
			fixturePath := filepath.Join(prefix, "resolve.json")
			if err := os.WriteFile(fixturePath, []byte(`{"mode":"resolve"}`), 0600); err != nil {
				test.Fatal(err)
			}
			command := exec.Command(binary, fixturePath)
			command.Env = append(os.Environ(), "MO_GALLERY_DSH_FIXTURE=1", "MO_GALLERY_DSH_ROOT="+test.TempDir())
			output, err := command.Output()
			if err != nil || string(output) != root {
				test.Fatalf("resolved %q, want %q, err=%v", output, root, err)
			}
		})
	}
}
