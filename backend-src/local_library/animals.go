package local_library

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"mo-gallery-desktop/storage_plugins"
)

const animalIndexPipelineVersion = "1"
const animalModelsEventKind = "animal_models_status"

var errAnimalModelNotRegistered = faceInferenceErrorf(FaceInferenceCodeModelMissing, "动物个体识别模型尚未登记")

type AnimalInferenceEngine interface {
	AnimalModelSpecs(context.Context) (storage_plugins.FacesModelSpecs, error)
	AnalyzeAnimals(context.Context, storage_plugins.FacesImage, float64) (storage_plugins.AnimalsAnalyzeResult, error)
}

func (m *Manager) AnimalModelSpecs(ctx context.Context) ([]FaceInferenceModel, error) {
	client, err := m.requireFaceInference()
	if err != nil {
		return nil, err
	}
	var specs storage_plugins.FacesModelSpecs
	err = client.run(ctx, func(engine FaceInferenceEngine) error {
		animal, ok := engine.(AnimalInferenceEngine)
		if !ok {
			return storage_plugins.PluginFailureError("animals.getModelSpecs", FaceInferenceCodeUnsupported, "当前 Faces 插件不支持动物识别，请更新至支持动物识别的版本")
		}
		var err error
		specs, err = animal.AnimalModelSpecs(ctx)
		return err
	})
	if err != nil {
		return nil, err
	}
	if err := storage_plugins.ValidateAnimalsModelSpecs(specs); err != nil {
		return nil, err
	}
	models := make([]FaceInferenceModel, 0, len(specs.Models))
	for _, spec := range specs.Models {
		models = append(models, faceInferenceModelFrom(spec, m.faceModelsDirectory()))
	}
	return models, nil
}

func (m *Manager) EnsureAnimalModels(ctx context.Context) (FaceModelsStatus, error) {
	return m.ensureRecognitionModels(ctx, "animals")
}
func (m *Manager) VerifyAnimalModels(ctx context.Context) (FaceInferenceModels, error) {
	verified, err := m.verifyRecognitionModels(ctx, "animals")
	if err != nil {
		if indexErrorIsCancellation(err) {
			return verified, err
		}
		if FaceInferenceErrorCode(err) == FaceInferenceCodeModelMissing && m.AnimalModels().State == FaceModelsStateIdle {
			specs, specErr := m.AnimalModelSpecs(ctx)
			if specErr != nil {
				err = errors.Join(err, specErr)
			} else {
				allAbsent := len(specs) > 0
				files := make([]FaceModelFileStatus, 0, len(specs))
				for _, spec := range specs {
					_, statErr := os.Stat(spec.Path)
					if !os.IsNotExist(statErr) {
						allAbsent = false
						if statErr != nil {
							err = errors.Join(err, statErr)
						}
					}
					files = append(files, FaceModelFileStatus{ID: spec.ID, File: spec.File, State: FaceModelFileStatePending, TotalBytes: spec.SizeBytes})
				}
				if allAbsent {
					m.publishRecognitionModelsStatus("animals", FaceModelsStatus{State: FaceModelsStateIdle, Files: files})
					return verified, err
				}
			}
		}
		m.publishRecognitionModelsStatus("animals", FaceModelsStatus{State: FaceModelsStateFailed, Files: m.AnimalModels().Files, ErrorCode: FaceInferenceErrorCode(err), ErrorText: err.Error()})
	}
	return verified, err
}
func (m *Manager) AnimalModels() FaceModelsStatus {
	m.faceModelsMu.Lock()
	defer m.faceModelsMu.Unlock()
	status := cloneFaceModelsStatus(m.animalModels)
	if status.State == "" {
		status.State = FaceModelsStateIdle
	}
	return status
}
func (m *Manager) recognitionModels(kind string) FaceModelsStatus {
	if kind == "animals" {
		return m.AnimalModels()
	}
	return m.FaceModels()
}
func (m *Manager) recognitionModelSpecList(ctx context.Context, kind string) ([]FaceInferenceModel, error) {
	if kind == "animals" {
		return m.AnimalModelSpecs(ctx)
	}
	return m.faceModelSpecList(ctx)
}
func (m *Manager) beginRecognitionModelsInstall(kind string) bool {
	if kind != "animals" {
		return m.beginFaceModelsInstall()
	}
	m.faceModelsMu.Lock()
	defer m.faceModelsMu.Unlock()
	if m.animalModelsRun {
		return false
	}
	m.animalModelsRun = true
	return true
}
func (m *Manager) endRecognitionModelsInstall(kind string) {
	if kind != "animals" {
		m.endFaceModelsInstall()
		return
	}
	m.faceModelsMu.Lock()
	m.animalModelsRun = false
	m.faceModelsMu.Unlock()
}
func (m *Manager) publishRecognitionModelsStatus(kind string, status FaceModelsStatus) FaceModelsStatus {
	if kind != "animals" {
		return m.publishFaceModelsStatus(status)
	}
	status.UpdatedAt = unixMillis(time.Now())
	m.faceModelsMu.Lock()
	m.animalModels = cloneFaceModelsStatus(status)
	m.faceModelsMu.Unlock()
	m.emitAnimalModelsStatus(status)
	return status
}
func (m *Manager) emitAnimalModelsStatus(status FaceModelsStatus) {
	session, err := m.currentSession()
	if err == nil {
		payload := cloneFaceModelsStatus(status)
		m.emitSessionEventWith(session, animalModelsEventKind, localLibraryEventPayload{FaceModels: &payload})
	}
}
func (m *Manager) updateRecognitionModelsFile(kind string, file FaceModelFileStatus) {
	if kind != "animals" {
		m.updateFaceModelsFile(file)
		return
	}
	m.faceModelsMu.Lock()
	for i := range m.animalModels.Files {
		if m.animalModels.Files[i].ID == file.ID {
			m.animalModels.Files[i] = file
			break
		}
	}
	status := cloneFaceModelsStatus(m.animalModels)
	m.faceModelsMu.Unlock()
	m.emitAnimalModelsStatus(status)
}

