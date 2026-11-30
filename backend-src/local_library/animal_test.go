package local_library

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"mo-gallery-desktop/storage_plugins"
)

type animalLibraryAPI interface {
	ListAnimalGroups(PeopleGroupQuery) ([]PersonGroupDTO, error)
	StartAnimalIndex() (FaceIndexStatus, error)
	AnimalModels() FaceModelsStatus
	EnsureAnimalModels(context.Context) (FaceModelsStatus, error)
	VerifyAnimalModels(context.Context) (FaceInferenceModels, error)
}

type fakeAnimalEngine struct {
	*fakeFaceEngine
	animalMu sync.Mutex
	calls    int
	specs    *storage_plugins.FacesModelSpecs
	analyze  func(context.Context, storage_plugins.FacesImage) (storage_plugins.AnimalsAnalyzeResult, error)
}

func (e *fakeAnimalEngine) AnimalModelSpecs(context.Context) (storage_plugins.FacesModelSpecs, error) {
	if e.specs != nil {
		return *e.specs, nil
	}
	return storage_plugins.FacesModelSpecs{Protocol: 1, Engine: storage_plugins.FacesEngine{Name: "emulsion-animals", Version: "1"}, Models: []storage_plugins.FacesModelSpec{
		{ID: "rfdetr-nano", Kind: "detector", Version: "det-sha", File: "animal_detector.onnx", SizeBytes: 1, SHA256: strings.Repeat("a", 64), License: "Apache-2.0", Source: "https://example.test/detector"},
		{ID: "pet-recognition-base", Kind: "recognizer", Version: "rec-sha", File: "animal_recognizer.onnx", SizeBytes: 1, SHA256: strings.Repeat("b", 64), License: "Apache-2.0", Source: "https://example.test/recognizer"},
	}}, nil
}

func (e *fakeAnimalEngine) AnalyzeAnimals(ctx context.Context, image storage_plugins.FacesImage, threshold float64) (storage_plugins.AnimalsAnalyzeResult, error) {
	e.animalMu.Lock()
	e.calls++
	e.animalMu.Unlock()
	if threshold != 0.7 {
		return storage_plugins.AnimalsAnalyzeResult{}, fmt.Errorf("unexpected score threshold %v", threshold)
	}
	if e.analyze != nil {
		return e.analyze(ctx, image)
	}
	vector := make([]float32, 512)
	vector[0] = 1
	return storage_plugins.AnimalsAnalyzeResult{Width: image.Width, Height: image.Height, Animals: []storage_plugins.AnimalDetection{
		{Species: "cat", Score: 0.9, X: 0, Y: 0, Width: 20, Height: 20, Embedding: vector},
		{Species: "dog", Score: 0.9, X: 30, Y: 30, Width: 20, Height: 20, Embedding: vector},
	}}, nil
}
func (e *fakeAnimalEngine) count() int { e.animalMu.Lock(); defer e.animalMu.Unlock(); return e.calls }

