package local_library

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"sort"
	"strings"
	"time"

	"mo-gallery-desktop/storage_plugins"
)

const maxExtensionImages = 20000
const maxExtensionGroups = 10000
const maxExtensionTasks = 16

type LibraryExtensionTask struct {
	Parameters       map[string]any                 `json:"parameters,omitempty"`
	CreatedAt        string                         `json:"createdAt,omitempty"`
	Restored         bool                           `json:"restored,omitempty"`
	Saved            bool                           `json:"saved,omitempty"`
	PersistenceError string                         `json:"persistenceError,omitempty"`
	Locales          storage_plugins.LibraryLocales `json:"locales,omitempty"`
	ID               string                         `json:"id"`
	PluginID         string                         `json:"pluginId"`
	CommandID        string                         `json:"commandId"`
	LibraryID        string                         `json:"libraryId"`
	SessionID        string                         `json:"sessionId"`
	State            string                         `json:"state"`
	Current          int                            `json:"current"`
	Total            int                            `json:"total"`
	Message          string                         `json:"message,omitempty"`
	Error            string                         `json:"error,omitempty"`
}
type LibraryExtensionAsset struct {
	ID           string `json:"id"`
	FileName     string `json:"fileName"`
	RelativePath string `json:"relativePath"`
	ByteSize     int64  `json:"byteSize"`
	Width        int    `json:"width"`
	Height       int    `json:"height"`
	ThumbnailURL string `json:"thumbnailUrl"`
}
type LibraryExtensionGroup struct {
	Locales     storage_plugins.LibraryLocales  `json:"locales,omitempty"`
	ID          string                          `json:"id"`
	Title       string                          `json:"title,omitempty"`
	Description string                          `json:"description,omitempty"`
	Assets      []LibraryExtensionAsset         `json:"assets"`
	Metrics     []storage_plugins.LibraryMetric `json:"metrics,omitempty"`
}
type LibraryExtensionResults struct {
	Groups  []LibraryExtensionGroup `json:"groups"`
	Total   int                     `json:"total"`
	Offset  int                     `json:"offset"`
	HasMore bool                    `json:"hasMore"`
}
type libraryExtensionTask struct {
	sequence uint64
	dto      LibraryExtensionTask
	version  string
	cancel   context.CancelFunc
	groups   []storage_plugins.LibraryResultGroup
	approved map[string]extensionImageSource
}

func (m *Manager) SetLibraryExtensions(plugins *storage_plugins.Manager) {
	m.extensions = plugins
	// Populate the plugin format cache as soon as the host is wired. A library
	// session is usually not open yet, so this only fills the lookup; the
	// refresh reruns at open time (activateLibrarySession) to requeue the
	// assets the newly known formats affect.
	m.RefreshPluginPreviewFormats(context.Background())
}

// RefreshPluginPreviewFormats asks the installed image-preview plugins which
// extensions they can read, updates the process-wide lookup, and — when a
// library session is open — requeues the assets that just became images so they
// gain thumbnails and stop being treated as plain files. Extensions that lost
// their plugin simply fall back to plain files: the category is derived from the
// live lookup, so no stored row has to change.
func (m *Manager) RefreshPluginPreviewFormats(ctx context.Context) {
	if m.extensions == nil {
		return
	}
	before := pluginExtensionSet(PluginPreviewExtensions())
	SetPluginPreviewFormats(m.extensions.PreviewFormats(ctx))
	current := pluginExtensionSet(PluginPreviewExtensions())
	added := extensionSetDifference(PluginPreviewExtensions(), before)
	removed := extensionSetDifferenceFromSet(before, current)
	if len(added) == 0 && len(removed) == 0 {
		return
	}
	session, err := m.currentSession()
	if err != nil || session == nil {
		return
	}
	if len(added) > 0 {
		m.requeuePluginPreviewAssets(session, added)
	}
	if len(removed) > 0 {
		m.demotePluginPreviewAssets(session, removed)
	}
}

