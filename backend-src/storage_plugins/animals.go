package storage_plugins

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
)

type AnimalDetection struct {
	Species   string    `json:"species"`
	Score     float64   `json:"score"`
	X         float64   `json:"x"`
	Y         float64   `json:"y"`
	Width     float64   `json:"width"`
	Height    float64   `json:"height"`
	Embedding []float32 `json:"embedding"`
}

func (animal *AnimalDetection) UnmarshalJSON(data []byte) error {
	var wire struct {
		Species   *string    `json:"species"`
		Score     *float64   `json:"score"`
		X         *float64   `json:"x"`
		Y         *float64   `json:"y"`
		Width     *float64   `json:"width"`
		Height    *float64   `json:"height"`
		Embedding []*float32 `json:"embedding"`
	}
	if err := json.Unmarshal(data, &wire); err != nil {
		return err
	}
	if wire.Species == nil || wire.Score == nil || wire.X == nil || wire.Y == nil || wire.Width == nil || wire.Height == nil || wire.Embedding == nil {
		return fmt.Errorf("animal detection is missing a required field")
	}
	if len(wire.Embedding) != 512 {
		return fmt.Errorf("animal embedding must have 512 numeric dimensions")
	}
	embedding := make([]float32, len(wire.Embedding))
	for index, value := range wire.Embedding {
		if value == nil {
			return fmt.Errorf("animal embedding element %d must be a number", index)
		}
		embedding[index] = *value
	}
	*animal = AnimalDetection{Species: *wire.Species, Score: *wire.Score, X: *wire.X, Y: *wire.Y, Width: *wire.Width, Height: *wire.Height, Embedding: embedding}
	return nil
}

type AnimalsAnalyzeResult struct {
	Width   int               `json:"width"`
	Height  int               `json:"height"`
	Animals []AnimalDetection `json:"animals"`
}

func (result AnimalsAnalyzeResult) Validate(image FacesImage) error {
	if result.Width != image.Width || result.Height != image.Height || result.Animals == nil {
		return fmt.Errorf("invalid animal analysis dimensions or missing animals list")
	}
	for index, animal := range result.Animals {
		if animal.Species != "cat" && animal.Species != "dog" {
			return fmt.Errorf("animal %d has unsupported species %q", index, animal.Species)
		}
		for _, value := range []float64{animal.Score, animal.X, animal.Y, animal.Width, animal.Height} {
			if math.IsNaN(value) || math.IsInf(value, 0) {
				return fmt.Errorf("animal %d has non-finite geometry or score", index)
			}
		}
		if animal.Score < 0 || animal.Score > 1 || animal.X < 0 || animal.Y < 0 || animal.Width <= 0 || animal.Height <= 0 ||
			animal.X+animal.Width > float64(image.Width) || animal.Y+animal.Height > float64(image.Height) {
			return fmt.Errorf("animal %d has invalid geometry or score", index)
		}
		if len(animal.Embedding) != 512 {
			return fmt.Errorf("animal %d embedding must have 512 dimensions", index)
		}
		var norm float64
		for _, value := range animal.Embedding {
			if math.IsNaN(float64(value)) || math.IsInf(float64(value), 0) {
				return fmt.Errorf("animal %d has non-finite embedding", index)
			}
			norm += float64(value) * float64(value)
		}
		if norm == 0 {
			return fmt.Errorf("animal %d has zero embedding", index)
		}
	}
	return nil
}

func ValidateAnimalsModelSpecs(specs FacesModelSpecs) error {
	if err := validateFacesModelSpecs("animals", specs); err != nil {
		return err
	}
	if specs.Engine.Name != "emulsion-animals" || specs.Engine.Version != "1" || len(specs.Models) != 2 || specs.Models[0].Kind == specs.Models[1].Kind || specs.Models[0].ID == specs.Models[1].ID || specs.Models[0].File == specs.Models[1].File {
		return fmt.Errorf("animal models must declare emulsion-animals@1 with one detector and one recognizer")
	}
	return nil
}

func (engine *FacesRuntime) AnimalModelSpecs(ctx context.Context) (FacesModelSpecs, error) {
	deadline, cancel := context.WithTimeout(ctx, facesSpecsTimeout)
	defer cancel()
	var specs FacesModelSpecs
	if err := engine.runtime.request(deadline, "animals.getModelSpecs", nil, &specs); err != nil {
		return FacesModelSpecs{}, animalProtocolError("animals.getModelSpecs", err)
	}
	if err := ValidateAnimalsModelSpecs(specs); err != nil {
		return FacesModelSpecs{}, err
	}
	return specs, nil
}

func (engine *FacesRuntime) AnalyzeAnimals(ctx context.Context, image FacesImage, scoreThreshold float64) (AnimalsAnalyzeResult, error) {
	if err := image.validate(); err != nil {
		return AnimalsAnalyzeResult{}, err
	}
	deadline, cancel := context.WithTimeout(ctx, facesCallTimeout)
	defer cancel()
	params := map[string]any{
		"image":          map[string]any{"width": image.Width, "height": image.Height, "blob": blobRef{ID: facesBlobID, Length: len(image.RGB)}},
		"scoreThreshold": scoreThreshold,
	}
	var result AnimalsAnalyzeResult
	if _, err := engine.runtime.requestWithBlobs(deadline, "animals.analyze", params, []outboundBlob{{ID: facesBlobID, Data: image.RGB}}, &result); err != nil {
		return AnimalsAnalyzeResult{}, animalProtocolError("animals.analyze", err)
	}
	if err := result.Validate(image); err != nil {
		return AnimalsAnalyzeResult{}, err
	}
	return result, nil
}

func animalProtocolError(method string, err error) error {
	if isUnknownMethodError(err) {
		return PluginFailureError(method, "UNSUPPORTED", "当前 Faces 插件不支持动物识别，请更新至支持动物识别的版本")
	}
	return err
}
