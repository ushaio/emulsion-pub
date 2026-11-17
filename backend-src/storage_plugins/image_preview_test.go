package storage_plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/jpeg"
	"os"
	"path/filepath"
	"strings"
	"testing"
)


func TestImagePreviewRejectsFractionalAndUnsafeNumbers(t *testing.T) {
	for _, text := range []string{`{"offset":1.5}`, `{"length":1e100}`, `{"width":1.5}`} {
		var result ImagePreviewRange
		if json.Unmarshal([]byte(text), &result) == nil { t.Fatalf("accepted non-integral range: %s", text) }
	}
}
func previewTestInput(t *testing.T) (*os.File, os.FileInfo, ImagePreviewRange) {
	t.Helper()
	var data bytes.Buffer
	if err := jpeg.Encode(&data, image.NewRGBA(image.Rect(0, 0, 24, 12)), nil); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "input.3fr")
	if err := os.WriteFile(path, append([]byte("prefix"), data.Bytes()...), 0600); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { f.Close() })
	info, err := f.Stat()
	if err != nil {
		t.Fatal(err)
	}
	return f, info, ImagePreviewRange{MimeType: "image/jpeg", Offset: 6, Length: int64(data.Len()), Width: 24, Height: 12}
}
func TestImagePreviewRangeValidation(t *testing.T) {
	f, info, valid := previewTestInput(t)
	if _, err := validateImagePreview(context.Background(), f, info, valid, 1<<20, 1000); err != nil {
		t.Fatal(err)
	}
	invalid := []ImagePreviewRange{valid, valid, valid, valid, valid, valid, valid}
	invalid[0].Offset = -1
	invalid[1].Offset = jsSafeInteger + 1
	invalid[2].Length = info.Size()
	invalid[3].Width++
	invalid[4].Height = 0
	invalid[5].MimeType = "text/html"
	invalid[6].Length--
	for i, result := range invalid {
		if _, err := validateImagePreview(context.Background(), f, info, result, 1<<20, 1000); err == nil {
			t.Errorf("accepted invalid range %d", i)
		}
	}
	if _, err := validateImagePreview(context.Background(), f, info, valid, 1, 1000); err == nil {
		t.Fatal("byte limit ignored")
	}
	if _, err := validateImagePreview(context.Background(), f, info, valid, 1<<20, 100); err == nil {
		t.Fatal("pixel limit ignored")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := validateImagePreview(ctx, f, info, valid, 1<<20, 1000); err == nil {
		t.Fatal("cancel ignored")
	}
	if err := os.WriteFile(f.Name(), []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := validateImagePreview(context.Background(), f, info, valid, 1<<20, 1000); err == nil {
		t.Fatal("source mutation ignored")
	}
}

type previewResponseWriter struct{ bytes.Buffer }

func (*previewResponseWriter) Close() error { return nil }
func TestImagePreviewTransferBudgetAndOwnership(t *testing.T) {
	f, info, _ := previewTestInput(t)
	output := &previewResponseWriter{}
	runtime := &pluginRuntime{stdin: output, transfers: map[string]transfer{"input": {file: f, size: info.Size(), borrowed: true, budgeted: true, remainingBytes: 6, remainingCalls: 1}}}
	call := func(offset int64, length int) rpcResponse {
		output.Reset()
		runtime.handleTransferRead(rpcRequest{ID: 1, Params: mustJSON(map[string]any{"transferId": "input", "offset": offset, "length": length})})
		var response rpcResponse
		if err := json.Unmarshal(output.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		return response
	}
	if out := call(0, 6); out.Error != nil {
		t.Fatal(out.Error)
	}
	if out := call(0, 1); out.Error == nil {
		t.Fatal("task read budget reset between calls")
	}
	runtime.cleanupTransfers()
	if _, err := f.Stat(); err != nil {
		t.Fatal("borrowed descriptor closed", err)
	}
}
func TestImagePreviewMissingProvider(t *testing.T) {
	f, _, _ := previewTestInput(t)
	m, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.ExtractImagePreview(context.Background(), f, ".3fr", 1<<20, 1000); err == nil || !strings.Contains(err.Error(), ErrorImagePreviewRequired) {
		t.Fatal(err)
	}
}

// This mock speaks the real transport and reads the actual handle supplied by
// the host, so the permission/environment/lifecycle boundary is exercised too.
func TestImagePreviewInstalledMock(t *testing.T) {
	m, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	m.SetDeveloperMode(true)
	defer m.StopAll()
	source := t.TempDir()
	manifest := `{"id":"preview-mock","version":"1.0.0","coreApiVersion":"1","runtime":{"type":"node","version":"node22","entry":"index.mjs"},"contributions":[{"domain":"image-preview","apiVersion":"1","capabilities":["preview"]}],"permissions":[]}`
	script := `import readline from 'node:readline';
const manifest = ` + manifest + `;
let extraction;
const send = x => process.stdout.write(JSON.stringify(x)+'\n');
readline.createInterface({input:process.stdin}).on('line', line => {
 const m=JSON.parse(line);
 if(m.method==='plugin.getManifest') return send({jsonrpc:'2.0',id:m.id,result:manifest});
 if(m.method==='image-preview.getFormats') return send({jsonrpc:'2.0',id:m.id,result:{formats:[{extensions:['.3fr'],format:'3fr',mimeType:'image/x-hasselblad-3fr'}]}});
 if(m.method==='image-preview.extract') {
  extraction=m;
  if(m.params.input.path || process.env.NODE_OPTIONS || process.env.MO_PREVIEW_SECRET) throw Error('leaked environment or path');
  return send({jsonrpc:'2.0',id:900,method:'host.transfer.read',params:{transferId:m.params.input.id,offset:6,length:2}});
 }
 if(m.id===900) {
  if(m.error || Buffer.from(m.result.data,'base64').toString('hex')!=='ffd8') throw Error('read failed');
  send({jsonrpc:'2.0',id:extraction.id,result:{mimeType:'image/jpeg',offset:6,length:extraction.params.input.size-6,width:24,height:12}});
 }
});`
	if err := os.WriteFile(filepath.Join(source, pluginManifestFileName), []byte(manifest), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(source, "index.mjs"), []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	p, err := m.InstallPlugin(source)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("MO_PREVIEW_SECRET", "must-not-inherit")
	f, _, _ := previewTestInput(t)
	if _, err := m.ExtractImagePreview(context.Background(), f, ".3fr", 1<<20, 1000); err != nil {
		t.Fatal(err)
	}
	active, _, err := m.openExtensionRuntime(context.Background(), p.ID, false, "image-preview")
	if err != nil { t.Fatal(err) }
	if err := m.SetLibraryExtensionEnabled(p.ID, false); err != nil {
		t.Fatal(err)
	}
	select { case <-active.runtime.closed: default: t.Fatal("disable left preview process running") }
	if _, err := m.ExtractImagePreview(context.Background(), f, ".3fr", 1<<20, 1000); err == nil || !strings.Contains(err.Error(), ErrorImagePreviewRequired) {
		t.Fatal("disabled provider used", err)
	}
	if err := m.SetLibraryExtensionEnabled(p.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := m.ExtractImagePreview(context.Background(), f, ".3fr", 1<<20, 1000); err != nil {
		t.Fatal(err)
	}
	if _, err := m.ExtractImagePreview(context.Background(), f, ".other", 1<<20, 1000); err == nil || !strings.Contains(err.Error(), ErrorImagePreviewRequired) {
		t.Fatal("extension routing ignored", err)
	}
	old, _, err := m.openExtensionRuntime(context.Background(), p.ID, false, "image-preview")
	if err != nil { t.Fatal(err) }
	if err := os.WriteFile(filepath.Join(source, pluginManifestFileName), []byte(strings.ReplaceAll(manifest, "1.0.0", "1.1.0")), 0600); err != nil { t.Fatal(err) }
	if err := os.WriteFile(filepath.Join(source, "index.mjs"), []byte(strings.ReplaceAll(script, "1.0.0", "1.1.0")), 0600); err != nil { t.Fatal(err) }
	if _, err := m.InstallPlugin(source); err != nil { t.Fatal(err) }
	select { case <-old.runtime.closed: default: t.Fatal("upgrade left old provider running") }
	if version, err := m.extensionPluginVersion(p.ID, "image-preview"); err != nil || version != "1.1.0" { t.Fatalf("stale provider: %s %v", version, err) }
	if _, err := m.ExtractImagePreview(context.Background(), f, ".3fr", 1<<20, 1000); err != nil { t.Fatal(err) }
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.libraryRuntimes) != 0 || len(m.librarySlots) != 0 {
		t.Fatal("preview runtimes leaked")
	}
}
