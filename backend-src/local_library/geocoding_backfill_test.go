package local_library

import (
	"context"
	"fmt"
	"net/http"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func seedLocationAsset(t *testing.T, session *librarySession, name string, latitude, longitude *float64) AssetID {
	t.Helper()
	id, _, err := session.store.upsertAsset(session.ctx, indexedFile{
		RelativePath: name, PathKey: name, FileName: name, Extension: filepath.Ext(name), Format: "jpeg",
		MimeType: "image/jpeg", PreviewStatus: "ready", MetadataStatus: "ready",
		EXIF: exifMetadata{Latitude: latitude, Longitude: longitude},
	}, "seed-location")
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func waitLocationBackfill(t *testing.T, g *Geocoder) LocationBackfillStatus {
	t.Helper()
	deadline := time.After(5 * time.Second)
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for {
		status := g.BackfillStatus()
		if status.State != "running" {
			return status
		}
		select {
		case <-deadline:
			t.Fatal("backfill did not stop")
		case <-tick.C:
		}
	}
}

func TestLocationBackfillSelectsMissingLanguageAndDeduplicates(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	g := NewGeocoder(t.TempDir())
	if err := g.SaveSettings(GeocodingSettings{APIKey: "test", Language: "en"}); err != nil {
		t.Fatal(err)
	}
	zero, lon, second, invalid := 0.0, -73.5, 1.0, 91.0
	seedLocationAsset(t, session, "a.jpg", &zero, &lon)
	seedLocationAsset(t, session, "b.jpg", &zero, &lon)
	seedLocationAsset(t, session, "c.jpg", &second, &lon)
	seedLocationAsset(t, session, "no-gps.jpg", nil, nil)
	seedLocationAsset(t, session, "invalid.jpg", &invalid, &lon)
	seedLocationAsset(t, session, "video.mp4", &second, &zero)
	trashed := seedLocationAsset(t, session, "trashed.jpg", &second, &zero)
	if _, err := session.store.db.Exec(`UPDATE assets SET availability='trashed' WHERE id=?`, trashed); err != nil {
		t.Fatal(err)
	}
	if err := session.store.saveGeocodedLocation(session.ctx, second, lon, "en", &GeocodedLocation{Formatted: "already saved"}); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int64
	g.client.Transport = geocodingTransport(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		if r.URL.Query().Get("lang") != "en" || r.URL.Query().Get("lat") != "0" {
			t.Error("wrong language or unexpected point")
		}
		return geocodingResponse(200, geocodingFixture), nil
	})
	if _, err := g.StartBackfill(manager, session.root, "zh", nil); err != nil {
		t.Fatal(err)
	}
	status := waitLocationBackfill(t, g)
	if status.State != "completed" || status.Total != 2 || status.Updated != 2 || status.Processed != 2 || status.Requests != 1 || calls.Load() != 1 || status.Language != "en" {
		t.Fatalf("wrong backfill outcome: %+v calls=%d", status, calls.Load())
	}
	if _, err := g.StartBackfill(manager, session.root, "zh", nil); err != nil {
		t.Fatal(err)
	}
	status = waitLocationBackfill(t, g)
	if status.Total != 0 || calls.Load() != 1 {
		t.Fatalf("repeat wasted requests: %+v", status)
	}
	if err := g.SaveSettings(GeocodingSettings{APIKey: "test", Language: "zh"}); err != nil {
		t.Fatal(err)
	}
	g.client.Transport = geocodingTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Query().Get("lang") != "zh" {
			t.Error("saved language was ignored")
		}
		return geocodingResponse(200, geocodingFixture), nil
	})
	if _, err := g.StartBackfill(manager, session.root, "en", nil); err != nil {
		t.Fatal(err)
	}
	status = waitLocationBackfill(t, g)
	if status.Total != 3 || status.Updated != 3 || status.Requests != 2 {
		t.Fatalf("language rows not independent: %+v", status)
	}
}

