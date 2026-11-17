//go:build !windows || !amd64

package local_library

import (
	"context"
	"image"
)

func withBufferedNativeJPEGReads(ctx context.Context, _ chan struct{}) context.Context {
	return ctx
}

func decodeNativeJPEG(ctx context.Context, path string, policy derivativeSizePolicy) (image.Image, error) {
	return nil, nil
}
