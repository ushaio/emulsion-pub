//go:build windows && amd64

package local_library

import (
	"context"
	"fmt"
	"image"
	"io"
	"os"
	"runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	wicOle32          = windows.NewLazySystemDLL("ole32.dll")
	wicInitialize     = wicOle32.NewProc("CoInitializeEx")
	wicUninitialize   = wicOle32.NewProc("CoUninitialize")
	wicCreateInstance = wicOle32.NewProc("CoCreateInstance")
	wicFactoryClass   = windows.GUID{Data1: 0xcacaf262, Data2: 0x9370, Data3: 0x4615, Data4: [8]byte{0xa1, 0x3b, 0x9f, 0x55, 0x39, 0xda, 0x4c, 0x0a}}
	wicFactoryIID     = windows.GUID{Data1: 0xec5ec8a9, Data2: 0xc395, Data3: 0x4314, Data4: [8]byte{0x9c, 0x77, 0x54, 0xd7, 0xa9, 0x35, 0xff, 0x70}}
	wicRGBA           = windows.GUID{Data1: 0xf5c7ad2d, Data2: 0x6a8d, Data3: 0x43dd, Data4: [8]byte{0xa7, 0xa8, 0xa2, 0x99, 0x35, 0x26, 0x1a, 0xe9}}
	wicJPEGContainer  = windows.GUID{Data1: 0x19e4a5aa, Data2: 0x5662, Data3: 0x4fc5, Data4: [8]byte{0xa0, 0xc0, 0x17, 0x58, 0x02, 0x8e, 0x10, 0x57}}
)

// WIC is part of Windows; no DLL distribution or cgo toolchain is required.
// Its scaler negotiates decoder-side JPEG downsampling before materializing
// pixels. Only the target-size RGBA buffer crosses into Go. COM objects stay
// on one OS thread and are released before uninitializing the apartment.
type wicObject struct{ vtable *[32]uintptr }

//go:uintptrescapes
func (object *wicObject) call(method int, args ...uintptr) error {
	args = append([]uintptr{uintptr(unsafe.Pointer(object))}, args...)
	hr, _, _ := syscall.SyscallN(object.vtable[method], args...)
	runtime.KeepAlive(object)
	if int32(hr) < 0 {
		return fmt.Errorf("WIC method %d: HRESULT 0x%08x", method, uint32(hr))
	}
	return nil
}

func (object *wicObject) release() { _ = object.call(2) }

const nativeJPEGBufferLimit = 32 * 1024 * 1024

type nativeJPEGBufferedReadsKey struct{}

// withBufferedNativeJPEGReads enables the bounded compressed-input path.
// A caller must share a buffered gate across its session, rather than create a
// fresh gate per image. Only file reads hold a slot; WIC decoding remains free
// to use the scheduler's CPU concurrency. A nil/unbuffered gate disables it.
func withBufferedNativeJPEGReads(ctx context.Context, gate chan struct{}) context.Context {
	if cap(gate) == 0 {
		return ctx
	}
	return context.WithValue(ctx, nativeJPEGBufferedReadsKey{}, gate)
}

func decodeNativeJPEG(ctx context.Context, path string, policy derivativeSizePolicy) (image.Image, error) {
	if gate, ok := ctx.Value(nativeJPEGBufferedReadsKey{}).(chan struct{}); ok {
		encoded, err := readNativeJPEGInput(ctx, path, gate)
		if err != nil {
			return nil, err
		}
		return decodeNativeJPEGInput(ctx, path, encoded, policy)
	}
	return decodeNativeJPEGFilename(ctx, path, policy)
}

// decodeNativeJPEGFilename keeps the original path available as a baseline.
func decodeNativeJPEGFilename(ctx context.Context, path string, policy derivativeSizePolicy) (image.Image, error) {
	return decodeNativeJPEGInput(ctx, path, nil, policy)
}

