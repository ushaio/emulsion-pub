package local_library

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type geocodingTransport func(*http.Request) (*http.Response, error)

func (f geocodingTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func geocodingResponse(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}
}

const geocodingFixture = `{"results":[{"formatted":"Brandenburg Gate, Berlin, Germany","result_type":"amenity","distance":8.5,"country":"Germany","country_code":"de","city":"Berlin","street":"Pariser Platz","datasource":{"attribution":"© OpenStreetMap contributors","url":"https://www.openstreetmap.org/copyright"}}]}`

func TestGeocodingSettingsAndDatabase(t *testing.T) {
	root := t.TempDir()
	manager, session := newIndexedTestLibrary(t, nil)
	g := NewGeocoder(root)
	if err := g.SaveSettings(GeocodingSettings{APIKey: "  private-test-key  "}); err != nil {
		t.Fatal(err)
	}
	stored, err := os.ReadFile(g.settingsPath)
	if err != nil || strings.Contains(string(stored), "private-test-key") {
		t.Fatalf("key must be encrypted on disk: %v", err)
	}
	calls := 0
	g.client.Transport = geocodingTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		q := r.URL.Query()
		if r.URL.Host != "api.geoapify.com" || q.Get("lat") != "0" || q.Get("lon") != "-73.5" || q.Get("apiKey") != "private-test-key" || q.Get("format") != "json" || q.Get("limit") != "1" {
			t.Error("incorrect Geoapify request parameters")
		}
		return geocodingResponse(200, geocodingFixture), nil
	})
	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			result, err := g.Resolve(context.Background(), manager, session.root, 0, -73.5, "zh")
			if err != nil || result.Location == nil || result.Location.Distance != 8.5 || result.Location.Datasource.Attribution != "© OpenStreetMap contributors" {
				t.Errorf("location or attribution lost: %+v, %v", result, err)
			}
		}()
	}
	wg.Wait()
	if calls != 1 {
		t.Fatalf("concurrent identical lookups consumed %d calls", calls)
	}
	var city, street string
	if err := session.store.db.QueryRow(`SELECT city, street FROM geocoded_locations WHERE language='zh'`).Scan(&city, &street); err != nil || city != "Berlin" || street != "Pariser Platz" {
		t.Fatalf("structured database fields: %s %s %v", city, street, err)
	}
	backup, err := manager.CreateManualBackup()
	if err != nil {
		t.Fatal(err)
	}
	backupPath, err := resolveBackupPath(session.root, backup.ID)
	if err != nil {
		t.Fatal(err)
	}
	backupDB, err := sql.Open("sqlite", "file:"+filepath.ToSlash(backupPath)+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	err = backupDB.QueryRow(`SELECT city FROM geocoded_locations WHERE language='zh'`).Scan(&city)
	_ = backupDB.Close()
	if err != nil || city != "Berlin" {
		t.Fatalf("address absent from library backup: %s %v", city, err)
	}
	if files, err := filepath.Glob(filepath.Join(root, "*.json")); err != nil || len(files) != 1 {
		t.Fatalf("only settings may use JSON: %v %v", files, err)
	}
	libraryRoot := session.root
	if err := manager.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.Open(libraryRoot); err != nil {
		t.Fatal(err)
	}
	session, err = manager.requireAvailableSession()
	if err != nil {
		t.Fatal(err)
	}
	reopened := NewGeocoder(root)
	reopened.client.Transport = geocodingTransport(func(*http.Request) (*http.Response, error) {
		t.Error("cached result must survive service restart")
		return nil, errors.New("unexpected network call")
	})
	if result, err := reopened.Resolve(context.Background(), manager, session.root, 0, -73.5, "zh"); err != nil || result.Location == nil {
		t.Fatalf("disk cache lookup: %+v, %v", result, err)
	}
	if _, err := g.Resolve(context.Background(), manager, session.root, 0, -73.5, "en"); err != nil || calls != 2 {
		t.Fatalf("language must have its own cache entry: calls=%d, %v", calls, err)
	}
	if err := g.SaveSettings(GeocodingSettings{APIKey: "private-test-key", Language: "zh"}); err != nil {
		t.Fatal(err)
	}
	if _, err := g.Resolve(context.Background(), manager, session.root, 0, -73.5, "en"); err != nil || calls != 2 {
		t.Fatalf("explicit language must override application language: %d %v", calls, err)
	}
	if err := g.SaveSettings(GeocodingSettings{}); err != nil {
		t.Fatal(err)
	}
	if result, err := g.Resolve(context.Background(), manager, session.root, 0, -73.5, "zh"); err != nil || result.Enabled || result.Location != nil || calls != 2 {
		t.Fatalf("empty key must disable cached and network lookups: %+v, %v", result, err)
	}
}

