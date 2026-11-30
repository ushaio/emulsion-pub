package main

import (
	"context"
	local_library "mo-gallery-desktop/local_library"
)

func (a *App) GetLocalAnimalModels() local_library.FaceModelsStatus {
	return a.LocalLibrary.AnimalModels()
}
func (a *App) EnsureLocalAnimalModels() (local_library.FaceModelsStatus, error) {
	return a.LocalLibrary.EnsureAnimalModels(context.Background())
}
func (a *App) VerifyLocalAnimalModels() (local_library.FaceInferenceModels, error) {
	return a.LocalLibrary.VerifyAnimalModels(context.Background())
}
func (a *App) ListLocalAnimalGroups(query local_library.PeopleGroupQuery) ([]local_library.PersonGroupDTO, error) {
	return a.LocalLibrary.ListAnimalGroups(query)
}
func (a *App) StartLocalAnimalIndex() (local_library.FaceIndexStatus, error) {
	return a.LocalLibrary.StartAnimalIndex()
}
