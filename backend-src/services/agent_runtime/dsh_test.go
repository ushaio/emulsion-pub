package agent_runtime

import (
	"context"
	"strings"
	"testing"
)

func TestDecodeDSHEventsAndFinal(t *testing.T) {
	text, ok, err := decodeDSHEvent([]byte(`{"type":"text","text":"partial"}`))
	if err != nil || !ok || text.Kind != EventMessageChunk || text.Text != "partial" {
		t.Fatalf("text event = %#v, %v, %v", text, ok, err)
	}
	final, ok, err := decodeDSHEvent([]byte(`{"type":"final","text":"complete answer"}`))
	if err != nil || !ok || final.Kind != EventMessageFinal || final.Text != "complete answer" {
		t.Fatalf("final event = %#v, %v, %v", final, ok, err)
	}
	usage, ok, err := decodeDSHEvent([]byte(`{"type":"usage","usage":{"inputTokens":2,"outputTokens":3}}`))
	if err != nil || !ok || usage.Usage.Used != 5 {
		t.Fatalf("usage event = %#v, %v, %v", usage, ok, err)
	}
}

func TestReadDSHEventsStopsWhenEmitterIsCancelled(t *testing.T) {
	var seen []Event
	_, err := readDSHEvents(strings.NewReader("{\"type\":\"text\",\"text\":\"x\"}\n"), func(event Event) bool {
		seen = append(seen, event)
		return false
	})
	if err != context.Canceled || len(seen) != 1 {
		t.Fatalf("read result = seen %d, err %v", len(seen), err)
	}
}

func TestDecodeDSHStructuredTurnReason(t *testing.T) {
	for _, reason := range []string{`{"kind":"completed"}`, `"completed"`} {
		event, ok, err := decodeDSHEvent([]byte(`{"type":"status","phase":"turn_end","reason":` + reason + `}`))
		if err != nil || ok {
			t.Fatalf("completed turn = %#v, %v, %v", event, ok, err)
		}
	}
	event, ok, err := decodeDSHEvent([]byte(`{"type":"status","phase":"turn_end","reason":{"kind":"error","error":{"code":"provider_error","message":"provider failed"}}}`))
	if err != nil || !ok || event.Kind != EventError || !strings.Contains(event.Error, "provider failed") {
		t.Fatalf("failed turn = %#v, %v, %v", event, ok, err)
	}
}

func TestReadDSHUsageAccumulatesCommittedSteps(t *testing.T) {
	input := strings.Join([]string{
		`{"type":"status","phase":"step_end","usage":{"inputTokens":2,"outputTokens":3,"totalTokens":5}}`,
		`{"type":"status","phase":"step_end","usage":{"inputTokens":7,"outputTokens":11,"totalTokens":18}}`,
		`{"type":"status","phase":"turn_end","reason":{"kind":"completed"}}`,
		`{"type":"final","text":"complete"}`,
	}, "\n")
	var events []Event
	final, err := readDSHEvents(strings.NewReader(input), func(event Event) bool { events = append(events, event); return true })
	if err != nil || !final || len(events) != 3 || events[1].Usage.InputTokens != 9 || events[1].Usage.OutputTokens != 14 || events[1].Usage.Used != 23 {
		t.Fatalf("events=%#v, final=%v, err=%v", events, final, err)
	}
}
