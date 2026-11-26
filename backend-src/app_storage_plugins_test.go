package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPluginSelectorsUseElectronDialog(t *testing.T) {
	previous := electronCallbackBase
	t.Cleanup(func() { electronCallbackBase = previous })
	var options map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Kind    string         `json:"kind"`
			Options map[string]any `json:"options"`
		}
		if r.URL.Path != "/dialog" || json.NewDecoder(r.Body).Decode(&payload) != nil || payload.Kind != "openFile" {
			http.Error(w, "unexpected dialog request", 400)
			return
		}
		options = payload.Options
		_ = json.NewEncoder(w).Encode(map[string]any{"paths": []string{"chosen-plugin"}})
	}))
	defer server.Close()
	electronCallbackBase = server.URL
	app := &App{}
	path, err := app.SelectDesktopStoragePluginPackage()
	if err != nil || path != "chosen-plugin" || options["canChooseFiles"] != true {
		t.Fatalf("package: %q %v %#v", path, err, options)
	}
	path, err = app.SelectDesktopStoragePluginManifest()
	if err != nil || path != "chosen-plugin" || options["canChooseDirectories"] != true || options["canChooseFiles"] != false {
		t.Fatalf("directory: %q %v %#v", path, err, options)
	}
}
