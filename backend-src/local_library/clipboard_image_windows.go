//go:build windows

package local_library

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"image"
	"image/png"
	"unsafe"

	avifcodec "github.com/gen2brain/avif"
	heiccodec "github.com/gen2brain/heic"
	"golang.org/x/sys/windows"
	_ "image/gif"
)

const (
	// cfDIB 是 Windows 剪贴板里「设备无关位图」的固定格式号；资源管理器、画图、Office
	// 都认这一条，所以它必须是主格式。
	cfDIB = 8
	// biRGB 表示未压缩的 24/32 位像素。剪贴板里的 DIB 一律按 BI_RGB 写。
	biRGB = 0
	// dibHeaderSize 是 BITMAPINFOHEADER 的字节数（不含调色板，32 位不需要）。
	dibHeaderSize = 40
	// pngClipboardFormat 是「PNG」注册格式名。Chrome / Figma / 现代编辑器优先读它，
	// 有它就能拿到带透明通道的原图，不必走 DIB 的 32bpp alpha 兼容问题。
	pngClipboardFormat = "PNG"
)

// setImageClipboard 把一份图片字节写进系统剪贴板。
//
// 同时写两条格式：CF_DIB（老软件的通用入口）与注册的「PNG」（保留透明、体积小、现代
// 应用优先）。只写其中一条会挑软件：只有 DIB 时透明图在部分 App 里会变黑底，只有 PNG 时
// 画图 / Office 又读不到。两条都写才两边都不挑。
func setImageClipboard(data []byte) error {
	source, err := decodeClipboardImage(data)
	if err != nil {
		return err
	}
	dib := imageToDIB(source)
	if len(dib) == 0 {
		return fmt.Errorf("图片尺寸无效，无法生成剪贴板位图")
	}
	var pngBuffer bytes.Buffer
	if err := png.Encode(&pngBuffer, source); err != nil {
		return fmt.Errorf("编码剪贴板 PNG 失败: %w", err)
	}

	opened, _, openErr := procOpenClipboard.Call(0)
	if opened == 0 {
		return fmt.Errorf("无法打开系统剪贴板: %w", openErr)
	}
	defer procCloseClipboard.Call()
	if emptied, _, emptyErr := procEmptyClipboard.Call(); emptied == 0 {
		return fmt.Errorf("无法清空系统剪贴板: %w", emptyErr)
	}
	if err := setClipboardMemory(cfDIB, dib); err != nil {
		return err
	}

	formatName, _ := windows.UTF16PtrFromString(pngClipboardFormat)
	format, _, formatErr := procRegisterClipboardFormatW.Call(uintptr(unsafe.Pointer(formatName)))
	if format == 0 {
		return fmt.Errorf("无法注册 PNG 剪贴板格式: %w", formatErr)
	}
	return setClipboardMemory(uint32(format), pngBuffer.Bytes())
}

// decodeClipboardImage 把任意常见图片字节解成 image.Image。
// 先走标准库的格式探测（png/jpeg/webp/tiff/gif 均已在本包注册），失败再补 AVIF / HEIC
// 两条显式解码 —— 它们在标准库里没有注册，只能手动调。
func decodeClipboardImage(data []byte) (image.Image, error) {
	if len(data) == 0 {
		return nil, fmt.Errorf("图片数据为空")
	}
	source, _, err := image.Decode(bytes.NewReader(data))
	if err == nil {
		return source, nil
	}
	if decoded, decodeErr := avifcodec.Decode(bytes.NewReader(data)); decodeErr == nil {
		return decoded, nil
	}
	if decoded, decodeErr := heiccodec.Decode(bytes.NewReader(data)); decodeErr == nil {
		return decoded, nil
	}
	return nil, fmt.Errorf("无法解码图片: %w", err)
}

// imageToDIB 把 image.Image 编成剪贴板用的 DIB：BITMAPINFOHEADER(40) + 32bpp BGRA。
//
// 高度取正数表示自底向上存行（设备无关位图的传统排布，也是接收方默认的解读方式），
// 因此这里按源图倒序逐行写入。32bpp 每像素天然 4 字节对齐，不需要再补行尾 padding。
// alpha 填满 255：绝大多数程序读 CF_DIB 时忽略 alpha，个别会参考它，填 0 会得到全透明。
func imageToDIB(source image.Image) []byte {
	bounds := source.Bounds()
	width := bounds.Dx()
	height := bounds.Dy()
	if width <= 0 || height <= 0 {
		return nil
	}
	rowSize := width * 4
	pixelBytes := rowSize * height
	buffer := make([]byte, dibHeaderSize+pixelBytes)

	binary.LittleEndian.PutUint32(buffer[0:4], dibHeaderSize)          // biSize
	binary.LittleEndian.PutUint32(buffer[4:8], uint32(int32(width)))   // biWidth
	binary.LittleEndian.PutUint32(buffer[8:12], uint32(int32(height))) // biHeight（正数 = 自底向上）
	binary.LittleEndian.PutUint16(buffer[12:14], 1)                    // biPlanes
	binary.LittleEndian.PutUint16(buffer[14:16], 32)                   // biBitCount
	binary.LittleEndian.PutUint32(buffer[16:20], biRGB)                // biCompression
	binary.LittleEndian.PutUint32(buffer[20:24], uint32(pixelBytes))   // biSizeImage

	for row := 0; row < height; row++ {
		sourceY := bounds.Min.Y + (height - 1 - row)
		rowStart := dibHeaderSize + row*rowSize
		for column := 0; column < width; column++ {
			r, g, b, a := source.At(bounds.Min.X+column, sourceY).RGBA()
			offset := rowStart + column*4
			buffer[offset] = byte(b >> 8)   // B
			buffer[offset+1] = byte(g >> 8) // G
			buffer[offset+2] = byte(r >> 8) // R
			buffer[offset+3] = byte(a >> 8) // A
		}
	}
	return buffer
}