// demotePluginPreviewAssets handles extensions that lost their preview plugin:
// the format is no longer an image, so the rows go back to 'unavailable' and the
// thumbnails/previews that plugin produced are dropped from the cache. Without
// this the grid kept showing the thumbnails of a disabled plugin until a
// restart, because the cached derivative files do not depend on the plugin.
func (m *Manager) demotePluginPreviewAssets(session *librarySession, exts []string) {
	demotable := make([]string, 0, len(exts))
	for _, ext := range exts {
		// A built-in image extension stays an image even if a plugin also
		// declared it, so it must not be demoted.
		if IsImageExtension(ext) {
			continue
		}
		demotable = append(demotable, ext)
	}
	if len(demotable) == 0 {
		return
	}
	ids, err := session.store.demotePreviewsForExtensions(session.ctx, demotable)
	if err != nil {
		log.Printf("[local-library] demote plugin preview formats: %v", err)
		return
	}
	if len(ids) > 0 {
		session.forgetAssetDerivatives(ids...)
	}
	m.emitSessionEvent(session, "thumbnails_rebuilt")
}

// requeuePluginPreviewAssets flips the affected rows back to 'pending' so the
// next scan re-inspects them, then reschedules their thumbnails in the worker.
func (m *Manager) requeuePluginPreviewAssets(session *librarySession, exts []string) {
	if _, err := session.store.requeuePreviewsForExtensions(session.ctx, exts); err != nil {
		log.Printf("[local-library] requeue plugin preview formats: %v", err)
		return
	}
	added := pluginExtensionSet(exts)
	session.startWorker(func() {
		candidates, err := session.store.pendingThumbnailAssets(session.ctx, true)
		if err != nil {
			return
		}
		for _, candidate := range candidates {
			if sessionClosed(session.done) || session.ctx.Err() != nil {
				return
			}
			if _, ok := added[strings.ToLower(candidate.Extension)]; !ok {
				continue
			}
			source, sourceErr := session.store.derivativeSource(session.ctx, candidate.ID)
			if sourceErr != nil {
				continue
			}
			if _, err := m.reconcilePath(session.ctx, session, source.RelativePath, reconcileSourceRetry, newID(), ""); err != nil {
				continue
			}
			session.forgetAssetDerivatives(candidate.ID)
			_, _ = m.ensureThumbnail(session, candidate.ID)
		}
	})
	m.emitSessionEvent(session, "thumbnails_rebuilt")
}

func pluginExtensionSet(exts []string) map[string]struct{} {
	set := make(map[string]struct{}, len(exts))
	for _, ext := range exts {
		set[NormalizeExtension(ext)] = struct{}{}
	}
	return set
}

func extensionSetDifference(exts []string, subtract map[string]struct{}) []string {
	added := make([]string, 0, len(exts))
	for _, ext := range exts {
		normalized := NormalizeExtension(ext)
		if _, ok := subtract[normalized]; ok {
			continue
		}
		added = append(added, normalized)
	}
	return added
}

