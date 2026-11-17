//go:build windows

package local_library

import (
	"bytes"
	_ "embed"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

//go:embed assets/emulsion-folder.ico
var libraryFolderIcon []byte

const libraryFolderIconName = "emulsion-folder-v1.ico"
const libraryFolderIconResource = `.mo-gallery\emulsion-folder-v1.ico,0`

var (
	folderAppearanceMu sync.Mutex
	profileKernel      = windows.NewLazySystemDLL("kernel32.dll")
	readFolderProfile  = profileKernel.NewProc("GetPrivateProfileStringW")
	writeFolderProfile = profileKernel.NewProc("WritePrivateProfileStringW")
	folderShellNotify  = windows.NewLazySystemDLL("shell32.dll").NewProc("SHChangeNotify")
)

func folderProfileValue(path, key string) string {
	section, _ := windows.UTF16PtrFromString(".ShellClassInfo")
	entry, _ := windows.UTF16PtrFromString(key)
	filename, _ := windows.UTF16PtrFromString(path)
	buffer := make([]uint16, 1024)
	readFolderProfile.Call(uintptr(unsafe.Pointer(section)), uintptr(unsafe.Pointer(entry)), 0,
		uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)), uintptr(unsafe.Pointer(filename)))
	return windows.UTF16ToString(buffer)
}

func setFolderProfile(path, key string, value *string) error {
	section, _ := windows.UTF16PtrFromString(".ShellClassInfo")
	entry, _ := windows.UTF16PtrFromString(key)
	filename, _ := windows.UTF16PtrFromString(path)
	var text *uint16
	if value != nil {
		text, _ = windows.UTF16PtrFromString(*value)
	}
	ok, _, err := writeFolderProfile.Call(uintptr(unsafe.Pointer(section)), uintptr(unsafe.Pointer(entry)),
		uintptr(unsafe.Pointer(text)), uintptr(unsafe.Pointer(filename)))
	if ok == 0 {
		return fmt.Errorf("update folder icon profile: %w", err)
	}
	return nil
}

func addFolderAttributes(path string, bits uint32) (bool, error) {
	pointer, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return false, err
	}
	attributes, err := windows.GetFileAttributes(pointer)
	if err != nil {
		return false, err
	}
	if attributes&bits == bits {
		return false, nil
	}
	return true, windows.SetFileAttributes(pointer, attributes|bits)
}

func applyLibraryFolderAppearance(root string) error {
	folderAppearanceMu.Lock()
	defer folderAppearanceMu.Unlock()
	iniPath := filepath.Join(root, "desktop.ini")
	// Cosmetic updates must not follow redirected metadata files.
	for _, path := range []string{internalPath(root), iniPath, internalPath(root, libraryFolderIconName)} {
		pointer, err := windows.UTF16PtrFromString(path)
		if err != nil {
			return err
		}
		attrs, err := windows.GetFileAttributes(pointer)
		if errors.Is(err, windows.ERROR_FILE_NOT_FOUND) || errors.Is(err, windows.ERROR_PATH_NOT_FOUND) {
			continue
		}
		if err != nil {
			return err
		}
		if attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return fmt.Errorf("folder appearance path is redirected: %s", path)
		}
	}
	iconPath := internalPath(root, libraryFolderIconName)
	icon, err := os.ReadFile(iconPath)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	changed := !bytes.Equal(icon, libraryFolderIcon)
	if changed {
		if err := os.WriteFile(iconPath, libraryFolderIcon, 0600); err != nil {
			return err
		}
	}
	if folderProfileValue(iniPath, "IconResource") != libraryFolderIconResource ||
		folderProfileValue(iniPath, "IconFile") != "" || folderProfileValue(iniPath, "IconIndex") != "" {
		original, err := os.ReadFile(iniPath)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if err == nil {
			// Keep the first original configuration (including another app's
			// icon) so it can be restored without touching that app's files.
			backup, backupErr := os.OpenFile(internalPath(root, "folder-style-original.ini"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
			if backupErr == nil {
				_, writeErr := backup.Write(original)
				closeErr := backup.Close()
				if writeErr != nil {
					return writeErr
				}
				if closeErr != nil {
					return closeErr
				}
			} else if !errors.Is(backupErr, os.ErrExist) {
				return backupErr
			}
		}
		if len(original) == 0 {
			original = []byte{0xff, 0xfe}
		}
		temp := internalPath(root, "folder-style-"+newID()+".ini")
		defer os.Remove(temp)
		if err := os.WriteFile(temp, original, 0600); err != nil {
			return err
		}
		resource := libraryFolderIconResource
		if err := setFolderProfile(temp, "IconResource", &resource); err != nil {
			return err
		}
		if err := setFolderProfile(temp, "IconFile", nil); err != nil {
			return err
		}
		if err := setFolderProfile(temp, "IconIndex", nil); err != nil {
			return err
		}
		if err := os.Rename(temp, iniPath); err != nil {
			return err
		}
		changed = true
	}
	iniChanged, err := addFolderAttributes(iniPath, windows.FILE_ATTRIBUTE_HIDDEN|windows.FILE_ATTRIBUTE_SYSTEM)
	if err != nil {
		return err
	}
	// For directories, READONLY is Explorer's customization flag; it does not
	// change ACLs or prevent applications from writing files inside the library.
	rootChanged, err := addFolderAttributes(root, windows.FILE_ATTRIBUTE_READONLY)
	if err != nil {
		return err
	}
	if changed || iniChanged || rootChanged {
		pointer, _ := windows.UTF16PtrFromString(root)
		// SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT; no global cache reset.
		folderShellNotify.Call(0x2000, 0x2005, uintptr(unsafe.Pointer(pointer)), 0)
	}
	return nil
}
