//go:build !windows

package platformweb

import (
	"context"
	"errors"
)

func SetCaptureEnabled(enabled bool) error {
	if enabled {
		return errors.New("网页素材采集目前仅支持 Windows")
	}
	captureEnabled = false
	return nil
}

func ValidateCaptureTarget(target MediaTarget) error { return ErrCaptureTargetExpired }
func RefreshCaptureHoverAvailability()               {}
func CaptureProtocol(target MediaTarget, dispatch func(func())) ProtocolCall {
	return func(context.Context, string, any, any) error { return ErrCaptureTargetExpired }
}