// extensionSetDifferenceFromSet returns the members of from that are not in
// subtract, sorted for deterministic ordering.
func extensionSetDifferenceFromSet(from, subtract map[string]struct{}) []string {
	removed := make([]string, 0, len(from))
	for ext := range from {
		if _, ok := subtract[ext]; ok {
			continue
		}
		removed = append(removed, ext)
	}
	sort.Strings(removed)
	return removed
}
func (m *Manager) ListLibraryExtensions() []storage_plugins.LibraryExtension {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return m.extensions.ListLibraryExtensions(ctx)
}
func (m *Manager) StartLibraryExtensionTask(pluginID, commandID string, parameters map[string]any) (LibraryExtensionTask, error) {
	session, err := m.currentSession()
	if err != nil {
		return LibraryExtensionTask{}, err
	}
	return m.startLibraryExtensionTask(session, pluginID, commandID, parameters)
}
func (m *Manager) startLibraryExtensionTask(session *librarySession, pluginID, commandID string, parameters map[string]any) (LibraryExtensionTask, error) {
	version, err := m.extensions.LibraryPluginVersion(pluginID)
	if err != nil {
		return LibraryExtensionTask{}, err
	}
	encoded, err := json.Marshal(parameters)
	if err != nil || len(encoded) > 16384 || len(parameters) > 16 || commandID == "" || len(commandID) > 64 {
		return LibraryExtensionTask{}, errors.New("invalid extension request")
	}
	// Clone caller-owned parameters before the asynchronous worker uses them.
	var params map[string]any
	_ = json.Unmarshal(encoded, &params)
	session.mu.Lock()
	if session.state != "open" || sessionClosed(session.done) || session.ctx.Err() != nil {
		session.mu.Unlock()
		return LibraryExtensionTask{}, errors.New("library session is closed")
	}
	if session.extensionTasks == nil {
		session.extensionTasks = map[string]*libraryExtensionTask{}
	}
	active := 0
	for _, t := range session.extensionTasks {
		if t.dto.State == "queued" || t.dto.State == "running" {
			active++
			if t.dto.PluginID == pluginID {
				session.mu.Unlock()
				return LibraryExtensionTask{}, errors.New("extension already running")
			}
		}
	}
	if active >= 2 {
		session.mu.Unlock()
		return LibraryExtensionTask{}, errors.New("extension concurrency limit reached")
	}
	if len(session.extensionTasks) >= maxExtensionTasks {
		// Retain at most 16 tasks. Evicted task IDs explicitly become unavailable.
		for id, t := range session.extensionTasks {
			if t.dto.State != "running" && t.dto.State != "queued" {
				delete(session.extensionTasks, id)
				break
			}
		}
	}
	ctx, cancel := context.WithTimeout(session.ctx, 10*time.Minute)
	task := &libraryExtensionTask{dto: LibraryExtensionTask{ID: newID(), PluginID: pluginID, CommandID: commandID, LibraryID: string(session.manifest.LibraryID), SessionID: session.sessionID, State: "queued", Parameters: params, CreatedAt: time.Now().UTC().Format(time.RFC3339Nano)}, version: version, cancel: cancel}
	session.extensionSequence++
	task.sequence = session.extensionSequence
	session.extensionTasks[task.dto.ID] = task
	dto := task.dto
	session.workers.Add(1)
	session.mu.Unlock()
	go func() {
		defer session.workers.Done()
		defer cancel()
		err := m.runLibraryExtension(ctx, session, task, params)
		session.mu.Lock()
		if ctx.Err() != nil || sessionClosed(session.done) {
			task.dto.State = "cancelled"
			task.groups = nil
			task.approved = nil
		} else if err != nil {
			task.dto.State = "failed"
			task.dto.Error = err.Error()
			task.groups = nil
			task.approved = nil
		} else {
			task.dto.State = "completed"
			if saveErr := saveCompletedExtensionTask(session, task); saveErr != nil {
				task.dto.PersistenceError = saveErr.Error()
			} else {
				task.dto.Saved = true
			}
		}
		if task.dto.State == "failed" || task.dto.State == "cancelled" {
			delete(session.extensionAutoScheduled, task.dto.PluginID+"\x00"+task.dto.CommandID)
		}
		session.mu.Unlock()
		m.emitSessionEvent(session, "extension_task_changed")
	}()
	return dto, nil
}
func (m *Manager) runLibraryExtension(ctx context.Context, session *librarySession, task *libraryExtensionTask, parameters map[string]any) error {
	runtime, commands, err := m.extensions.OpenLibraryRuntime(ctx, task.dto.PluginID)
	if err != nil {
		return err
	}
	defer runtime.Close()
	if runtime.Version != task.version {
		return errors.New("extension version changed")
	}
	var command *storage_plugins.LibraryCommand
	for i := range commands {
		if commands[i].ID == task.dto.CommandID {
			command = &commands[i]
			break
		}
	}
	if command == nil {
		return errors.New("unknown library command")
	}
	params, err := storage_plugins.ValidateLibraryParameters(*command, parameters)
	if err != nil {
		return err
	}
	// A removed, disabled or upgraded plugin invalidates and cancels a running task.
	monitorDone := make(chan struct{})
	defer close(monitorDone)
	go func() {
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-monitorDone:
				return
			case <-ctx.Done():
				return
			case <-ticker.C:
				session.mu.RLock()
				available := session.state == "open" && !sessionClosed(session.done)
				session.mu.RUnlock()
				if !available {
					task.cancel()
					return
				}
				v, e := m.extensions.LibraryPluginVersion(task.dto.PluginID)
				if e != nil || v != task.version {
					task.cancel()
					return
				}
			}
		}
	}()
	sources, err := session.store.extensionImages(ctx)
	if err != nil {
		return err
	}
	session.mu.Lock()
	task.dto.Parameters = params
	task.dto.State = "running"
	task.dto.Total = len(sources)
	session.mu.Unlock()
	if _, err = runtime.Run(ctx, storage_plugins.LibraryRunRequest{Phase: "start", CommandID: command.ID, Parameters: params}); err != nil {
		return err
	}
	cache := loadExtensionCache(session, task.dto.PluginID, task.version)
	nextCache := map[string]extensionCacheEntry{}
	approved := make(map[string]extensionImageSource, len(sources))
	skipped := 0
	for offset := 0; offset < len(sources); offset += 32 {
		if err = ctx.Err(); err != nil {
			return err
		}
		batch := []storage_plugins.LibraryImage{}
		for _, source := range sources[offset:min(offset+32, len(sources))] {
			if err = ctx.Err(); err != nil {
				return err
			}
			pixels, e := extensionPixels(session, source)
			if e != nil {
				skipped++
				continue
			}
			input := storage_plugins.LibraryImage{ID: source.ID, SourceVersion: source.version(), Pixels: pixels}
			if old, ok := cache[source.ID]; ok && old.SourceVersion == input.SourceVersion {
				input.Cache = old.Value
			}
			approved[source.ID] = source
			batch = append(batch, input)
		}
		var out storage_plugins.LibraryRunResponse
		if len(batch) > 0 {
			var e error
			out, e = runtime.Run(ctx, storage_plugins.LibraryRunRequest{Phase: "batch", Images: batch})
			if e != nil {
				return e
			}
		}
		if len(out.Cache) > len(batch) {
			return errors.New("extension cache count exceeded")
		}
		batchIDs := map[string]storage_plugins.LibraryImage{}
		for _, input := range batch {
			batchIDs[input.ID] = input
		}
		for id, value := range out.Cache {
			input, ok := batchIDs[id]
			if !ok || len(value) > 256 || !json.Valid(value) {
				return errors.New("invalid extension cache response")
			}
			nextCache[id] = extensionCacheEntry{SourceVersion: input.SourceVersion, Value: value}
		}
		session.mu.Lock()
		task.dto.Current = min(offset+32, len(sources))
		task.dto.Message = fmt.Sprintf("Processed %d of %d images; skipped %d unavailable thumbnails", len(approved), len(sources), skipped)
		task.dto.Locales = storage_plugins.LibraryLocales{"zh": {"message": fmt.Sprintf("已处理 %d / %d 张图片；跳过 %d 个不可用缩略图", len(approved), len(sources), skipped)}}
		session.mu.Unlock()
		m.emitSessionEvent(session, "extension_task_changed")
	}
	if len(sources) > 0 && len(approved) == 0 {
		return errors.New("all images skipped: rebuild unavailable or outdated thumbnails and retry")
	}
	out, err := runtime.Run(ctx, storage_plugins.LibraryRunRequest{Phase: "finish"})
	if err != nil {
		return err
	}
	if out.Total < 0 || out.Total > maxExtensionGroups {
		return errors.New("extension result count exceeded")
	}
	groups := make([]storage_plugins.LibraryResultGroup, 0, out.Total)
	seen := map[string]bool{}
	refs := 0
	for len(groups) < out.Total {
		page, e := runtime.Run(ctx, storage_plugins.LibraryRunRequest{Phase: "results", Offset: len(groups), Limit: 32})
		if e != nil {
			return e
		}
		if page.Total != out.Total || len(page.Groups) == 0 || len(page.Groups) > 32 || len(groups)+len(page.Groups) > out.Total {
			return errors.New("invalid extension result page")
		}
		for _, g := range page.Groups {
			if e = validateExtensionGroup(g, approved); e != nil {
				return e
			}
			if seen[g.ID] {
				return errors.New("duplicate group id")
			}
			seen[g.ID] = true
			refs += len(g.AssetIDs)
			if refs > maxExtensionImages*2 {
				return errors.New("extension result reference budget exceeded")
			}
			groups = append(groups, g)
		}
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	m.assetFileMutationMu.RLock()
	defer m.assetFileMutationMu.RUnlock()
	for _, source := range approved {
		if active, e := extensionSourceCurrent(session, source); e != nil || !active {
			return errors.New("image source changed before results were published; retry")
		}
	}
	if err = saveExtensionCache(session, task.dto.PluginID, task.version, nextCache); err != nil {
		return err
	}
	session.mu.Lock()
	task.groups = groups
	task.approved = approved
	session.mu.Unlock()
	return nil
}
func validateExtensionGroup(g storage_plugins.LibraryResultGroup, approved map[string]extensionImageSource) error {
	if err := storage_plugins.ValidateLibraryLocales(g.Locales, "title", "description"); err != nil {
		return err
	}
	if g.ID == "" || len(g.ID) > 128 || len(g.Title) > 256 || len(g.Description) > 2048 || len(g.AssetIDs) < 2 || len(g.AssetIDs) > 256 || len(g.Metrics) > 8 {
		return errors.New("invalid extension group")
	}
	seen := map[string]bool{}
	for _, id := range g.AssetIDs {
		if _, ok := approved[id]; !ok || seen[id] {
			return errors.New("unapproved or duplicate result asset")
		}
		seen[id] = true
	}
	for _, metric := range g.Metrics {
		if err := storage_plugins.ValidateLibraryLocales(metric.Locales, "label", "value"); err != nil {
			return err
		}
		if len(metric.Label) > 128 || len(metric.Value) > 256 {
			return errors.New("extension metric limit exceeded")
		}
	}
	return nil
}

