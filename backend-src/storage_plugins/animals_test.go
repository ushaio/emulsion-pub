package storage_plugins

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAnimalsAnalyzeRejectsInvalidOutput(t *testing.T) {
	image := FacesImage{Width: 64, Height: 64}
	valid := func() AnimalsAnalyzeResult {
		v := make([]float32, 512)
		v[0] = 1
		return AnimalsAnalyzeResult{Width: 64, Height: 64, Animals: []AnimalDetection{{Species: "cat", Score: 0.9, X: 1, Y: 2, Width: 20, Height: 30, Embedding: v}}}
	}
	cases := []struct {
		name   string
		mutate func(*AnimalsAnalyzeResult)
	}{
		{"wrong width", func(r *AnimalsAnalyzeResult) { r.Width = 32 }},
		{"missing list", func(r *AnimalsAnalyzeResult) { r.Animals = nil }},
		{"unsupported species", func(r *AnimalsAnalyzeResult) { r.Animals[0].Species = "bird" }},
		{"bad score", func(r *AnimalsAnalyzeResult) { r.Animals[0].Score = math.NaN() }},
		{"negative score", func(r *AnimalsAnalyzeResult) { r.Animals[0].Score = -0.1 }},
		{"zero box", func(r *AnimalsAnalyzeResult) { r.Animals[0].Width = 0 }},
		{"out of bounds", func(r *AnimalsAnalyzeResult) { r.Animals[0].X = 63 }},
		{"nonfinite box", func(r *AnimalsAnalyzeResult) { r.Animals[0].Height = math.Inf(1) }},
		{"wrong dimension", func(r *AnimalsAnalyzeResult) { r.Animals[0].Embedding = []float32{1} }},
		{"zero vector", func(r *AnimalsAnalyzeResult) { r.Animals[0].Embedding[0] = 0 }},
		{"nonfinite vector", func(r *AnimalsAnalyzeResult) { r.Animals[0].Embedding[0] = float32(math.Inf(1)) }},
	}
	if err := valid().Validate(image); err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := valid()
			tc.mutate(&r)
			if err := r.Validate(image); err == nil {
				t.Fatal("invalid plugin result accepted")
			}
		})
	}
}

func TestAnimalWireRequiresEveryDetectionField(t *testing.T) {
	vector := make([]float32, 512)
	vector[0] = 1
	fields := map[string]any{"species": "cat", "score": 0.9, "x": 0, "y": 0, "width": 20, "height": 20, "embedding": vector}
	for _, missing := range []string{"species", "score", "x", "y", "width", "height", "embedding"} {
		t.Run(missing, func(t *testing.T) {
			copy := map[string]any{}
			for k, v := range fields {
				if k != missing {
					copy[k] = v
				}
			}
			body, err := json.Marshal(map[string]any{"width": 64, "height": 64, "animals": []any{copy}})
			if err != nil {
				t.Fatal(err)
			}
			var result AnimalsAnalyzeResult
			if err := json.Unmarshal(body, &result); err == nil {
				if err := result.Validate(FacesImage{Width: 64, Height: 64}); err == nil {
					t.Fatalf("missing field %s accepted", missing)
				}
			}
		})
	}
}

