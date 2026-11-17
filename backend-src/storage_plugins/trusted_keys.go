package storage_plugins

import (
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"strings"
)

// These values are injected by the release build with -ldflags. They stay
// injectable because the key is meant to be rotatable, but they now fall back
// to the built-in official public keys below when the injection is missing: a
// public key is not a secret (it ships inside every binary anyway), and an
// empty trust table is not "fail closed", it is "nothing installs".
//
// mo-gallery-plugins-v1 signs every package published on the plugin
// marketplace today (see mo-gallery-plugin/docs/release-playbook.md, which
// documents this key id as the desktop's hard-coded default). It must be
// trusted out of the box: the 2026-10-12 dev build and the shipped 0.8.7
// Windows package both carry no injected key at all, so installing a
// marketplace plugin fails with
// "plugin signing key is not trusted: mo-gallery-plugins-v1".
//
// The v2 slot is intentionally left un-baked until packages are actually
// signed with mo-gallery-plugins-v2; fill builtinPluginSigningPublicKey in the
// same change that publishes v2-signed packages.
//
// The bundled Node runtime no longer has a signing key: since 0.8.6 the runtime
// is either shipped inside the application package or downloaded from
// nodejs.org and verified against the official SHA-256 pinned in
// node_runtime_spec.go.
var (
	BundledPluginSigningKeyID           = "mo-gallery-plugins-v2"
	BundledPluginSigningPublicKey       string
	BundledLegacyPluginSigningPublicKey string
)

// Built-in fallbacks: base64 of the Ed25519 public keys (SPKI DER), exactly the
// form the release builds inject with -ldflags.
const (
	builtinPluginSigningPublicKey       = ""
	builtinLegacyPluginSigningPublicKey = "MCowBQYDK2VwAyEAYCJklKQnDT/r0t0QVWMFDFe2T5JXnPH7iIXy28M7ycA="
)

// signingKeyValue prefers the injected value and falls back to the built-in
// public key. An injected empty string (for example the "-X Pkg.Var=" form,
// which blanks the variable silently) also falls back.
func signingKeyValue(injected, builtin string) string {
	if strings.TrimSpace(injected) != "" {
		return injected
	}
	return builtin
}

func decodeEd25519PublicKey(value string) (ed25519.PublicKey, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil, errors.New("Ed25519 public key is empty")
	}
	der := []byte(value)
	if block, _ := pem.Decode(der); block != nil {
		der = block.Bytes
	} else {
		decoded, err := base64.StdEncoding.DecodeString(value)
		if err != nil {
			return nil, errors.New("Ed25519 public key is not valid PEM or base64")
		}
		if len(decoded) == ed25519.PublicKeySize {
			return append(ed25519.PublicKey(nil), decoded...), nil
		}
		der = decoded
	}
	parsed, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		return nil, errors.New("Ed25519 public key is invalid")
	}
	key, ok := parsed.(ed25519.PublicKey)
	if !ok || len(key) != ed25519.PublicKeySize {
		return nil, errors.New("public key is not Ed25519")
	}
	return append(ed25519.PublicKey(nil), key...), nil
}
