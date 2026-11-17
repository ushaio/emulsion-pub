package main

import (
	"mo-gallery-desktop/local_library"
	"mo-gallery-desktop/storage_plugins"
)

func (a *App) ListLibraryExtensions() []storage_plugins.LibraryExtension {
	return a.LocalLibrary.ListLibraryExtensions()
}
func (a *App) StartLibraryExtensionTask(pluginId string, commandId string, parameters map[string]any) (local_library.LibraryExtensionTask, error) {
	return a.LocalLibrary.StartLibraryExtensionTask(pluginId, commandId, parameters)
}
func (a *App) GetLibraryExtensionTask(taskId string) (local_library.LibraryExtensionTask, error) {
	return a.LocalLibrary.GetLibraryExtensionTask(taskId)
}
func (a *App) ListLibraryExtensionResults(taskId string, offset int, limit int) (local_library.LibraryExtensionResults, error) {
	return a.LocalLibrary.ListLibraryExtensionResults(taskId, offset, limit)
}
func (a *App) CancelLibraryExtensionTask(taskId string) error {
	return a.LocalLibrary.CancelLibraryExtensionTask(taskId)
}
func (a *App) ListLibraryExtensionTasks() ([]local_library.LibraryExtensionTask, error) {
	return a.LocalLibrary.ListLibraryExtensionTasks()
}
func (a *App) SetLibraryExtensionEnabled(pluginId string, enabled bool) error {
	return a.LocalLibrary.SetLibraryExtensionEnabled(pluginId, enabled)
}
func (a *App) TrashLibraryExtensionAssets(taskId string, ids []string) ([]local_library.TrashResult, error) {
	return a.LocalLibrary.TrashLibraryExtensionAssets(taskId, ids)
}
