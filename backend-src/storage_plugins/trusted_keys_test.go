package storage_plugins

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"testing"
)

func setBundledSigningKeys(test *testing.T, current, legacy, keyID string) {
	test.Helper()
	originalCurrent, originalLegacy, originalID := BundledPluginSigningPublicKey, BundledLegacyPluginSigningPublicKey, BundledPluginSigningKeyID
	test.Cleanup(func() {
		BundledPluginSigningPublicKey, BundledLegacyPluginSigningPublicKey, BundledPluginSigningKeyID = originalCurrent, originalLegacy, originalID
	})
	BundledPluginSigningPublicKey, BundledLegacyPluginSigningPublicKey, BundledPluginSigningKeyID = current, legacy, keyID
}

func TestBundledPluginSigningKeyRotation(test *testing.T) {
	current, currentPrivate, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		test.Fatal(err)
	}
	legacy, legacyPrivate, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		test.Fatal(err)
	}
	currentDER, err := x509.MarshalPKIXPublicKey(current)
	if err != nil {
		test.Fatal(err)
	}
	legacyDER, err := x509.MarshalPKIXPublicKey(legacy)
	if err != nil {
		test.Fatal(err)
	}
	setBundledSigningKeys(test, base64.StdEncoding.EncodeToString(currentDER), string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: legacyDER})), "mo-gallery-plugins-v2")
	manager := &Manager{}
	if err := manager.loadBundledPluginSigningKey(); err != nil {
		test.Fatal(err)
	}
	payload := []byte("plugin manifest fixture")
	for _, fixture := range []struct {
		keyID   string
		private ed25519.PrivateKey
	}{
		{"mo-gallery-plugins-v1", legacyPrivate},
		{"mo-gallery-plugins-v2", currentPrivate},
	} {
		signature := ed25519.Sign(fixture.private, payload)
		key := manager.trustedKeys[fixture.keyID]
		if len(key) != ed25519.PublicKeySize || !ed25519.Verify(key, payload, signature) {
			test.Errorf("signature no longer trusted for %s", fixture.keyID)
		}
	}
	if ed25519.Verify(manager.trustedKeys["mo-gallery-plugins-v2"], payload, ed25519.Sign(legacyPrivate, payload)) {
		test.Fatal("legacy key was installed under the new signing identity")
	}
}

func TestBundledPluginSigningKeysFailClosed(test *testing.T) {
	public, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		test.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(public)
	if err != nil {
		test.Fatal(err)
	}
	valid := base64.StdEncoding.EncodeToString(der)
	// Empty injection is no longer an empty trust table: the loader falls back
	// to the built-in official keys, so at least the v1 key is always present.
	// Malformed values and colliding ids still fail closed.
	for _, fixture := range []struct {
		name, current, legacy, keyID string
		wantError                    bool
		keyCount                     int
	}{
		{"empty-falls-back-to-builtin-v1", "", "", "mo-gallery-plugins-v2", false, 1},
		{"current-only-plus-builtin-v1", valid, "", "mo-gallery-plugins-v2", false, 2},
		{"legacy-only", "", valid, "mo-gallery-plugins-v2", false, 1},
		{"invalid-current", "invalid-key", valid, "mo-gallery-plugins-v2", true, 0},
		{"invalid-legacy", valid, "invalid-key", "mo-gallery-plugins-v2", true, 0},
		{"colliding-ids", valid, valid, "mo-gallery-plugins-v1", true, 0},
	} {
		test.Run(fixture.name, func(test *testing.T) {
			setBundledSigningKeys(test, fixture.current, fixture.legacy, fixture.keyID)
			manager := &Manager{}
			err := manager.loadBundledPluginSigningKey()
			if (err != nil) != fixture.wantError {
				test.Fatalf("load keys error = %v; want error %v", err, fixture.wantError)
			}
			if !fixture.wantError && len(manager.trustedKeys) != fixture.keyCount {
				test.Errorf("trusted key count = %d; want %d", len(manager.trustedKeys), fixture.keyCount)
			}
		})
	}
}

// Marketplace packages are signed with mo-gallery-plugins-v1 and must install
// on builds that received no -ldflags injection (local dev, and the 0.8.7
// Windows package that shipped without the key), so the built-in fallback has
// to register that key id with the official public key.
func TestBundledPluginSigningKeyBuiltinOfficialKey(test *testing.T) {
	manager := &Manager{}
	if err := manager.loadBundledPluginSigningKey(); err != nil {
		test.Fatal(err)
	}
	key := manager.trustedKeys["mo-gallery-plugins-v1"]
	if len(key) != ed25519.PublicKeySize {
		test.Fatalf("builtin mo-gallery-plugins-v1 key missing or wrong size: %d", len(key))
	}
	expected, err := decodeEd25519PublicKey(builtinLegacyPluginSigningPublicKey)
	if err != nil {
		test.Fatal(err)
	}
	if !bytes.Equal(key, expected) {
		test.Fatal("registered mo-gallery-plugins-v1 key does not match the built-in official key")
	}
	if len(manager.trustedKeys["mo-gallery-plugins-v2"]) != 0 {
		test.Fatal("the v2 slot must stay un-baked until v2-signed packages exist")
	}
}
