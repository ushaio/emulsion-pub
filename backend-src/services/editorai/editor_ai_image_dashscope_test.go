package editorai

import (
	"regexp"
	"strings"
	"testing"
)

// 兼容模式（POST {BaseURL}/images/generations）按 OpenAI 的写法校验 size，只认「宽x高」；
// 「宽*高」是百炼原生接口（image2image / image-synthesis）的写法，混用会被上游以 400 打回
// 「Field 'size' must use '<width>x<height>' with positive integers.」。
func TestDashScopeSizeForModelUsesXSeparator(t *testing.T) {
	cases := []struct {
		name  string
		model string
		size  string
		want  string
	}{
		{"竖版", "qwen-image-2.1-pro", "1024x1792", "928x1664"},
		{"横版", "qwen-image-2.1-pro", "1792x1024", "1664x928"},
		{"方形", "qwen-image-2.1-pro", "1024x1024", "1328x1328"},
		{"未知档位回落方形", "qwen-image-2.1-pro", "", "1328x1328"},
		{"模型名大小写与首尾空白不影响判定", " Qwen-Image-Plus ", "1792x1024", "1664x928"},
		{"万相图像编辑不下发尺寸", "wanx2.1-imageedit", "1024x1024", ""},
		{"OpenAI 系模型不下发尺寸", "gpt-image-2.5", "1024x1024", ""},
	}

	format := regexp.MustCompile(`^\d+x\d+$`)
	for _, tc := range cases {
		got := dashScopeSizeForModel(tc.model, tc.size)
		if got != tc.want {
			t.Errorf("%s: dashScopeSizeForModel(%q, %q) = %q, want %q", tc.name, tc.model, tc.size, got, tc.want)
			continue
		}
		if got == "" {
			continue
		}
		if strings.Contains(got, "*") {
			t.Errorf("%s: 尺寸 %q 用了「宽*高」写法，兼容模式会 400", tc.name, got)
		}
		if !format.MatchString(got) {
			t.Errorf("%s: 尺寸 %q 不是「宽x高」", tc.name, got)
		}
	}
}
