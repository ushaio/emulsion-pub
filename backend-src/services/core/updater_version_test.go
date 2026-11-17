package core

import (
	"context"
	"testing"
	"time"
)

func TestDesktopReleaseVersionParsing(test *testing.T) {
	for _, fixture := range []struct {
		input    string
		expected semanticVersion
	}{
		{"0.8.3", semanticVersion{major: 0, minor: 8, patch: 3}},
		{" v0.8.3.1 ", semanticVersion{major: 0, minor: 8, patch: 3, revision: 1}},
		{"v0.8.3.12-rc.1", semanticVersion{major: 0, minor: 8, patch: 3, revision: 12, prerelease: "rc.1"}},
	} {
		actual, valid := parseVersion(fixture.input)
		if !valid || actual != fixture.expected {
			test.Errorf("parseVersion(%q) = %#v, %v; want %#v", fixture.input, actual, valid, fixture.expected)
		}
	}
	for _, input := range []string{"", "0.8", "0.8.3.1.2", "0.8.3.", "0.8.3.bad", "0.8.-3.1"} {
		if _, valid := parseVersion(input); valid {
			test.Errorf("invalid release version %q was accepted", input)
		}
	}
}

func TestDesktopReleaseVersionComparison(test *testing.T) {
	for _, fixture := range []struct {
		left, right string
		expected    int
	}{
		{"0.8.3.1", "0.8.3", 1},
		{"0.8.3", "0.8.3.1", -1},
		{"0.8.3.0", "0.8.3", 0},
		{"v0.8.3.1", "0.8.3.1", 0},
		{"0.8.3.10", "0.8.3.2", 1},
		{"0.8.4", "0.8.3.99", 1},
		{"1.0.0", "0.99.99.99", 1},
		{"0.8.3.1", "0.8.3.1-rc.1", 1},
		{"0.8.3.1-rc.1", "0.8.3.1", -1},
	} {
		if actual := compareVersions(fixture.left, fixture.right); actual != fixture.expected {
			test.Errorf("compareVersions(%q, %q) = %d; want %d", fixture.left, fixture.right, actual, fixture.expected)
		}
	}
}

func TestDesktopFourComponentCachedUpdate(test *testing.T) {
	service := NewUpdateService(test.TempDir())
	service.cachedInfo = &UpdateInfo{LatestVersion: "0.8.3.1"}
	service.cachedAt = time.Now()
	for _, fixture := range []struct {
		current   string
		available bool
	}{{"v0.8.3", true}, {"0.8.3.1", false}, {"0.8.3.2", false}} {
		info, err := service.Check(context.Background(), fixture.current, false)
		if err != nil {
			test.Fatal(err)
		}
		if info.CurrentVersion != normalizeVersion(fixture.current) || info.UpdateAvailable != fixture.available {
			test.Errorf("cached update for %q = %#v", fixture.current, info)
		}
	}
}

func TestDesktopReleaseNotesExactVersion(test *testing.T) {
	body := "## v0.8.3.1\nRevision notes\n## v0.8.3\nBase notes\n## v0.8.2\nOlder notes"
	for _, fixture := range []struct{ version, expected string }{
		{"0.8.3.1", "## v0.8.3.1\nRevision notes"},
		{"0.8.3", "## v0.8.3\nBase notes"},
	} {
		if actual := releaseNotesForVersion(body, fixture.version); actual != fixture.expected {
			test.Errorf("notes for %q = %q; want %q", fixture.version, actual, fixture.expected)
		}
	}
}
