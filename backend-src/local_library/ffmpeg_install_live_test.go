package local_library

// 按需下载 ffmpeg 的联网验证：默认跳过，只有显式设置环境变量才真的下载一次
// （约 170MB），用来确认压缩包布局、解包、校验与缓存失效这一整条链路。
//
//	MO_GALLERY_FFMPEG_INSTALL_E2E=1 go test ./local_library -run TestInstallManagedFFmpegLive -v
//
// 下载落在临时目录（通过改写 APPDATA/HOME 让 config.ConfigDir 指过去），
// 不会污染真实的应用数据目录。

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestInstallManagedFFmpegLive(t *testing.T) {
	if os.Getenv("MO_GALLERY_FFMPEG_INSTALL_E2E") == "" {
		t.Skip("设置 MO_GALLERY_FFMPEG_INSTALL_E2E=1 才会真的下载 ffmpeg")
	}
	if runtime.GOOS != "windows" {
		t.Skip("当前只有 Windows/amd64 配了下载源")
	}

	sandbox := t.TempDir()
	t.Setenv("APPDATA", sandbox)
	t.Setenv("HOME", sandbox)
	// 别让开发机上已有的 ffmpeg 干扰：托管目录候选排在 override 之后、
	// 系统 PATH 之前，这里先把 override 清掉。
	t.Setenv("MO_GALLERY_FFMPEG", "")

	if _, err := StartFFmpegInstall(); err != nil {
		t.Fatalf("启动下载失败：%v", err)
	}

	deadline := time.Now().Add(15 * time.Minute)
	for {
		_, state, received, total, errText := ffmpegInstallSnapshot()
		if state == "installed" || state == "failed" {
			if state == "failed" {
				t.Fatalf("安装失败：%s", errText)
			}
			t.Logf("下载完成：%d / %d 字节", received, total)
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("等待安装超时，最后状态 %s（%d/%d）", state, received, total)
		}
		time.Sleep(500 * time.Millisecond)
	}

	target := managedFFmpegPath()
	if _, err := os.Stat(target); err != nil {
		t.Fatalf("托管目录里没有 ffmpeg：%v", err)
	}
	if resolved, version := ResolveFFmpegInfo(); resolved != target || version == "" {
		t.Fatalf("ResolveFFmpegInfo 没有命中刚装好的二进制：path=%q version=%q want=%q", resolved, version, target)
	}
	info, err := os.Stat(target)
	if err == nil {
		t.Logf("安装落点 %s（%.1f MB）", filepath.ToSlash(target), float64(info.Size())/(1<<20))
	}
}