// Pin a session worker while reading results so Close waits before closing its DB.
func (m *Manager) extensionTask(id string) (*librarySession, *libraryExtensionTask, error) {
	session, err := m.currentSession()
	if err != nil {
		return nil, nil, fmt.Errorf("LIBRARY_EXTENSION_TASK_UNAVAILABLE: %w", err)
	}
	session.mu.Lock()
	task := session.extensionTasks[id]
	if task == nil || session.state != "open" || sessionClosed(session.done) || task.dto.SessionID != session.sessionID {
		session.mu.Unlock()
		return nil, nil, errors.New("LIBRARY_EXTENSION_TASK_UNAVAILABLE: task is unavailable in this library session")
	}
	session.workers.Add(1)
	session.mu.Unlock()
	version, err := m.extensions.LibraryPluginVersion(task.dto.PluginID)
	if err != nil || version != task.version {
		task.cancel()
		session.workers.Done()
		return nil, nil, errors.New("LIBRARY_EXTENSION_TASK_UNAVAILABLE: task extension is unavailable or changed")
	}
	return session, task, nil
}
func (m *Manager) GetLibraryExtensionTask(id string) (LibraryExtensionTask, error) {
	session, task, err := m.extensionTask(id)
	if err != nil {
		return LibraryExtensionTask{}, err
	}
	defer session.workers.Done()
	session.mu.RLock()
	defer session.mu.RUnlock()
	return task.dto, nil
}
func (m *Manager) CancelLibraryExtensionTask(id string) error {
	session, task, err := m.extensionTask(id)
	if err != nil {
		return err
	}
	defer session.workers.Done()
	task.cancel()
	return nil
}
func (m *Manager) ListLibraryExtensionResults(id string, offset, limit int) (LibraryExtensionResults, error) {
	result := LibraryExtensionResults{Groups: []LibraryExtensionGroup{}, Offset: offset}
	if offset < 0 || limit < 1 || limit > 32 {
		return result, errors.New("result page must have nonnegative offset and limit 1..32")
	}
	session, task, err := m.extensionTask(id)
	if err != nil {
		return result, err
	}
	defer session.workers.Done()
	session.mu.RLock()
	if task.dto.State != "completed" {
		session.mu.RUnlock()
		return result, errors.New("task is not completed")
	}
	groups := append([]storage_plugins.LibraryResultGroup(nil), task.groups...)
	approved := task.approved
	session.mu.RUnlock()
	filtered := []LibraryExtensionGroup{}
	active := map[string]bool{}
	for _, g := range groups {
		group := LibraryExtensionGroup{ID: g.ID, Title: g.Title, Description: g.Description, Assets: []LibraryExtensionAsset{}, Metrics: g.Metrics, Locales: g.Locales}
		for _, id := range g.AssetIDs {
			source := approved[id]
			present, checked := active[id]
			if !checked {
				present, err = extensionSourceCurrent(session, source)
				if err != nil {
					return result, err
				}
				active[id] = present
			}
			if present {
				group.Assets = append(group.Assets, source.dto(session.manifest.LibraryID))
			}
		}
		if len(group.Assets) >= 2 {
			filtered = append(filtered, group)
		}
	}
	result.Total = len(filtered)
	if offset > result.Total {
		return result, nil
	}
	bytes := 0
	for _, group := range filtered[offset:min(offset+limit, result.Total)] {
		data, _ := json.Marshal(group)
		if bytes+len(data) > 1024*1024 {
			if len(result.Groups) == 0 {
				return result, errors.New("group payload exceeded")
			}
			break
		}
		bytes += len(data)
		result.Groups = append(result.Groups, group)
	}
	if sessionClosed(session.done) {
		return LibraryExtensionResults{}, errors.New("LIBRARY_EXTENSION_TASK_UNAVAILABLE: library session closed")
	}
	result.HasMore = offset+len(result.Groups) < result.Total
	return result, nil
}
func (m *Manager) triggerLibraryExtensions(session *librarySession) {
	session.mu.Lock()
	if session.extensionHistoryError != nil || session.extensionAutoRun || session.extensionAutoAttempts >= 3 || session.state != "open" || sessionClosed(session.done) {
		session.mu.Unlock()
		return
	}
	session.extensionAutoRun = true
	session.extensionAutoAttempts++
	if session.extensionAutoScheduled == nil {
		session.extensionAutoScheduled = map[string]bool{}
	}
	ctx, cancel := context.WithTimeout(session.ctx, 20*time.Second)
	session.extensionDiscoveryCancel = cancel
	session.workers.Add(1)
	session.mu.Unlock()
	go func() {
		defer session.workers.Done()
		defer cancel()
		defer func() {
			session.mu.Lock()
			session.extensionAutoRun = false
			session.extensionDiscoveryCancel = nil
			session.mu.Unlock()
		}()
		for _, extension := range m.extensions.ListLibraryExtensions(ctx) {
			for _, command := range extension.Commands {
				key := extension.PluginID + "\x00" + command.ID
				session.mu.Lock()
				// Completed snapshots remain history after scans; refresh is explicit.
				for _, task := range session.extensionTasks {
					if task.dto.PluginID == extension.PluginID && task.dto.CommandID == command.ID && task.dto.State == "completed" {
						if version, err := m.extensions.LibraryPluginVersion(extension.PluginID); err == nil && version == task.version {
							session.extensionAutoScheduled[key] = true
						}
					}
				}
				shouldStart := !session.extensionAutoScheduled[key] && extension.Enabled && command.AutoRunAfterScan && ctx.Err() == nil
				if shouldStart {
					// Reserve before launching: a fast failure must be able to release it.
					session.extensionAutoScheduled[key] = true
				}
				session.mu.Unlock()
				if shouldStart {
					if _, err := m.startLibraryExtensionTask(session, extension.PluginID, command.ID, nil); err != nil {
						session.mu.Lock()
						delete(session.extensionAutoScheduled, key)
						session.mu.Unlock()
					}
				}
			}
		}
	}()
}

