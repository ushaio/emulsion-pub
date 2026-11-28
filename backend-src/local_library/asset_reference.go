package local_library

import (
	"net/http"
	"net/url"
)

func (m *Manager) redirectCurrentDerivative(w http.ResponseWriter, r *http.Request, scope assetScope, id AssetID, variant derivativeVariant) {
	if !isOpaqueID(string(id)) {
		http.Error(w, "asset unavailable", http.StatusNotFound)
		return
	}
	source, err := scope.store.derivativeSource(r.Context(), id)
	if err != nil || source.Availability != "active" {
		http.Error(w, "asset unavailable", http.StatusNotFound)
		return
	}
	target := url.URL{
		Path: "/__local-library/" + string(variant) + "/" + string(id),
		RawQuery: url.Values{
			"library": {r.URL.Query().Get("library")},
			"v":       {derivativeCacheKey(id, source.ModifiedAtNS, source.ByteSize, variant)},
		}.Encode(),
	}
	http.Redirect(w, r, target.String(), http.StatusTemporaryRedirect)
}
