package platformweb

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strconv"
	"testing"
	"time"
)

func TestCaptureRejectsNonMediaAndPartialTypes(t *testing.T) {
	for _, fixture := range []struct{ data, mime, kind string }{
		{"<!doctype html><html>sign in", "image/png", "image"},
		{"{\"error\":401}", "video/mp4", "video"},
		{"#EXTM3U\nsegment.ts", "video/mp2t", "video"},
		{"OggS", "image/png", "image"},
	} {
		if _, err := mediaExtension([]byte(fixture.data), fixture.mime, fixture.kind); err == nil {
			t.Fatalf("accepted %q", fixture.data)
		}
	}
	for _, fixture := range []struct {
		data                  []byte
		mime, kind, extension string
	}{
		{[]byte{0xff, 0xf1, 0x50, 0x80}, "audio/aac", "audio", ".aac"},
		{[]byte("\x00\x00\x00\x18ftypisom"), "audio/mp4", "audio", ".m4a"},
	} {
		ext, err := mediaExtension(fixture.data, fixture.mime, fixture.kind)
		if err != nil || ext != fixture.extension {
			t.Fatalf("container: %s %v", ext, err)
		}
	}
}

func TestCaptureNetworkCompletenessAndCleanup(t *testing.T) {
	png, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==")
	if err != nil {
		t.Fatal(err)
	}
	for _, fixture := range []struct {
		name    string
		status  int
		headers map[string]string
		readErr error
		wantErr bool
	}{
		{"complete", 200, map[string]string{"Content-Length": strconv.Itoa(len(png))}, nil, false},
		{"partial-status", 206, nil, nil, true},
		{"range-with-success", 200, map[string]string{"Content-Range": "bytes 0-69/100"}, nil, true},
		{"short-body", 200, map[string]string{"Content-Length": strconv.Itoa(len(png) + 1)}, nil, true},
		{"large-declared-body", 200, map[string]string{"Content-Length": strconv.FormatInt(MediaMaxBytes+1, 10)}, nil, true},
		{"compressed-transfer", 200, map[string]string{"Content-Length": "12", "Content-Encoding": "gzip"}, nil, false},
		{"read-canceled", 200, nil, context.Canceled, true},
	} {
		t.Run(fixture.name, func(t *testing.T) {
			closed := 0
			call := func(ctx context.Context, method string, params any, out any) error {
				var reply any
				switch method {
				case "Network.loadNetworkResource":
					deadline, ok := ctx.Deadline()
					if !ok || time.Until(deadline) > 30*time.Second {
						t.Fatal("network startup has no idle deadline")
					}
					reply = map[string]any{"resource": map[string]any{"success": true, "httpStatusCode": fixture.status, "stream": "fixture-stream", "headers": fixture.headers}}
				case "IO.read":
					if fixture.readErr != nil {
						return fixture.readErr
					}
					reply = map[string]any{"data": base64.StdEncoding.EncodeToString(png), "base64Encoded": true, "eof": true}
				case "IO.close":
					closed++
					return nil
				default:
					t.Fatalf("unexpected method %s", method)
				}
				encoded, err := json.Marshal(reply)
				if err != nil {
					return err
				}
				return json.Unmarshal(encoded, out)
			}
			var output bytes.Buffer
			result, err := readNetworkMedia(context.Background(), MediaTarget{Kind: "image", SourceURL: "https://fixture.test/image.png"}, "selected-frame", call, &output, nil)
			if (err != nil) != fixture.wantErr {
				t.Fatalf("unexpected completeness result: %+v %v", result, err)
			}
			if closed != 1 {
				t.Fatalf("stream closed %d times", closed)
			}
			if !fixture.wantErr && !bytes.Equal(output.Bytes(), png) {
				t.Fatal("wrong complete bytes")
			}
		})
	}
}
func TestCaptureBoundedReaderCancelAndSize(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	called := false
	_, err := consumeMedia(ctx, MediaTarget{Kind: "image"}, &bytes.Buffer{}, nil, func() ([]byte, string, bool, error) { called = true; return nil, "", true, nil })
	if !errors.Is(err, context.Canceled) || called {
		t.Fatal("canceled reader performed IO")
	}
	_, err = consumeMedia(context.Background(), MediaTarget{Kind: "image"}, &bytes.Buffer{}, nil, func() ([]byte, string, bool, error) { return make([]byte, mediaChunkBytes+1), "image/png", true, nil })
	if err == nil {
		t.Fatal("oversize chunk accepted")
	}
}
func TestCaptureFrameIdentity(t *testing.T) {
	tree := mediaFrameTree{}
	tree.Frame.ID = "root"
	tree.Frame.URL = "https://example.test"
	child := mediaFrameTree{}
	child.Frame.ID = "one"
	child.Frame.URL = "https://frame.test"
	sibling := child
	sibling.Frame.ID = "two"
	tree.ChildFrames = []mediaFrameTree{child, sibling}
	if _, err := sourceFrame(tree, MediaTarget{FrameURL: child.Frame.URL}); err == nil {
		t.Fatal("ambiguous frame was guessed")
	}
	if _, err := sourceFrame(tree, MediaTarget{MainFrame: true, PageURL: "https://old.test"}); err == nil {
		t.Fatal("stale frame accepted")
	}
	frame, err := sourceFrame(tree, MediaTarget{FrameID: "two", FrameURL: child.Frame.URL})
	if err != nil || frame != "two" {
		t.Fatalf("explicit hover frame lost to same-URL sibling: %q %v", frame, err)
	}
	if _, err := sourceFrame(tree, MediaTarget{FrameID: "missing", FrameURL: child.Frame.URL}); err == nil {
		t.Fatal("missing explicit frame fell back to matching URL")
	}
	if _, err := sourceFrame(tree, MediaTarget{FrameID: "two", FrameURL: "https://old.test"}); err == nil {
		t.Fatal("navigated explicit frame accepted")
	}
	for _, target := range []MediaTarget{
		{FrameID: "two", FrameURL: child.Frame.URL + "#section"},
		{MainFrame: true, FrameURL: tree.Frame.URL + "#section"},
		{FrameURL: tree.Frame.URL + "#section"},
	} {
		if _, err := sourceFrame(tree, target); err != nil {
			t.Fatalf("fragment mismatch rejected unchanged document: %+v %v", target, err)
		}
	}
	if sameCaptureDocumentURL("https://frame.test/?account=one", "https://frame.test/?account=two#section") {
		t.Fatal("document query difference ignored")
	}
}
