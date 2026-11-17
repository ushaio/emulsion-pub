package platformweb

import (
	"context"
	"errors"
	"time"
)

// MediaTarget never crosses the renderer boundary: URLs may contain credentials.
// Native custom items and validated isolated-world hover selections produce these capabilities.
type MediaTarget struct {
	ID, PageKey, AccountKey, Title, Kind, SourceURL, PageURL, FrameURL, FrameID string
	Generation                                                                  uint64
	MainFrame                                                                   bool
	Expires                                                                     time.Time
}

var ErrCaptureTargetExpired = errors.New("来源网页已变化，请重新选择素材")

// All native state and callbacks are accessed on the UI thread. Dispatch must
// enqueue work, never wait for a DevTools completion on that same thread.
var captureEnabled bool
var captureLanguage = "zh"

func SetCaptureLanguage(language string) { captureLanguage = language }

var captureSelected func(MediaTarget, string)
var captureLibraryAvailable func() bool

func SetCaptureEvents(selected func(MediaTarget, string), libraryAvailable func() bool) {
	captureSelected, captureLibraryAvailable = selected, libraryAvailable
}

func CaptureEnabled() bool { return captureEnabled }

// ProtocolCall is the small, testable transport used by the bounded reader.
type ProtocolCall func(context.Context, string, any, any) error
