package local_library

import (
	"context"
	"encoding/json"
	"testing"
)

func TestAnimalModelStatusPreservesFailureCode(t *testing.T) {
	for _, operation := range []string{"verify", "install"} {
		t.Run(operation, func(t *testing.T) {
			m, _ := newIndexedTestLibrary(t, nil)
			engine := &fakeFaceEngine{}
			m.SetFaceInference(func(context.Context) (FaceInferenceEngine, func(), error) {
				return engine, func() { _ = engine.Close() }, nil
			}, t.TempDir())
			if operation == "verify" {
				_, _ = m.VerifyAnimalModels(context.Background())
			} else {
				_, _ = m.EnsureAnimalModels(context.Background())
			}
			encoded, err := json.Marshal(m.AnimalModels())
			if err != nil {
				t.Fatal(err)
			}
			var status map[string]any
			if err := json.Unmarshal(encoded, &status); err != nil {
				t.Fatal(err)
			}
			if status["state"] != "failed" || status["errorCode"] != "UNSUPPORTED" {
				t.Fatalf("unsupported plugin must be distinguishable from a download failure: %s", encoded)
			}
		})
	}
}

func TestFaceModelVerificationPublishesMissingCode(t *testing.T) {
	m, _ := newIndexedTestLibrary(t, nil)
	engine := &fakeFaceEngine{}
	m.SetFaceInference(func(context.Context) (FaceInferenceEngine, func(), error) {
		return engine, func() { _ = engine.Close() }, nil
	}, t.TempDir())
	if _, err := m.VerifyFaceModels(context.Background()); err == nil {
		t.Fatal("missing models passed verification")
	}
	status := m.FaceModels()
	if status.State != "failed" || status.ErrorCode != "MODEL_MISSING" {
		t.Fatalf("missing human models must keep their download action: %+v", status)
	}
}