func TestGeocodingRejectsInvalidCoordinates(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	g := NewGeocoder(t.TempDir())
	for _, point := range [][2]float64{{91, 0}, {0, -181}, {math.NaN(), 0}, {0, math.Inf(1)}} {
		if _, err := g.Resolve(context.Background(), manager, session.root, point[0], point[1], "zh"); err == nil {
			t.Errorf("accepted invalid coordinates %v", point)
		}
	}
	if _, err := g.Resolve(context.Background(), manager, session.root, 0, 0, "invalid"); err == nil {
		t.Fatal("accepted unsupported language")
	}
}

func TestGeocodingFailuresDoNotCacheOrExposeSecrets(t *testing.T) {
	for _, tc := range []struct {
		name           string
		status         int
		body           string
		transportError bool
	}{
		{"unauthorized", 401, "private-test-key", false},
		{"forbidden", 403, "private-test-key", false},
		{"quota", 429, "private-test-key", false},
		{"unavailable", 503, "private-test-key", false},
		{"malformed", 200, `not json`, false},
		{"missing results", 200, `{}`, false},
		{"missing address", 200, `{"results":[{}]}`, false},
		{"network", 0, "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			manager, session := newIndexedTestLibrary(t, nil)
			g := NewGeocoder(t.TempDir())
			if err := g.SaveSettings(GeocodingSettings{APIKey: "private-test-key"}); err != nil {
				t.Fatal(err)
			}
			calls := 0
			g.client.Transport = geocodingTransport(func(*http.Request) (*http.Response, error) {
				calls++
				if calls > 1 {
					return geocodingResponse(200, geocodingFixture), nil
				}
				if tc.transportError {
					return nil, errors.New("https://api.geoapify.com/?apiKey=private-test-key")
				}
				return geocodingResponse(tc.status, tc.body), nil
			})
			if _, err := g.Resolve(context.Background(), manager, session.root, 30, 120, "zh"); err == nil || strings.Contains(err.Error(), "private-test-key") {
				t.Fatalf("missing or unredacted error: %v", err)
			}
			if result, err := g.Resolve(context.Background(), manager, session.root, 30, 120, "zh"); err != nil || result.Location == nil || calls != 2 {
				t.Fatalf("retry did not make a fresh request: %+v, %v", result, err)
			}
		})
	}
}

func TestGeocodingEmptyResultsAndCancellation(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	g := NewGeocoder(t.TempDir())
	if err := g.SaveSettings(GeocodingSettings{APIKey: "test"}); err != nil {
		t.Fatal(err)
	}
	g.client.Transport = geocodingTransport(func(*http.Request) (*http.Response, error) {
		return geocodingResponse(200, `{"results":[]}`), nil
	})
	if result, err := g.Resolve(context.Background(), manager, session.root, 0, 0, "en"); err != nil || !result.Enabled || result.Location != nil {
		t.Fatalf("empty result must not become a fabricated location: %+v, %v", result, err)
	}
	g.gate <- struct{}{}
	ctx, cancel := context.WithTimeout(context.Background(), time.Millisecond)
	defer cancel()
	if _, err := g.Resolve(ctx, manager, session.root, 0, 0, "en"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("queued request ignored cancellation: %v", err)
	}
	<-g.gate
}
