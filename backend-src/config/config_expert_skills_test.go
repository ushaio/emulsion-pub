package config

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestExpertSkillIDsRoundTripAndClone(t *testing.T) {
	config := AIConfig{Experts: []AIExpertProfile{{ID: "expert", Name: "Expert", Enabled: true, SkillIDs: []string{" photo-critique ", "photo-critique", "", "zine-editor"}}}}
	config.normalizeExperts()
	expected := []string{"photo-critique", "zine-editor"}
	if !reflect.DeepEqual(config.Experts[0].SkillIDs, expected) {
		t.Fatalf("normalized skills = %v", config.Experts[0].SkillIDs)
	}
	data, err := json.Marshal(config)
	if err != nil {
		t.Fatal(err)
	}
	var restored AIConfig
	if err := json.Unmarshal(data, &restored); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(restored.Experts[0].SkillIDs, expected) {
		t.Fatalf("serialized skills = %v", restored.Experts[0].SkillIDs)
	}
	clone := config.NormalizedCopy()
	clone.Experts[0].SkillIDs[0] = "changed"
	if !reflect.DeepEqual(config.Experts[0].SkillIDs, expected) {
		t.Fatal("clone mutated source expert skills")
	}
}
