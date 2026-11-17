package local_library

import (
	"sort"
	"strings"
	"time"
)

// Serving a local-library asset used to require the library to be open: the URL
// carried the session id and the handler rejected every request whose session
// was not the current one. Those URLs are what the editor stores with a draft,
// so "can this image be displayed" silently depended on which library happened
// to be open — closing it, switching libraries or restarting the app turned the
// URL into a 404, while images dragged in from outside the library kept
// rendering from their blob: URL.
//
// A scope answers two separate questions:
//
//   - where the bytes are (a root plus the store that resolves the asset id),
//     which only needs the library to be registered;
//   - what may be done with them: the scope carries the live session when that
//     library happens to be open, because only a session may generate a missing
//     derivative or extract live-photo video (the scheduler, its budget and its
//     batched writes all belong to a session).
//
// The request names the library (`?library=<id>`); the session is never taken
// from the URL.
type assetScope struct {
	root    string
	store   *store
	session *librarySession
}

// libraryAssetScope resolves the scope of a request that carries
// ?library=<id>. The library only has to be registered (it was opened at least
// once); it does not have to be the open one. When it is open, the live session
// is reused so the request keeps its generation and live-photo abilities
// instead of resolving through a second handle.
func (m *Manager) libraryAssetScope(libraryID LibraryID) (assetScope, error) {
	if strings.TrimSpace(string(libraryID)) == "" {
		return assetScope{}, newError(ErrAssetNotFound, "资源库标识无效", nil)
	}
	record, found, err := m.registry.Find(libraryID)
	if err != nil {
		return assetScope{}, err
	}
	if !found {
		return assetScope{}, newError(ErrAssetNotFound, "资源库未登记", map[string]any{"libraryId": libraryID})
	}
	root, err := cleanRoot(record.Path)
	if err != nil {
		return assetScope{}, err
	}
	if session, sessionErr := m.currentSession(); sessionErr == nil {
		if session.ctx.Err() == nil && !sessionClosed(session.done) && sameLibraryRoot(session.root, root) {
			return assetScope{root: session.root, store: session.store, session: session}, nil
		}
	}
	database, err := m.scopedStore(root)
	if err != nil {
		return assetScope{}, err
	}
	return assetScope{root: root, store: database}, nil
}

type scopedStoreEntry struct {
	store    *store
	lastUsed time.Time
}

// maxScopedStores bounds how many closed libraries keep a SQLite handle for
// asset requests. Each handle is one connection to that library's database.
const maxScopedStores = 2

// scopedStore returns a store for a library that is not necessarily open,
// reusing the handle across requests so a grid of images does not reopen SQLite
// once per image.
//
// openStoreForUse is deliberate: a library whose schema needs an upgrade must be
// opened explicitly, because that path takes the library lock, writes a
// pre-upgrade backup and migrates. Serving a thumbnail must never trigger it.
func (m *Manager) scopedStore(root string) (*store, error) {
	m.scopedMu.Lock()
	defer m.scopedMu.Unlock()
	if entry, ok := m.scopedStores[root]; ok && entry != nil {
		entry.lastUsed = time.Now()
		return entry.store, nil
	}
	database, err := openStoreForUse(root)
	if err != nil {
		return nil, err
	}
	if m.scopedStores == nil {
		m.scopedStores = make(map[string]*scopedStoreEntry)
	}
	m.scopedStores[root] = &scopedStoreEntry{store: database, lastUsed: time.Now()}
	m.evictScopedStoresLocked()
	return database, nil
}

// releaseScopedStore closes the cached handle of one root. It is called before a
// session opens the same root so the library is never served through two
// connections at once.
func (m *Manager) releaseScopedStore(root string) {
	m.scopedMu.Lock()
	defer m.scopedMu.Unlock()
	entry, ok := m.scopedStores[root]
	if !ok {
		return
	}
	delete(m.scopedStores, root)
	_ = entry.store.Close()
}

// evictScopedStoresLocked closes the least recently used handles once the cache
// is over its limit. Callers hold scopedMu.
func (m *Manager) evictScopedStoresLocked() {
	if len(m.scopedStores) <= maxScopedStores {
		return
	}
	roots := make([]string, 0, len(m.scopedStores))
	for root := range m.scopedStores {
		roots = append(roots, root)
	}
	sort.Slice(roots, func(i, j int) bool {
		return m.scopedStores[roots[i]].lastUsed.Before(m.scopedStores[roots[j]].lastUsed)
	})
	for _, root := range roots[:len(roots)-maxScopedStores] {
		_ = m.scopedStores[root].store.Close()
		delete(m.scopedStores, root)
	}
}
