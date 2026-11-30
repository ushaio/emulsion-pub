package main

import (
	"context"

	"mo-gallery-desktop/local_library"
)

func (a *App) GetLibraryLocationSettings() (local_library.GeocodingSettings, error) {
	return a.localGeocoder.Settings()
}

func (a *App) SaveLibraryLocationSettings(settings local_library.GeocodingSettings) error {
	if err := a.localGeocoder.SaveSettings(settings); err != nil {
		return err
	}
	a.emitEvent("library-location:changed", nil)
	return nil
}

func (a *App) ResolveLibraryLocation(ctx context.Context, root string, latitude, longitude float64, language string) (local_library.GeocodingResult, error) {
	return a.localGeocoder.Resolve(ctx, a.LocalLibrary, root, latitude, longitude, language)
}

func (a *App) StartLibraryLocationBackfill(root, appLanguage string) (local_library.LocationBackfillStatus, error) {
	return a.localGeocoder.StartBackfill(a.LocalLibrary, root, appLanguage, func() { a.emitEvent("library-location:changed", nil) })
}

func (a *App) GetLibraryLocationBackfillStatus() local_library.LocationBackfillStatus {
	return a.localGeocoder.BackfillStatus()
}

func (a *App) CancelLibraryLocationBackfill(runID string) error {
	return a.localGeocoder.CancelBackfill(runID)
}

func (a *App) TestLibraryLocation(ctx context.Context, apiKey, language string) (*local_library.GeocodedLocation, error) {
	return a.localGeocoder.Test(ctx, apiKey, language)
}
