package local_library

// ApplyLibraryFolderAppearance refreshes the operating system's folder icon
// for a valid Emulsion library. It does not change library assets or metadata.
func ApplyLibraryFolderAppearance(root string) error {
	clean, err := cleanRoot(root)
	if err != nil {
		return err
	}
	if _, err := readManifest(clean); err != nil {
		return err
	}
	return applyLibraryFolderAppearance(clean)
}