func (m *Manager) ListLibraryExtensionTasks() ([]LibraryExtensionTask, error) {
	session, err := m.currentSession()
	if err != nil {
		return []LibraryExtensionTask{}, nil
	}
	session.mu.RLock()
	if session.extensionHistoryError != nil {
		err := session.extensionHistoryError
		session.mu.RUnlock()
		return nil, fmt.Errorf("extension history could not be restored: %w", err)
	}
	tasks := make([]*libraryExtensionTask, 0, len(session.extensionTasks))
	if session.state == "open" && !sessionClosed(session.done) {
		for _, task := range session.extensionTasks {
			tasks = append(tasks, task)
		}
	}
	session.mu.RUnlock()
	sort.Slice(tasks, func(i, j int) bool { return tasks[i].sequence > tasks[j].sequence })
	result := []LibraryExtensionTask{}
	for _, task := range tasks {
		version, e := m.extensions.LibraryPluginVersion(task.dto.PluginID)
		if e == nil && version == task.version {
			session.mu.RLock()
			result = append(result, task.dto)
			session.mu.RUnlock()
		}
	}
	return result, nil
}
func (m *Manager) SetLibraryExtensionEnabled(id string, enabled bool) error {
	if err := m.extensions.SetLibraryExtensionEnabled(id, enabled); err != nil {
		return err
	}
	if !enabled {
		if session, err := m.currentSession(); err == nil {
			session.mu.Lock()
			for _, task := range session.extensionTasks {
				if task.dto.PluginID == id {
					task.cancel()
				}
			}
			session.mu.Unlock()
		}
	}
	go m.RefreshPluginPreviewFormats(context.Background())
	return nil
}

