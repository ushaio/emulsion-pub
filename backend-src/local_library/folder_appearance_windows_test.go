//go:build windows

package local_library

import (
	"bytes"
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
	"unicode/utf16"

	"golang.org/x/sys/windows"
)

func TestLibraryFolderAppearancePreservesExistingConfiguration(t *testing.T) {
	root := filepath.Join(t.TempDir(), "图片资源库")
	if err := prepareLibraryStructure(root); err != nil {
		t.Fatal(err)
	}
	if _, err := createManifest(root, "Library"); err != nil {
		t.Fatal(err)
	}
	text := "[.ShellClassInfo]\r\nIconFile=.bf/folder.ico\r\nIconIndex=0\r\nInfoTip=我的照片\r\n[ViewState]\r\nFolderType=Pictures\r\n"
	units := utf16.Encode([]rune(text))
	original := make([]byte, 2+len(units)*2)
	original[0], original[1] = 0xff, 0xfe
	for i, unit := range units {
		binary.LittleEndian.PutUint16(original[2+i*2:], unit)
	}
	ini := filepath.Join(root, "desktop.ini")
	if err := os.WriteFile(ini, original, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := addFolderAttributes(ini, windows.FILE_ATTRIBUTE_HIDDEN|windows.FILE_ATTRIBUTE_SYSTEM); err != nil {
		t.Fatal(err)
	}
	if err := ApplyLibraryFolderAppearance(root); err != nil {
		t.Fatal(err)
	}
	if got := folderProfileValue(ini, "IconResource"); got != libraryFolderIconResource {
		t.Fatal(got)
	}
	if got := folderProfileValue(ini, "InfoTip"); got != "我的照片" {
		t.Fatal(got)
	}
	if folderProfileValue(ini, "IconFile") != "" || folderProfileValue(ini, "IconIndex") != "" {
		t.Fatal("legacy icon still present")
	}
	backup, err := os.ReadFile(internalPath(root, "folder-style-original.ini"))
	if err != nil || !bytes.Equal(backup, original) {
		t.Fatal("original configuration not preserved", err)
	}
	updated, err := os.ReadFile(ini)
	if err != nil {
		t.Fatal(err)
	}
	// Unrelated sections survive the icon change, including UTF-16 encoding.
	decoded := make([]uint16, (len(updated)-2)/2)
	for i := range decoded {
		decoded[i] = binary.LittleEndian.Uint16(updated[2+i*2:])
	}
	if !bytes.Contains([]byte(string(utf16.Decode(decoded))), []byte("FolderType=Pictures")) {
		t.Fatal("lost view settings")
	}
	before, _ := os.Stat(ini)
	if err := ApplyLibraryFolderAppearance(root); err != nil {
		t.Fatal(err)
	}
	after, _ := os.Stat(ini)
	if !before.ModTime().Equal(after.ModTime()) {
		t.Fatal("unchanged icon rewrote desktop.ini")
	}
	if err := os.WriteFile(filepath.Join(root, "writable.txt"), []byte("ok"), 0600); err != nil {
		t.Fatal("folder customization affected writes", err)
	}
	for _, item := range []struct {
		path string
		bits uint32
	}{
		{root, windows.FILE_ATTRIBUTE_READONLY},
		{ini, windows.FILE_ATTRIBUTE_HIDDEN | windows.FILE_ATTRIBUTE_SYSTEM},
	} {
		ptr, _ := windows.UTF16PtrFromString(item.path)
		attrs, err := windows.GetFileAttributes(ptr)
		if err != nil || attrs&item.bits != item.bits {
			t.Fatal("missing Explorer attributes", err)
		}
	}
}

func TestLibraryFolderAppearanceRequiresLibrary(t *testing.T) {
	root := t.TempDir()
	if err := ApplyLibraryFolderAppearance(root); err == nil {
		t.Fatal("styled a non-library folder")
	}
	if _, err := os.Stat(filepath.Join(root, "desktop.ini")); !os.IsNotExist(err) {
		t.Fatal("modified non-library", err)
	}
}