func animalTestAPI(t *testing.T, m *Manager) animalLibraryAPI {
	t.Helper()
	api, ok := any(m).(animalLibraryAPI)
	if !ok {
		t.Fatal("animal individual indexing is not exposed by the library")
	}
	return api
}
func animalTestLibrary(t *testing.T, images int) (*Manager, *librarySession, *fakeAnimalEngine, []AssetID) {
	t.Helper()
	m, s := newIndexedTestLibrary(t, nil)
	engine := &fakeAnimalEngine{fakeFaceEngine: &fakeFaceEngine{}}
	m.SetFaceInference(func(context.Context) (FaceInferenceEngine, func(), error) {
		return engine, func() { _ = engine.Close() }, nil
	}, t.TempDir())
	specs, err := engine.AnimalModelSpecs(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for i := range specs.Models {
		data := []byte{byte('a' + i)}
		sum := sha256.Sum256(data)
		specs.Models[i].SHA256 = hex.EncodeToString(sum[:])
		if err := os.WriteFile(filepath.Join(m.faceModelsDir, specs.Models[i].File), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	engine.specs = &specs
	for _, r := range []faceModelRecord{
		{ID: "rfdetr-nano", Kind: "animal-detector", Version: "det-sha"},
		{ID: "pet-recognition-base", Kind: "animal-recognizer", Version: "rec-sha"},
		{ID: "sface", Kind: "recognizer", Version: "2021dec"},
		{ID: "yunet", Kind: "detector", Version: "2026may"},
	} {
		if err := s.store.upsertFaceModel(s.ctx, r); err != nil {
			t.Fatal(err)
		}
	}
	ids := make([]AssetID, images)
	for i := range ids {
		ids[i], _ = seedLibraryImage(t, s, fmt.Sprintf("pet-%d.jpg", i), 64, 64)
	}
	return m, s, engine, ids
}
func runAnimalTest(t *testing.T, m *Manager) FaceIndexStatus {
	t.Helper()
	api := animalTestAPI(t, m)
	if _, err := api.StartAnimalIndex(); err != nil {
		t.Fatal(err)
	}
	waitFaceIndexRunStopped(t, m)
	status := m.FaceIndex()
	if status.State != FaceIndexStateCompleted {
		t.Fatalf("animal indexing failed: %+v", status)
	}
	return status
}
func animalKind(t *testing.T, value any) string {
	t.Helper()
	field := reflect.ValueOf(value).FieldByName("Kind")
	if !field.IsValid() {
		t.Fatal("group/index kind is missing")
	}
	return field.String()
}
func TestAnimalLibraryRequiresExplicitModels(t *testing.T) {
	m, _ := newIndexedTestLibrary(t, nil)
	api := animalTestAPI(t, m)
	if _, err := api.ListAnimalGroups(PeopleGroupQuery{}); err == nil {
		t.Fatal("missing animal models must be explicit")
	}
	if _, err := api.VerifyAnimalModels(context.Background()); err == nil {
		t.Fatal("verification must reject missing animal models")
	}
}
func TestAnimalIndexIsolatesSpeciesAndPeople(t *testing.T) {
	m, s, engine, ids := animalTestLibrary(t, 3)
	status := runAnimalTest(t, m)
	if animalKind(t, status) != "animals" || status.Faces != 6 {
		t.Fatalf("unexpected status %+v", status)
	}
	groups, err := animalTestAPI(t, m).ListAnimalGroups(PeopleGroupQuery{})
	if err != nil || len(groups) != 2 {
		t.Fatalf("groups=%+v err=%v", groups, err)
	}
	kinds := map[string]bool{}
	for _, g := range groups {
		kinds[animalKind(t, g)] = true
		if g.FaceCount != 3 {
			t.Fatalf("bad photo count %+v", g)
		}
		d, err := m.GetPersonGroup(g.PersonID, 10, 0)
		if err != nil || animalKind(t, d.PersonGroupDTO) != animalKind(t, g) {
			t.Fatalf("bad detail %+v %v", d, err)
		}
	}
	if !kinds["cat"] || !kinds["dog"] {
		t.Fatalf("species missing %v", kinds)
	}
	if _, err := m.MergePersonGroups(groups[0].PersonID, groups[1].PersonID); err == nil {
		t.Fatal("cross-species merge accepted")
	}
	detail, err := m.GetPersonGroup(groups[0].PersonID, 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.AssignFaceToPerson(groups[1].PersonID, detail.Faces[0].FaceID); err == nil {
		t.Fatal("cross-species assignment accepted")
	}
	records, err := buildFaceRecords(ids[0], faceIndexTarget{ModelID: "sface", ModelVersion: "2021dec"}, []faceAnalysisFace{{Quality: faceQualityStandard, Embedding: []float32{1, 0}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.store.replaceAssetFaces(s.ctx, ids[0], "sface", "2021dec", records); err != nil {
		t.Fatal(err)
	}
	if _, err := m.AssignFaceToPerson(groups[0].PersonID, records[0].FaceID); err == nil {
		t.Fatal("human face assigned to animal")
	}
	if err := s.store.replaceCandidatePersonGroups(s.ctx, "sface", "2021dec", []faceClusterGroup{{FaceIDs: []string{records[0].FaceID}, CoverFaceID: records[0].FaceID}}, 1); err != nil {
		t.Fatal(err)
	}
	people, err := m.ListPeopleGroups(PeopleGroupQuery{})
	if err != nil || len(people) != 1 || animalKind(t, people[0]) != "person" {
		t.Fatalf("people=%+v err=%v", people, err)
	}
	if _, err := m.MergePersonGroups(people[0].PersonID, groups[0].PersonID); err == nil {
		t.Fatal("human/animal merge accepted")
	}
	assetPeople, err := m.ListAssetPeople(ids[0])
	if err != nil || len(assetPeople) != 1 {
		t.Fatalf("asset people silently include animals: %v %v", assetPeople, err)
	}
	runAnimalTest(t, m)
	if engine.count() != 3 {
		t.Fatalf("unchanged photos reanalyzed %d", engine.count())
	}
}
func TestAnimalQueryPaginatesAcrossSpecies(t *testing.T) {
	m, _, _, _ := animalTestLibrary(t, 3)
	runAnimalTest(t, m)
	api := animalTestAPI(t, m)
	groups, err := api.ListAnimalGroups(PeopleGroupQuery{})
	if err != nil || len(groups) != 2 {
		t.Fatalf("groups=%v err=%v", groups, err)
	}
	page, err := api.ListAnimalGroups(PeopleGroupQuery{Limit: 1, Offset: 1})
	if err != nil || len(page) != 1 || page[0].PersonID != groups[1].PersonID {
		t.Fatalf("combined pagination=%v err=%v", page, err)
	}
	if _, err := m.RenamePersonGroup(groups[0].PersonID, "Mochi"); err != nil {
		t.Fatal(err)
	}
	page, err = api.ListAnimalGroups(PeopleGroupQuery{NameContains: "Moch", Limit: 1})
	if err != nil || len(page) != 1 || page[0].PersonID != groups[0].PersonID {
		t.Fatalf("name filter=%v err=%v", page, err)
	}
	if _, err := m.SetPersonGroupState(groups[0].PersonID, "hidden"); err != nil {
		t.Fatal(err)
	}
	page, err = api.ListAnimalGroups(PeopleGroupQuery{})
	if err != nil || len(page) != 1 {
		t.Fatalf("default state filter=%v err=%v", page, err)
	}
	page, err = api.ListAnimalGroups(PeopleGroupQuery{State: "hidden"})
	if err != nil || len(page) != 1 {
		t.Fatalf("hidden filter=%v err=%v", page, err)
	}
}
func TestAnimalRerunPreservesConfirmedAndExcludedMembers(t *testing.T) {
	m, s, _, _ := animalTestLibrary(t, 3)
	runAnimalTest(t, m)
	groups, err := animalTestAPI(t, m).ListAnimalGroups(PeopleGroupQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.SetPersonGroupState(groups[0].PersonID, "confirmed"); err != nil {
		t.Fatal(err)
	}
	detail, err := m.GetPersonGroup(groups[1].PersonID, 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	excluded := detail.Faces[0].FaceID
	if _, err := m.RemoveFaceFromPerson(groups[1].PersonID, excluded); err != nil {
		t.Fatal(err)
	}
	assets, err := s.store.listFaceIndexAssets(s.ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, asset := range assets {
		path, err := resolveWithinRoot(s.root, asset.RelativePath)
		if err != nil {
			t.Fatal(err)
		}
		file, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0600)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.Write([]byte("changed")); err != nil {
			t.Fatal(err)
		}
		if err := file.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.store.db.Exec(`UPDATE assets SET byte_size=byte_size+7,modified_at_ns=modified_at_ns+1`); err != nil {
		t.Fatal(err)
	}
	status := runAnimalTest(t, m)
	if status.Indexed != 3 {
		t.Fatalf("rerun did not exercise replacement %+v", status)
	}
	confirmed, err := m.GetPersonGroup(groups[0].PersonID, 10, 0)
	if err != nil || confirmed.State != "confirmed" || confirmed.FaceTotal != 3 {
		t.Fatalf("confirmed changed %+v %v", confirmed, err)
	}
	var membership, source string
	if err := s.store.db.QueryRow(`SELECT membership,source FROM person_group_faces WHERE face_id=?`, excluded).Scan(&membership, &source); err != nil {
		t.Fatal(err)
	}
	if membership != "manual" || source != "excluded" {
		t.Fatalf("exclusion lost %s %s", membership, source)
	}
}
func TestAnimalInputChangeInvalidatesResult(t *testing.T) {
	m, s, engine, ids := animalTestLibrary(t, 2)
	runAnimalTest(t, m)
	var path string
	if err := s.store.db.QueryRow(`SELECT relative_path FROM assets WHERE id=?`, ids[0]).Scan(&path); err != nil {
		t.Fatal(err)
	}
	absolute, err := resolveWithinRoot(s.root, path)
	if err != nil {
		t.Fatal(err)
	}
	file, err := os.OpenFile(absolute, os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.Write([]byte("changed")); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.store.db.Exec(`UPDATE assets SET byte_size=byte_size+7,modified_at_ns=modified_at_ns+1 WHERE id=?`, ids[0]); err != nil {
		t.Fatal(err)
	}
	status := runAnimalTest(t, m)
	if status.Indexed != 1 || status.Skipped != 1 || engine.count() != 3 {
		t.Fatalf("input not invalidated %+v calls=%d", status, engine.count())
	}
	engine.specs.Models[0].Version = "det-sha-2"
	status = runAnimalTest(t, m)
	if status.Indexed != 2 || engine.count() != 5 {
		t.Fatalf("detector identity not invalidated %+v calls=%d", status, engine.count())
	}
}
func TestAnimalCancelPreventsLateInferenceWrites(t *testing.T) {
	m, s, engine, _ := animalTestLibrary(t, 2)
	entered := make(chan struct{})
	release := make(chan struct{})
	engine.analyze = func(_ context.Context, image storage_plugins.FacesImage) (storage_plugins.AnimalsAnalyzeResult, error) {
		close(entered)
		<-release
		v := make([]float32, 512)
		v[0] = 1
		return storage_plugins.AnimalsAnalyzeResult{Width: image.Width, Height: image.Height, Animals: []storage_plugins.AnimalDetection{{Species: "cat", Score: 0.9, Width: 20, Height: 20, Embedding: v}}}, nil
	}
	if _, err := animalTestAPI(t, m).StartAnimalIndex(); err != nil {
		t.Fatal(err)
	}
	<-entered
	snapshot, err := m.StartPeopleIndex(PeopleIndexScope{})
	if err != nil || animalKind(t, snapshot) != "animals" {
		t.Fatalf("job slot split %+v %v", snapshot, err)
	}
	if err := m.CancelFaceIndex(); err != nil {
		t.Fatal(err)
	}
	close(release)
	waitFaceIndexRunStopped(t, m)
	if m.FaceIndex().State != FaceIndexStateCanceled || faceIndexFaceRows(t, s) != 0 {
		t.Fatalf("late writes after cancellation %+v", m.FaceIndex())
	}
}
func TestAnimalCloseWaitsForIndexAndPreventsWrites(t *testing.T) {
	m, s, engine, _ := animalTestLibrary(t, 1)
	entered := make(chan struct{})
	release := make(chan struct{})
	engine.analyze = func(ctx context.Context, image storage_plugins.FacesImage) (storage_plugins.AnimalsAnalyzeResult, error) {
		close(entered)
		<-release
		return storage_plugins.AnimalsAnalyzeResult{Width: image.Width, Height: image.Height, Animals: []storage_plugins.AnimalDetection{}}, nil
	}
	if _, err := animalTestAPI(t, m).StartAnimalIndex(); err != nil {
		t.Fatal(err)
	}
	<-entered
	done := make(chan error, 1)
	go func() { done <- m.Close() }()
	select {
	case err := <-done:
		t.Fatalf("close did not wait %v", err)
	case <-time.After(30 * time.Millisecond):
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if m.FaceIndex().State != FaceIndexStateCanceled {
		t.Fatalf("close did not cancel %+v root=%s", m.FaceIndex(), s.root)
	}
}
func TestAnimalInvalidPluginOutputFailsIndex(t *testing.T) {
	m, s, engine, _ := animalTestLibrary(t, 1)
	engine.analyze = func(ctx context.Context, image storage_plugins.FacesImage) (storage_plugins.AnimalsAnalyzeResult, error) {
		return storage_plugins.AnimalsAnalyzeResult{Width: image.Width, Height: image.Height, Animals: []storage_plugins.AnimalDetection{{Species: "bird", Score: 0.9, Width: 20, Height: 20, Embedding: []float32{1}}}}, nil
	}
	status := runAnimalTest(t, m)
	if status.Failed != 1 || status.Indexed != 0 || faceIndexFaceRows(t, s) != 0 {
		t.Fatalf("invalid output stored %+v", status)
	}
}

func TestAnimalModelsInstallAndVerificationHaveExplicitState(t *testing.T) {
	m, s, engine, _ := animalTestLibrary(t, 0)
	if got := m.AnimalModels().State; got != "idle" {
		t.Fatalf("initial model state=%q", got)
	}
	data := []byte("verified animal model")
	digest := sha256.Sum256(data)
	specs, err := engine.AnimalModelSpecs(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for i := range specs.Models {
		specs.Models[i].SizeBytes = int64(len(data))
		specs.Models[i].SHA256 = hex.EncodeToString(digest[:])
	}
	engine.specs = &specs
	var mu sync.Mutex
	requests := 0
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { mu.Lock(); requests++; mu.Unlock(); _, _ = w.Write(data) }))
	defer server.Close()
	for i := range specs.Models {
		specs.Models[i].Source = server.URL + "/" + specs.Models[i].File
	}
	m.faceModelsHTTP = server.Client()
	if _, err := m.VerifyAnimalModels(context.Background()); FaceInferenceErrorCode(err) != FaceInferenceCodeModelMissing {
		t.Fatalf("verify should reject missing weights: %v", err)
	}
	mu.Lock()
	before := requests
	mu.Unlock()
	if before != 0 {
		t.Fatal("verification downloaded models")
	}
	status, err := m.EnsureAnimalModels(context.Background())
	if err != nil || status.State != "ready" {
		t.Fatalf("install %+v %v", status, err)
	}
	records, err := s.store.listFaceModels(s.ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range records {
		if r.ID == "rfdetr-nano" && r.Kind != "animal-detector" {
			t.Fatalf("animal detector changed human slot %+v", r)
		}
	}
	human, err := s.store.faceIndexTarget(s.ctx)
	if err != nil || human.ModelID != "sface" {
		t.Fatalf("human model overwritten %+v %v", human, err)
	}
	if err := os.Remove(filepath.Join(m.faceModelsDir, specs.Models[0].File)); err != nil {
		t.Fatal(err)
	}
	if _, err := m.VerifyAnimalModels(context.Background()); err == nil {
		t.Fatal("missing model verification succeeded")
	}
	if m.AnimalModels().State == "ready" {
		t.Fatal("failed verification left animal models ready")
	}
	m.faceModelsHTTP = &http.Client{Transport: animalFailingTransport{}}
	status, err = m.EnsureAnimalModels(context.Background())
	if err == nil || status.State != "failed" {
		t.Fatalf("failed download became ready %+v %v", status, err)
	}
}

func TestAnimalAnalysisHoldsSharedRuntimeLease(t *testing.T) {
	m, _, engine, _ := animalTestLibrary(t, 1)
	client := m.faceInferenceClient()
	client.timeout = time.Second
	entered := make(chan struct{})
	release := make(chan struct{})
	engine.analyze = func(ctx context.Context, image storage_plugins.FacesImage) (storage_plugins.AnimalsAnalyzeResult, error) {
		close(entered)
		<-release
		return storage_plugins.AnimalsAnalyzeResult{Width: image.Width, Height: image.Height, Animals: []storage_plugins.AnimalDetection{}}, nil
	}
	if _, err := m.FaceModelSpecs(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := m.StartAnimalIndex(); err != nil {
		t.Fatal(err)
	}
	<-entered
	client.onIdle()
	closed := engine.isClosed()
	close(release)
	if closed {
		t.Fatal("human idle timer closed active animal runtime")
	}
	waitFaceIndexRunStopped(t, m)
}

type animalFailingTransport struct{}

func (animalFailingTransport) RoundTrip(*http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 502, Status: "502 Bad Gateway", Body: io.NopCloser(strings.NewReader("failed")), Header: make(http.Header)}, nil
}

func TestAnimalSameFrameIndividualsCannotMerge(t *testing.T) {
	m, _, engine, _ := animalTestLibrary(t, 1)
	engine.analyze = func(ctx context.Context, image storage_plugins.FacesImage) (storage_plugins.AnimalsAnalyzeResult, error) {
		vector := make([]float32, 512)
		vector[0] = 1
		return storage_plugins.AnimalsAnalyzeResult{Width: image.Width, Height: image.Height, Animals: []storage_plugins.AnimalDetection{{Species: "cat", Score: 0.9, X: 0, Y: 0, Width: 20, Height: 20, Embedding: vector}, {Species: "cat", Score: 0.9, X: 30, Y: 30, Width: 20, Height: 20, Embedding: vector}}}, nil
	}
	status := runAnimalTest(t, m)
	if status.Faces != 2 {
		t.Fatalf("detections lost %+v", status)
	}
	groups, err := m.ListAnimalGroups(PeopleGroupQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if len(groups) != 0 {
		t.Fatalf("two same-photo cats became one individual: %+v", groups)
	}
}

func TestAnimalIndexRegistersVerifiedGlobalModelsInNewLibrary(t *testing.T) {
	m, s, engine, _ := animalTestLibrary(t, 2)
	specs, err := engine.AnimalModelSpecs(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for i := range specs.Models {
		data := []byte{byte('a' + i)}
		sum := sha256.Sum256(data)
		specs.Models[i].SHA256 = hex.EncodeToString(sum[:])
		if err := os.WriteFile(filepath.Join(m.faceModelsDir, specs.Models[i].File), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	engine.specs = &specs
	if _, err := s.store.db.Exec(`DELETE FROM face_models WHERE kind IN ('animal-detector','animal-recognizer')`); err != nil {
		t.Fatal(err)
	}
	runAnimalTest(t, m)
	groups, err := m.ListAnimalGroups(PeopleGroupQuery{})
	if err != nil || len(groups) != 2 {
		t.Fatalf("global models did not prepare new library: %v %v", groups, err)
	}
}

func TestAnimalVerifyNeverDownloadedModelsLeavesPendingIdle(t *testing.T) {
	m, _, engine, _ := animalTestLibrary(t, 0)
	for _, model := range engine.specs.Models {
		if err := os.Remove(filepath.Join(m.faceModelsDir, model.File)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := m.VerifyAnimalModels(context.Background()); FaceInferenceErrorCode(err) != FaceInferenceCodeModelMissing {
		t.Fatalf("wrong missing error %v", err)
	}
	status := m.AnimalModels()
	if status.State != "idle" || len(status.Files) != 2 || status.ErrorText != "" {
		t.Fatalf("first use reported failure %+v", status)
	}
	for _, file := range status.Files {
		if file.State != "pending" {
			t.Fatalf("missing model not pending %+v", file)
		}
	}
	if err := os.WriteFile(filepath.Join(m.faceModelsDir, engine.specs.Models[0].File), []byte("corrupt"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := m.VerifyAnimalModels(context.Background()); err == nil {
		t.Fatal("corrupt partial models verified")
	}
	if m.AnimalModels().State != "failed" {
		t.Fatal("partial/corrupt models did not fail")
	}
}

type blockingAnimalSpecsEngine struct {
	*fakeAnimalEngine
	entered chan struct{}
}

func (e *blockingAnimalSpecsEngine) AnimalModelSpecs(ctx context.Context) (storage_plugins.FacesModelSpecs, error) {
	close(e.entered)
	<-ctx.Done()
	return storage_plugins.FacesModelSpecs{}, ctx.Err()
}
func TestAnimalCancelDuringModelCheckIsCanceled(t *testing.T) {
	m, _, engine, _ := animalTestLibrary(t, 0)
	blocking := &blockingAnimalSpecsEngine{fakeAnimalEngine: engine, entered: make(chan struct{})}
	m.SetFaceInference(func(context.Context) (FaceInferenceEngine, func(), error) {
		return blocking, func() { _ = engine.Close() }, nil
	}, m.faceModelsDir)
	if _, err := m.StartAnimalIndex(); err != nil {
		t.Fatal(err)
	}
	<-blocking.entered
	if err := m.CancelFaceIndex(); err != nil {
		t.Fatal(err)
	}
	waitFaceIndexRunStopped(t, m)
	if status := m.FaceIndex(); status.State != FaceIndexStateCanceled {
		t.Fatalf("model check cancellation reported failure %+v", status)
	}
}

func TestAnimalSwitchedSessionRejectsLateInferenceResult(t *testing.T) {
	m, s, engine, _ := animalTestLibrary(t, 1)
	entered := make(chan struct{})
	release := make(chan struct{})
	engine.analyze = func(ctx context.Context, image storage_plugins.FacesImage) (storage_plugins.AnimalsAnalyzeResult, error) {
		close(entered)
		<-release
		v := make([]float32, 512)
		v[0] = 1
		return storage_plugins.AnimalsAnalyzeResult{Width: image.Width, Height: image.Height, Animals: []storage_plugins.AnimalDetection{{Species: "cat", Score: 0.9, Width: 20, Height: 20, Embedding: v}}}, nil
	}
	if _, err := m.StartAnimalIndex(); err != nil {
		t.Fatal(err)
	}
	<-entered
	m.mu.Lock()
	m.current = nil
	m.mu.Unlock()
	defer func() { m.mu.Lock(); m.current = s; m.mu.Unlock() }()
	close(release)
	waitFaceIndexRunStopped(t, m)
	if m.FaceIndex().State != FaceIndexStateCanceled || faceIndexFaceRows(t, s) != 0 {
		t.Fatalf("switched session wrote animal data %+v", m.FaceIndex())
	}
}

func TestAnimalClusterFailureRetriesWithoutReanalyzingReadyInputs(t *testing.T) {
	m, _, engine, _ := animalTestLibrary(t, 2)
	m.rebuildPersonGroups = func(context.Context, *librarySession, string, string) error {
		return fmt.Errorf("cluster query failed")
	}
	if _, err := m.StartAnimalIndex(); err != nil {
		t.Fatal(err)
	}
	waitFaceIndexRunStopped(t, m)
	if m.FaceIndex().State != FaceIndexStateFailed {
		t.Fatal("cluster failure was swallowed")
	}
	m.rebuildPersonGroups = m.rebuildPersonGroupsRun
	status := runAnimalTest(t, m)
	if status.Skipped != 2 || engine.count() != 2 {
		t.Fatalf("ready input reanalyzed %+v calls=%d", status, engine.count())
	}
	groups, err := m.ListAnimalGroups(PeopleGroupQuery{})
	if err != nil || len(groups) != 2 {
		t.Fatalf("failed clustering was not retried: %+v %v", groups, err)
	}
}

func TestAnimalDeleteAllDataResetsModelSnapshot(t *testing.T) {
	m, _, _, _ := animalTestLibrary(t, 2)
	runAnimalTest(t, m)
	if m.AnimalModels().State != "ready" {
		t.Fatal("verified model state not ready")
	}
	if _, err := m.DeleteAllFaceData(true); err != nil {
		t.Fatal(err)
	}
	if m.AnimalModels().State != "idle" {
		t.Fatal("deleting animal model files left ready snapshot")
	}
}

func TestAnimalNewLibraryListsEmptyWhenGlobalModelsAreVerified(t *testing.T) {
	m, s, _, _ := animalTestLibrary(t, 0)
	if _, err := s.store.db.Exec(`DELETE FROM face_models WHERE kind IN ('animal-detector','animal-recognizer')`); err != nil {
		t.Fatal(err)
	}
	groups, err := m.ListAnimalGroups(PeopleGroupQuery{})
	if err != nil || len(groups) != 0 {
		t.Fatalf("new library with global weights should be empty: %+v %v", groups, err)
	}
	var count int
	if err := s.store.db.QueryRow(`SELECT COUNT(*) FROM face_models WHERE kind LIKE 'animal-%'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatal("read-only listing wrote audit records")
	}
}

func changeAnimalTestInputs(t *testing.T, s *librarySession) {
	t.Helper()
	assets, err := s.store.listFaceIndexAssets(s.ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, asset := range assets {
		path, err := resolveWithinRoot(s.root, asset.RelativePath)
		if err != nil {
			t.Fatal(err)
		}
		file, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0600)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.Write([]byte("changed")); err != nil {
			t.Fatal(err)
		}
		if err := file.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.store.db.Exec(`UPDATE assets SET byte_size=byte_size+7,modified_at_ns=modified_at_ns+1`); err != nil {
		t.Fatal(err)
	}
}

func animalIdentityFixture(image storage_plugins.FacesImage, reversed bool) storage_plugins.AnimalsAnalyzeResult {
	leftVector, rightVector := make([]float32, 512), make([]float32, 512)
	leftVector[0] = 1
	rightVector[1] = 1
	left := storage_plugins.AnimalDetection{Species: "cat", Score: 0.95, X: 0, Y: 0, Width: 20, Height: 20, Embedding: leftVector}
	right := storage_plugins.AnimalDetection{Species: "cat", Score: 0.9, X: 32, Y: 32, Width: 20, Height: 20, Embedding: rightVector}
	animals := []storage_plugins.AnimalDetection{left, right}
	if reversed {
		left.Score = 0.9
		right.Score = 0.95
		left.X = 1
		right.X = 31
		animals = []storage_plugins.AnimalDetection{right, left}
	}
	return storage_plugins.AnimalsAnalyzeResult{Width: image.Width, Height: image.Height, Animals: animals}
}

func TestAnimalRerunMatchesIdentityWhenConfidenceOrderChanges(t *testing.T) {
	m, s, engine, ids := animalTestLibrary(t, 2)
	reversed := false
	engine.analyze = func(ctx context.Context, image storage_plugins.FacesImage) (storage_plugins.AnimalsAnalyzeResult, error) {
		return animalIdentityFixture(image, reversed), nil
	}
	runAnimalTest(t, m)
	var leftID, rightID, leftGroup, rightGroup string
	if err := s.store.db.QueryRow(`SELECT a.face_id,g.person_id FROM asset_faces a JOIN person_group_faces g ON g.face_id=a.face_id WHERE a.asset_id=? AND a.bbox_x=0`, ids[0]).Scan(&leftID, &leftGroup); err != nil {
		t.Fatal(err)
	}
	if err := s.store.db.QueryRow(`SELECT a.face_id,g.person_id FROM asset_faces a JOIN person_group_faces g ON g.face_id=a.face_id WHERE a.asset_id=? AND a.bbox_x=0.5`, ids[0]).Scan(&rightID, &rightGroup); err != nil {
		t.Fatal(err)
	}
	if _, err := m.SetPersonGroupState(leftGroup, "confirmed"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.RemoveFaceFromPerson(rightGroup, rightID); err != nil {
		t.Fatal(err)
	}
	reversed = true
	changeAnimalTestInputs(t, s)
	runAnimalTest(t, m)
	var leftX, rightX float64
	var state, source string
	if err := s.store.db.QueryRow(`SELECT a.bbox_x,p.state FROM asset_faces a JOIN person_group_faces g ON g.face_id=a.face_id JOIN person_groups p ON p.person_id=g.person_id WHERE a.face_id=?`, leftID).Scan(&leftX, &state); err != nil {
		t.Fatal(err)
	}
	if err := s.store.db.QueryRow(`SELECT a.bbox_x,g.source FROM asset_faces a JOIN person_group_faces g ON g.face_id=a.face_id WHERE a.face_id=?`, rightID).Scan(&rightX, &source); err != nil {
		t.Fatal(err)
	}
	if leftX > 0.1 || state != "confirmed" || rightX < 0.4 || source != "excluded" {
		t.Fatalf("frozen corrections moved to different animals: left=%v/%s right=%v/%s", leftX, state, rightX, source)
	}
}

func TestAnimalUnmatchedDetectionNeverInheritsFrozenID(t *testing.T) {
	m, s, engine, ids := animalTestLibrary(t, 2)
	changed := false
	engine.analyze = func(ctx context.Context, image storage_plugins.FacesImage) (storage_plugins.AnimalsAnalyzeResult, error) {
		r := animalIdentityFixture(image, false)
		r.Animals = r.Animals[:1]
		if changed {
			v := make([]float32, 512)
			v[2] = 1
			r.Animals[0].Embedding = v
		}
		return r, nil
	}
	runAnimalTest(t, m)
	groups, err := m.ListAnimalGroups(PeopleGroupQuery{})
	if err != nil || len(groups) != 1 {
		t.Fatalf("initial groups %+v %v", groups, err)
	}
	if _, err := m.SetPersonGroupState(groups[0].PersonID, "confirmed"); err != nil {
		t.Fatal(err)
	}
	var oldID string
	if err := s.store.db.QueryRow(`SELECT face_id FROM asset_faces WHERE asset_id=?`, ids[0]).Scan(&oldID); err != nil {
		t.Fatal(err)
	}
	changed = true
	changeAnimalTestInputs(t, s)
	runAnimalTest(t, m)
	var count int
	if err := s.store.db.QueryRow(`SELECT COUNT(*) FROM asset_faces WHERE face_id=?`, oldID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatal("unmatched new animal inherited the previous animal's frozen ID")
	}
}

func TestAnimalAmbiguousDetectionsNeverChooseFrozenIDByOrder(t *testing.T) {
	m, s, engine, ids := animalTestLibrary(t, 2)
	ambiguous := false
	engine.analyze = func(ctx context.Context, image storage_plugins.FacesImage) (storage_plugins.AnimalsAnalyzeResult, error) {
		r := animalIdentityFixture(image, false)
		r.Animals = r.Animals[:1]
		if ambiguous {
			duplicate := r.Animals[0]
			duplicate.X = 1
			r.Animals = append(r.Animals, duplicate)
		}
		return r, nil
	}
	runAnimalTest(t, m)
	groups, err := m.ListAnimalGroups(PeopleGroupQuery{})
	if err != nil || len(groups) != 1 {
		t.Fatalf("initial groups %+v %v", groups, err)
	}
	if _, err := m.SetPersonGroupState(groups[0].PersonID, "confirmed"); err != nil {
		t.Fatal(err)
	}
	var oldID string
	if err := s.store.db.QueryRow(`SELECT face_id FROM asset_faces WHERE asset_id=?`, ids[0]).Scan(&oldID); err != nil {
		t.Fatal(err)
	}
	ambiguous = true
	changeAnimalTestInputs(t, s)
	runAnimalTest(t, m)
	var count int
	if err := s.store.db.QueryRow(`SELECT COUNT(*) FROM asset_faces WHERE face_id=?`, oldID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatal("ambiguous detection retained a frozen identity arbitrarily")
	}
}

func TestAnimalSpatiallyUnmatchedDetectionDoesNotReuseFrozenID(t *testing.T) {
	m, s, engine, ids := animalTestLibrary(t, 2)
	moved := false
	engine.analyze = func(ctx context.Context, image storage_plugins.FacesImage) (storage_plugins.AnimalsAnalyzeResult, error) {
		r := animalIdentityFixture(image, false)
		r.Animals = r.Animals[:1]
		if moved {
			r.Animals[0].X = 32
		}
		return r, nil
	}
	runAnimalTest(t, m)
	groups, err := m.ListAnimalGroups(PeopleGroupQuery{})
	if err != nil || len(groups) != 1 {
		t.Fatalf("initial groups %+v %v", groups, err)
	}
	if _, err := m.SetPersonGroupState(groups[0].PersonID, "confirmed"); err != nil {
		t.Fatal(err)
	}
	var oldID string
	if err := s.store.db.QueryRow(`SELECT face_id FROM asset_faces WHERE asset_id=?`, ids[0]).Scan(&oldID); err != nil {
		t.Fatal(err)
	}
	moved = true
	changeAnimalTestInputs(t, s)
	runAnimalTest(t, m)
	var count int
	if err := s.store.db.QueryRow(`SELECT COUNT(*) FROM asset_faces WHERE face_id=?`, oldID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatal("embedding alone retained an identity without spatial correspondence")
	}
}