// User-initiated host operation. No plugin RPC can call this or mutate files.
func (m *Manager) TrashLibraryExtensionAssets(taskID string, ids []string) ([]TrashResult, error) {
	if len(ids) == 0 || len(ids) > 256 {
		return nil, errors.New("select 1..256 result assets")
	}
	m.folderMutationMu.Lock()
	defer m.folderMutationMu.Unlock()
	m.assetFileMutationMu.Lock()
	defer m.assetFileMutationMu.Unlock()
	session, task, err := m.extensionTask(taskID)
	if err != nil {
		return nil, err
	}
	defer session.workers.Done()
	session.mu.RLock()
	if task.dto.State != "completed" {
		session.mu.RUnlock()
		return nil, errors.New("task is not completed")
	}
	allowed := map[string]bool{}
	for _, g := range task.groups {
		for _, id := range g.AssetIDs {
			allowed[id] = true
		}
	}
	approved := task.approved
	session.mu.RUnlock()
	selected := make([]AssetID, 0, len(ids))
	seen := map[string]bool{}
	for _, id := range ids {
		if !allowed[id] || seen[id] {
			return nil, errors.New("asset is not in this task's results")
		}
		seen[id] = true
		source := approved[id]
		active, e := extensionSourceCurrent(session, source)
		if e != nil || !active {
			return nil, errors.New("result asset changed; refresh before moving to trash")
		}
		selected = append(selected, AssetID(id))
	}
	// Check every complete group, including overlaps and items already handled.
	for _, group := range task.groups {
		retained := false
		for _, id := range group.AssetIDs {
			if seen[id] {
				continue
			}
			active, e := extensionSourceCurrent(session, approved[id])
			if e != nil {
				return nil, e
			}
			if active {
				retained = true
				break
			}
		}
		if !retained {
			return nil, errors.New("keep at least one active unselected asset in every result group")
		}
	}
	if sessionClosed(session.done) {
		return nil, errors.New("library session closed")
	}
	return m.trashAssetsInSession(session, selected)
}
