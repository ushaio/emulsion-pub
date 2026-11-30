package local_library

import (
	"context"
	"errors"
)

type LocationBackfillStatus struct {
	RunID       string `json:"runId"`
	State       string `json:"state"`
	Root        string `json:"root"`
	LibraryName string `json:"libraryName"`
	Language    string `json:"language"`
	Total       int64  `json:"total"`
	Processed   int64  `json:"processed"`
	Updated     int64  `json:"updated"`
	NotFound    int64  `json:"notFound"`
	Requests    int64  `json:"requests"`
	ErrorText   string `json:"errorText"`
}

func (m *Manager) locationSession(ctx context.Context, root string) (*librarySession, context.Context, func(), error) {
	m.mu.RLock()
	session := m.current
	if session == nil || session.root != root {
		m.mu.RUnlock()
		return nil, nil, nil, errors.New("资源库已切换或关闭，请重新打开拍摄位置设置")
	}
	session.mu.Lock()
	if session.state != "open" || sessionClosed(session.done) {
		session.mu.Unlock()
		m.mu.RUnlock()
		return nil, nil, nil, errors.New("资源库当前不可用，请稍后再试")
	}
	session.workers.Add(1)
	session.mu.Unlock()
	m.mu.RUnlock()
	workContext, cancel := context.WithCancel(ctx)
	go func() {
		select {
		case <-session.done:
			cancel()
		case <-workContext.Done():
		}
	}()
	return session, workContext, func() { cancel(); session.workers.Done() }, nil
}

func (g *Geocoder) BackfillStatus() LocationBackfillStatus {
	g.backfillMu.Lock()
	defer g.backfillMu.Unlock()
	return g.backfill
}

func (g *Geocoder) CancelBackfill(runID string) error {
	g.backfillMu.Lock()
	defer g.backfillMu.Unlock()
	if g.backfill.RunID != runID {
		return errors.New("地址补全任务已变更，请刷新后重试")
	}
	if g.backfillCancel != nil {
		g.backfillCancel()
	}
	return nil
}

func (g *Geocoder) StartBackfill(manager *Manager, root, appLanguage string, onComplete func()) (LocationBackfillStatus, error) {
	g.backfillMu.Lock()
	defer g.backfillMu.Unlock()
	if g.backfill.State == "running" {
		return g.backfill, errors.New("已有地址补全任务正在运行")
	}
	settings, err := g.Settings()
	if err != nil {
		return g.backfill, err
	}
	if settings.APIKey == "" {
		return g.backfill, errors.New("请先保存 Geoapify API Key")
	}
	language, err := settings.resultLanguage(appLanguage)
	if err != nil {
		return g.backfill, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	session, workContext, release, err := manager.locationSession(ctx, root)
	if err != nil {
		cancel()
		return g.backfill, err
	}
	status := LocationBackfillStatus{RunID: newID(), State: "running", Root: root, LibraryName: session.manifest.Name, Language: language}
	g.backfill = status
	g.backfillCancel = cancel
	go func() {
		defer release()
		defer cancel()
		g.runBackfill(workContext, session.store, settings.APIKey, status)
		if onComplete != nil {
			onComplete()
		}
	}()
	return status, nil
}

func (g *Geocoder) runBackfill(ctx context.Context, database *store, apiKey string, status LocationBackfillStatus) {
	publish := func() {
		g.backfillMu.Lock()
		g.backfill = status
		if status.State != "running" {
			g.backfillCancel = nil
		}
		g.backfillMu.Unlock()
	}
	defer func() {
		if ctx.Err() != nil {
			status.State = "canceled"
			status.ErrorText = ""
		}
		if status.State == "running" {
			status.State = "completed"
		}
		publish()
	}()
	points, err := database.missingLocations(ctx, status.Language)
	if err != nil {
		status.State = "failed"
		status.ErrorText = err.Error()
		return
	}
	for _, point := range points {
		status.Total += point.Photos
	}
	publish()
	for _, point := range points {
		if ctx.Err() != nil {
			return
		}
		location, requested, err := g.resolveStored(ctx, database, apiKey, point.Latitude, point.Longitude, status.Language)
		if requested {
			status.Requests++
		}
		if err != nil {
			status.State = "failed"
			status.ErrorText = err.Error()
			return
		}
		status.Processed += point.Photos
		if location == nil {
			status.NotFound += point.Photos
		} else {
			status.Updated += point.Photos
		}
		publish()
	}
}
