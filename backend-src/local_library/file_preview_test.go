package local_library

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"mo-gallery-desktop/storage_plugins"
)

func TestFilePreviewAssetHandler(t *testing.T) {
	manager, manifest, root := newRegisteredTestLibrary(t)
	database, err := manager.scopedStore(root)
	if err != nil {
		t.Fatal(err)
	}
	plugins, err := storage_plugins.NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	plugins.SetDeveloperMode(true)
	defer plugins.StopAll()
	source, err := filepath.Abs("../../../mo-gallery-plugin/plugins/text-preview")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := plugins.InstallPlugin(source); err != nil {
		t.Fatal(err)
	}
	manager.extensions = plugins
	path := filepath.Join(root, "readme.md")
	content := "# 标题\n\nRead only **preview**.\n"
	if err := os.WriteFile(path, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	file := inspectMedia(path, info)
	file.RelativePath, file.PathKey = "readme.md", "readme.md"
	id, _, err := database.upsertAsset(context.Background(), file, "file-preview")
	if err != nil {
		t.Fatal(err)
	}
	query := "?library=" + string(manifest.LibraryID) + "&v=" + strconv.FormatInt(info.ModTime().UnixNano(), 10)
	read := func(kind, suffix string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		manager.AssetHandler().ServeHTTP(w, httptest.NewRequest(func() string {
			if kind == "file-preview" {
				return http.MethodPost
			}
			return http.MethodGet
		}(), "/__local-library/"+kind+"/"+string(id)+suffix, strings.NewReader(`{"pluginVersion":"0.1.0","method":"preview","params":{"encoding":"auto"}}`)))
		return w
	}
	providers := read("file-preview-formats", query)
	if providers.Code != 200 || !strings.Contains(providers.Body.String(), "text-preview") {
		t.Fatalf("providers=%d %s", providers.Code, providers.Body)
	}
	response := read("file-preview", query+"&plugin=text-preview&encoding=auto")
	if response.Code != 200 {
		t.Fatalf("preview=%d %s", response.Code, response.Body)
	}
	var result struct{ Content, Kind string }
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil || result.Content != content || result.Kind != "markdown" {
		t.Fatalf("result=%#v error=%v", result, err)
	}
	if response.Header().Get("Cache-Control") != "no-store" || response.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("missing content headers")
	}
	if result := read("file-preview", "?library="+string(manifest.LibraryID)+"&v=stale&plugin=text-preview&encoding=auto"); result.Code != 409 {
		t.Fatal("stale request accepted", result.Code)
	}
	if result := read("file-preview", "?library=unknown&plugin=text-preview&encoding=auto"); result.Code != 404 {
		t.Fatal("unknown library accepted", result.Code)
	}
	if result := read("file-preview", query+"&plugin=missing&encoding=auto"); result.Code != 422 {
		t.Fatal("missing plugin accepted", result.Code)
	}
	category, err := database.assetCategory(context.Background(), id)
	if err != nil || category != CategoryFile {
		t.Fatal("text classified as media", category, err)
	}
	bytes, err := os.ReadFile(path)
	if err != nil || string(bytes) != content {
		t.Fatal("original modified", err)
	}
	if err := plugins.SetLibraryExtensionEnabled("text-preview", false); err != nil {
		t.Fatal(err)
	}
	if result := read("file-preview", query+"&plugin=text-preview&encoding=auto"); result.Code != 422 {
		t.Fatal("disabled plugin accepted", result.Code)
	}
}