func animalModelID(recognizerID, species string) string {
	return "animal:" + species + ":" + recognizerID
}
func recognitionGroupKind(modelID string) string {
	for _, species := range []string{"cat", "dog"} {
		if strings.HasPrefix(modelID, "animal:"+species+":") {
			return species
		}
	}
	return "person"
}
func (s *store) animalIndexTarget(ctx context.Context) (faceIndexTarget, error) {
	records, err := s.listFaceModels(ctx)
	if err != nil {
		return faceIndexTarget{}, err
	}
	var target faceIndexTarget
	detectors, recognizers := 0, 0
	for _, r := range records {
		switch r.Kind {
		case "animal-detector":
			detectors++
			target.DetectorID = r.ID
			target.DetectorVersion = r.Version
		case "animal-recognizer":
			recognizers++
			target.ModelID = r.ID
			target.ModelVersion = r.Version
		}
	}
	if detectors == 0 && recognizers == 0 {
		return faceIndexTarget{}, errAnimalModelNotRegistered
	}
	if detectors != 1 || recognizers != 1 || target.ModelVersion == "" || target.DetectorVersion == "" {
		return faceIndexTarget{}, faceInferenceErrorf(FaceInferenceCodeModelMissing, "动物个体识别模型尚未安装或模型声明不唯一")
	}
	digest := sha256.Sum256([]byte(strings.Join([]string{"animal-index", animalIndexPipelineVersion, target.ModelID, target.ModelVersion, target.DetectorID, target.DetectorVersion}, "\x00")))
	target.ModelVersion = hex.EncodeToString(digest[:])
	return target, nil
}
func animalSpeciesTarget(target faceIndexTarget, species string) faceIndexTarget {
	target.ModelID = animalModelID(target.ModelID, species)
	return target
}
func (m *Manager) ListAnimalGroups(query PeopleGroupQuery) ([]PersonGroupDTO, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return nil, err
	}
	filter, err := normalizePeopleGroupQuery(query)
	if err != nil {
		return nil, err
	}
	target, err := session.store.animalIndexTarget(session.ctx)
	if errors.Is(err, errAnimalModelNotRegistered) {
		if _, verifyErr := m.VerifyAnimalModels(session.ctx); verifyErr != nil {
			return nil, verifyErr
		}
		return []PersonGroupDTO{}, nil
	}
	if err != nil {
		return nil, err
	}
	groups, err := session.store.listRecognitionGroups(session.ctx, []faceIndexTarget{animalSpeciesTarget(target, "cat"), animalSpeciesTarget(target, "dog")}, filter)
	if err != nil {
		return nil, err
	}
	for i := range groups {
		fillPersonGroupCoverURL(session.manifest.LibraryID, &groups[i])
	}
	return groups, nil
}
func (m *Manager) StartAnimalIndex() (FaceIndexStatus, error) {
	return m.startRecognitionIndex(nil, "animals")
}
func (m *Manager) analyzeAnimalImage(ctx context.Context, path string, orientation int) (map[string][]faceAnalysisFace, error) {
	client, err := m.requireFaceInference()
	if err != nil {
		return nil, err
	}
	image, err := faceImageForAnalysis(ctx, path, orientation)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	wireImage := storage_plugins.FacesImage{Width: image.Width, Height: image.Height, RGB: image.RGB}
	var result storage_plugins.AnimalsAnalyzeResult
	err = client.run(ctx, func(engine FaceInferenceEngine) error {
		animal, ok := engine.(AnimalInferenceEngine)
		if !ok {
			return storage_plugins.PluginFailureError("animals.analyze", FaceInferenceCodeUnsupported, "当前 Faces 插件不支持动物识别，请更新至支持动物识别的版本")
		}
		var err error
		result, err = animal.AnalyzeAnimals(ctx, wireImage, 0.7)
		return err
	})
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := result.Validate(wireImage); err != nil {
		return nil, faceInferenceErrorf(FaceInferenceCodeInternal, "动物识别结果无效: %v", err)
	}
	faces := map[string][]faceAnalysisFace{"cat": {}, "dog": {}}
	for _, animal := range result.Animals {
		if animal.Score < 0.7 {
			return nil, fmt.Errorf("动物检测置信度低于请求阈值")
		}
		faces[animal.Species] = append(faces[animal.Species], faceAnalysisFace{BoxX: animal.X / float64(image.Width), BoxY: animal.Y / float64(image.Height), BoxWidth: animal.Width / float64(image.Width), BoxHeight: animal.Height / float64(image.Height), Confidence: animal.Score, Quality: faceQualityStandard, Embedding: l2NormalizedVector(animal.Embedding)})
	}
	return faces, nil
}

func (m *Manager) prepareAnimalIndex(ctx context.Context, session *librarySession) (faceIndexTarget, error) {
	run := &faceIndexRun{manager: m, session: session}
	if err := run.checkSession(ctx); err != nil {
		return faceIndexTarget{}, err
	}
	verified, err := m.VerifyAnimalModels(ctx)
	if err != nil {
		return faceIndexTarget{}, err
	}
	if err := run.checkSession(ctx); err != nil {
		return faceIndexTarget{}, err
	}
	tx, err := session.store.db.BeginTx(ctx, nil)
	if err != nil {
		return faceIndexTarget{}, err
	}
	defer func() { _ = tx.Rollback() }()
	for _, model := range verified.Models {
		model.Kind = "animal-" + model.Kind
		if err := upsertFaceModelWith(ctx, tx, faceModelRecordFor(model, time.Now())); err != nil {
			return faceIndexTarget{}, err
		}
	}
	if err := run.checkSession(ctx); err != nil {
		return faceIndexTarget{}, err
	}
	if err := tx.Commit(); err != nil {
		return faceIndexTarget{}, err
	}
	return session.store.animalIndexTarget(ctx)
}
