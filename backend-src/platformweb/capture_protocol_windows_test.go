//go:build windows

package platformweb

import (
	"sync"
	"sync/atomic"
	"testing"

	"golang.org/x/sys/windows"
)

func TestCaptureCanceledProtocolReleasesLateResource(t *testing.T) {
	for _, order := range []string{"cancel-first", "reply-first", "concurrent"} {
		t.Run(order, func(t *testing.T) {
			var released atomic.Int32
			completion := &protocolCompletion{
				reply: make(chan protocolReply, 1),
				late: func(reply protocolReply) {
					if reply.err != nil || reply.value != `{"resource":{"stream":"late-stream"}}` {
						t.Errorf("lost late resource: %+v", reply)
					}
					released.Add(1)
				},
			}
			payload, err := windows.UTF16PtrFromString(`{"resource":{"stream":"late-stream"}}`)
			if err != nil {
				t.Fatal(err)
			}
			reply := func() { completion.ProtocolCompleted(0, payload) }
			switch order {
			case "cancel-first":
				completion.abandon()
				reply()
			case "reply-first":
				reply()
				completion.abandon()
			case "concurrent":
				var workers sync.WaitGroup
				workers.Add(2)
				go func() { defer workers.Done(); reply() }()
				go func() { defer workers.Done(); completion.abandon() }()
				workers.Wait()
			}
			completion.abandon()
			if released.Load() != 1 || len(completion.reply) != 0 {
				t.Fatalf("late stream cleanup count=%d unread replies=%d", released.Load(), len(completion.reply))
			}
		})
	}
}