// readNativeJPEGInput bounds each compressed buffer without changing the
// format/size checks in WIC. Oversized and empty inputs use the filename path.
// The caller still checks the source version before and after rendering.
func readNativeJPEGInput(ctx context.Context, path string, gate chan struct{}) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	select {
	case gate <- struct{}{}:
		defer func() { <-gate }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if info.Size() <= 0 || info.Size() > nativeJPEGBufferLimit {
		return nil, nil
	}
	encoded := make([]byte, int(info.Size()))
	// Bounded, forward-only reads let cancellation stop between chunks and
	// avoid concurrent decoder seeks against several original files.
	for offset := 0; offset < len(encoded); {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		end := min(offset+256*1024, len(encoded))
		if _, err := io.ReadFull(file, encoded[offset:end]); err != nil {
			return nil, err
		}
		offset = end
	}
	// A growing source must not silently use only its previously stated size.
	var extra [1]byte
	if n, err := file.Read(extra[:]); n != 0 {
		return nil, nil
	} else if err != nil && err != io.EOF {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return encoded, nil
}

func decodeNativeJPEGInput(ctx context.Context, path string, encoded []byte, policy derivativeSizePolicy) (image.Image, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	filename, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	if len(encoded) > 0 {
		var pinned runtime.Pinner
		pinned.Pin(&encoded[0])
		// Registered before every COM release: IWICStream retains this pointer
		// until all decoder/frame/scaler/converter objects have been released.
		defer func() {
			pinned.Unpin()
			runtime.KeepAlive(encoded)
		}()
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hr, _, _ := wicInitialize.Call(0, 0)
	if int32(hr) < 0 {
		return nil, fmt.Errorf("initialize WIC: HRESULT 0x%08x", uint32(hr))
	}
	defer wicUninitialize.Call()
	var factory *wicObject
	hr, _, _ = wicCreateInstance.Call(uintptr(unsafe.Pointer(&wicFactoryClass)), 0, 1,
		uintptr(unsafe.Pointer(&wicFactoryIID)), uintptr(unsafe.Pointer(&factory)))
	if int32(hr) < 0 {
		return nil, fmt.Errorf("create WIC: HRESULT 0x%08x", uint32(hr))
	}
	defer factory.release()
	var decoder *wicObject
	if len(encoded) > 0 {
		var stream *wicObject
		// IWICImagingFactory.CreateStream and IWICStream.InitializeFromMemory.
		if err := factory.call(14, uintptr(unsafe.Pointer(&stream))); err != nil {
			return nil, err
		}
		defer stream.release()
		if err := stream.call(16, uintptr(unsafe.Pointer(&encoded[0])), uintptr(len(encoded))); err != nil {
			return nil, err
		}
		// IWICImagingFactory.CreateDecoderFromStream, metadata on demand.
		err = factory.call(4, uintptr(unsafe.Pointer(stream)), 0, 0, uintptr(unsafe.Pointer(&decoder)))
	} else {
		// IWICImagingFactory.CreateDecoderFromFilename, metadata on demand.
		err = factory.call(3, uintptr(unsafe.Pointer(filename)), 0, 0x80000000, 0, uintptr(unsafe.Pointer(&decoder)))
	}
	runtime.KeepAlive(filename)
	if err != nil {
		return nil, err
	}
	defer decoder.release()
	var container windows.GUID
	if err := decoder.call(5, uintptr(unsafe.Pointer(&container))); err != nil {
		return nil, err
	}
	if container != wicJPEGContainer {
		return nil, fmt.Errorf("native JPEG path received another image format")
	}
	var frame *wicObject
	if err := decoder.call(13, 0, uintptr(unsafe.Pointer(&frame))); err != nil {
		return nil, err
	}
	defer frame.release()
	var width, height uint32
	if err := frame.call(3, uintptr(unsafe.Pointer(&width)), uintptr(unsafe.Pointer(&height))); err != nil {
		return nil, err
	}
	if err := validateDimensions(int(width), int(height)); err != nil {
		return nil, err
	}
	targetWidth, targetHeight := derivativeTargetSize(int(width), int(height), policy)
	var scaler *wicObject
	if err := factory.call(11, uintptr(unsafe.Pointer(&scaler))); err != nil {
		return nil, err
	}
	defer scaler.release()
	// WICBitmapInterpolationModeFant integrates the source footprint when
	// shrinking, avoiding the aliasing of point/bilinear thumbnail resampling.
	if err := scaler.call(8, uintptr(unsafe.Pointer(frame)), uintptr(targetWidth), uintptr(targetHeight), 3); err != nil {
		return nil, err
	}
	var converter *wicObject
	if err := factory.call(10, uintptr(unsafe.Pointer(&converter))); err != nil {
		return nil, err
	}
	defer converter.release()
	if err := converter.call(8, uintptr(unsafe.Pointer(scaler)), uintptr(unsafe.Pointer(&wicRGBA)), 0, 0, 0, 0); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	output := image.NewRGBA(image.Rect(0, 0, targetWidth, targetHeight))
	err = converter.call(7, 0, uintptr(output.Stride), uintptr(len(output.Pix)), uintptr(unsafe.Pointer(&output.Pix[0])))
	runtime.KeepAlive(output)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return output, nil
}