func TestAnimalsEngineUsesFramedProtocol(t *testing.T) {
	manager, descriptor := installFacesMock(t)
	script := strings.Replace(facesMockScript, "if (message.method === 'faces.health')", `if (message.method === 'animals.getModelSpecs') return control({jsonrpc:'2.0',id:message.id,result:{...spec,engine:{name:'emulsion-animals',version:'1'},models:spec.models.map(model=>({...model,id:'animal-'+model.id}))}});
 if (message.method === 'faces.health')`, 1)
	script = strings.Replace(script, "message.method === 'face.detect' || message.method === 'face.embed'", "message.method === 'face.detect' || message.method === 'face.embed' || message.method === 'animals.analyze'", 1)
	script = strings.Replace(script, "if (message.method === 'face.detect') {", `if (message.method === 'animals.analyze') {
 if (message.params.scoreThreshold !== 0.7 || image[0] !== 7) throw Error('animal request changed');
 return control({jsonrpc:'2.0',id:message.id,result:{width:message.params.image.width,height:message.params.image.height,animals:[{species:message.params.image.width===3?'bird':'dog',score:0.9,x:0,y:0,width:2,height:1,embedding:Array.from({length:512},(_,i)=>i===0?1:0)}]}});
 }
 if (message.method === 'face.detect') {`, 1)
	if err := os.WriteFile(filepath.Join(filepath.Dir(descriptor.ManifestPath), "index.mjs"), []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	engine, err := manager.FacesEngine(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	specs, err := engine.AnimalModelSpecs(context.Background())
	if err != nil || specs.Engine.Name != "emulsion-animals" || len(specs.Models) != 2 {
		t.Fatalf("animal specs=%+v err=%v", specs, err)
	}
	image := FacesImage{Width: 4, Height: 2, RGB: make([]byte, 4*2*3)}
	image.RGB[0] = 7
	result, err := engine.AnalyzeAnimals(context.Background(), image, 0.7)
	if err != nil || len(result.Animals) != 1 || result.Animals[0].Species != "dog" || len(result.Animals[0].Embedding) != 512 {
		t.Fatalf("animal analysis=%+v err=%v", result, err)
	}
	image = FacesImage{Width: 3, Height: 2, RGB: make([]byte, 3*2*3)}
	image.RGB[0] = 7
	if _, err := engine.AnalyzeAnimals(context.Background(), image, 0.7); err == nil {
		t.Fatal("invalid species in plugin binary response accepted")
	}
}

func TestAnimalsModelSpecsRejectInvalidDeclaration(t *testing.T) {
	base := FacesModelSpecs{Protocol: 1, Engine: FacesEngine{Name: "emulsion-animals", Version: "1"}, Models: []FacesModelSpec{
		{ID: "rfdetr-nano", Kind: "detector", Version: "sha1", File: "detector.onnx", SizeBytes: 1, SHA256: strings.Repeat("a", 64), License: "Apache-2.0", Source: "https://example.test/detector"},
		{ID: "pet-recognition-base", Kind: "recognizer", Version: "sha2", File: "recognizer.onnx", SizeBytes: 1, SHA256: strings.Repeat("b", 64), License: "Apache-2.0", Source: "https://example.test/recognizer"},
	}}
	if err := ValidateAnimalsModelSpecs(base); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name   string
		mutate func(*FacesModelSpecs)
	}{
		{"human engine", func(s *FacesModelSpecs) { s.Engine.Name = "emulsion-inference" }},
		{"duplicate kind", func(s *FacesModelSpecs) { s.Models[1].Kind = "detector" }},
		{"duplicate id", func(s *FacesModelSpecs) { s.Models[1].ID = s.Models[0].ID }},
		{"duplicate file", func(s *FacesModelSpecs) { s.Models[1].File = s.Models[0].File }},
		{"bad path", func(s *FacesModelSpecs) { s.Models[0].File = "../model.onnx" }},
		{"bad hash", func(s *FacesModelSpecs) { s.Models[0].SHA256 = "bad" }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := base
			s.Models = append([]FacesModelSpec{}, base.Models...)
			tc.mutate(&s)
			if err := ValidateAnimalsModelSpecs(s); err == nil {
				t.Fatal("invalid animal model declaration accepted")
			}
		})
	}
}

func TestAnimalWireRejectsNullAndNonNumericEmbeddingElements(t *testing.T) {
	for _, invalid := range []any{nil, "0", true, map[string]any{}, []any{0}} {
		t.Run(fmt.Sprintf("%T", invalid), func(t *testing.T) {
			vector := make([]any, 512)
			for i := range vector {
				vector[i] = 0
			}
			vector[0] = 1
			vector[100] = invalid
			body, err := json.Marshal(map[string]any{"species": "cat", "score": 0.9, "x": 0, "y": 0, "width": 20, "height": 20, "embedding": vector})
			if err != nil {
				t.Fatal(err)
			}
			var animal AnimalDetection
			if err := json.Unmarshal(body, &animal); err == nil {
				t.Fatalf("invalid number[512] element %v was accepted", invalid)
			}
		})
	}
}

func TestAnimalsOldPluginRequiresUpdate(t *testing.T) {
	manager, _ := installFacesMock(t)
	engine, err := manager.FacesEngine(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	_, specErr := engine.AnimalModelSpecs(context.Background())
	_, analyzeErr := engine.AnalyzeAnimals(context.Background(), FacesImage{Width: 4, Height: 2, RGB: make([]byte, 24)}, 0.7)
	for _, err := range []error{specErr, analyzeErr} {
		if PluginFailureCode(err) != "UNSUPPORTED" || !strings.Contains(err.Error(), "请更新至支持动物识别的版本") {
			t.Fatalf("old plugin needs readable update-required error: %v", err)
		}
	}
	if _, err := engine.Health(context.Background()); err != nil {
		t.Fatalf("unsupported animal API broke human plugin: %v", err)
	}
}