func TestLocationBackfillStopsOnFailureAndResumesMissing(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	g := NewGeocoder(t.TempDir())
	if err := g.SaveSettings(GeocodingSettings{APIKey: "test"}); err != nil {
		t.Fatal(err)
	}
	lon := 120.0
	for i := range 3 {
		lat := float64(i)
		seedLocationAsset(t, session, fmt.Sprintf("%d.jpg", i), &lat, &lon)
	}
	g.client.Transport = geocodingTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Query().Get("lat") == "1" {
			return geocodingResponse(429, "quota"), nil
		}
		return geocodingResponse(200, geocodingFixture), nil
	})
	if _, err := g.StartBackfill(manager, session.root, "zh", nil); err != nil {
		t.Fatal(err)
	}
	status := waitLocationBackfill(t, g)
	if status.State != "failed" || status.Updated != 1 || status.Requests != 2 || status.ErrorText == "" {
		t.Fatalf("quota must stop the run: %+v", status)
	}
	g.client.Transport = geocodingTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Query().Get("lat") == "0" {
			t.Error("requested saved address")
		}
		if r.URL.Query().Get("lat") == "2" {
			return geocodingResponse(200, `{"results":[]}`), nil
		}
		return geocodingResponse(200, geocodingFixture), nil
	})
	if _, err := g.StartBackfill(manager, session.root, "zh", nil); err != nil {
		t.Fatal(err)
	}
	status = waitLocationBackfill(t, g)
	if status.State != "completed" || status.Total != 2 || status.Updated != 1 || status.NotFound != 1 {
		t.Fatalf("resume: %+v", status)
	}
}

func TestLocationBackfillCancellationAndLibraryIsolation(t *testing.T) {
	for _, closeLibrary := range []bool{false, true} {
		t.Run(fmt.Sprint(closeLibrary), func(t *testing.T) {
			manager, session := newIndexedTestLibrary(t, nil)
			g := NewGeocoder(t.TempDir())
			if err := g.SaveSettings(GeocodingSettings{APIKey: "test"}); err != nil {
				t.Fatal(err)
			}
			lat, lon := 30.0, 120.0
			seedLocationAsset(t, session, "a.jpg", &lat, &lon)
			if _, err := g.StartBackfill(manager, "wrong-library", "zh", nil); err == nil {
				t.Fatal("accepted wrong library")
			}
			started := make(chan struct{})
			g.client.Transport = geocodingTransport(func(r *http.Request) (*http.Response, error) {
				close(started)
				<-r.Context().Done()
				return nil, r.Context().Err()
			})
			run, err := g.StartBackfill(manager, session.root, "zh", nil)
			if err != nil {
				t.Fatal(err)
			}
			select {
			case <-started:
			case <-time.After(3 * time.Second):
				t.Fatal("request did not start")
			}
			if err := g.SaveSettings(GeocodingSettings{APIKey: "other"}); err == nil {
				t.Fatal("settings changed during run")
			}
			if _, err := g.StartBackfill(manager, session.root, "zh", nil); err == nil {
				t.Fatal("parallel run started")
			}
			if err := g.CancelBackfill("stale-run"); err == nil {
				t.Fatal("stale cancel accepted")
			}
			if closeLibrary {
				if _, err := manager.Create(t.TempDir(), "second library", true); err != nil {
					t.Fatal(err)
				}
			} else if err := g.CancelBackfill(run.RunID); err != nil {
				t.Fatal(err)
			}
			status := waitLocationBackfill(t, g)
			if status.State != "canceled" || status.Updated != 0 {
				t.Fatalf("cancel: %+v", status)
			}
			if !closeLibrary {
				var count int
				if err := session.store.db.QueryRowContext(context.Background(), `SELECT COUNT(*) FROM geocoded_locations`).Scan(&count); err != nil || count != 0 {
					t.Fatalf("canceled data written: %d %v", count, err)
				}
			} else {
				next, err := manager.requireAvailableSession()
				if err != nil {
					t.Fatal(err)
				}
				var count int
				if err := next.store.db.QueryRow(`SELECT COUNT(*) FROM geocoded_locations`).Scan(&count); err != nil || count != 0 {
					t.Fatalf("old request wrote into new library: %d %v", count, err)
				}
			}
		})
	}
}
