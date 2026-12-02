package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"mo-gallery-desktop/services/mcp"
)

func TestZineMCPRequestIdentityRoundTrip(t *testing.T) {
	app := &App{}
	bridge := &zineMCPBridge{app: app, token: "capability", pending: make(map[string]chan string)}
	app.zineMCP = bridge
	previous := electronEventSink
	t.Cleanup(func() { electronEventSink = previous })
	var calls []zineMCPCall
	electronEventSink = func(name string, data any) {
		if name != "zine:mcp:request" {
			t.Errorf("unexpected event %q", name)
			return
		}
		call := data.(zineMCPCall)
		calls = append(calls, call)
		app.CompleteZineMCPCall(call.ID, `{"ok":true,"result":{}}`)
	}
	server := httptest.NewServer(http.HandlerFunc(bridge.handleToolCall))
	t.Cleanup(server.Close)
	for _, requestID := range []string{"request-a", "request-b"} {
		client := mcp.NewZineMCPHTTPClient(server.URL, "capability", requestID)
		_, err := client.CallZineMCPTool(context.Background(), "zine_read_spread", json.RawMessage(`{"requestId":"forged"}`))
		if err != nil {
			t.Fatal(err)
		}
		if call := calls[len(calls)-1]; call.RequestID != requestID || call.Tool != "zine_read_spread" {
			t.Fatalf("request identity was replaced by tool arguments: %+v", call)
		}
	}
	request := httptest.NewRequest(http.MethodPost, "/tools/call", strings.NewReader(`{"tool":"zine_read_spread","requestId":"forged","arguments":{"requestId":"forged"}}`))
	request.Header.Set("Authorization", "Bearer capability")
	response := httptest.NewRecorder()
	bridge.handleToolCall(response, request)
	if response.Code != http.StatusBadRequest || len(calls) != 2 {
		t.Fatalf("missing request identity dispatched a tool: status=%d calls=%d", response.Code, len(calls))
	}
}
