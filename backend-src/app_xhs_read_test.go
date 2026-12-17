package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestParseXhsSuggestedTopics(t *testing.T) {
	var out map[string]any
	raw := `{"code":0,"success":true,"data":{"topic_dto_list":[
		{"id":"a","name":"howto入门codex","link":"xhsdiscover://topic/v2/a","discuss_num_desc":"1.6亿浏览","hot_topic":true},
		{"id":"a","name":"重复","link":"","discuss_num_desc":""},
		{"id":"b","name":"开发者选项","link":"xhsdiscover://topic/v2/b","discuss_num_desc":"510.6万浏览"}
	]}}`
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatal(err)
	}
	got := parseXhsSuggestedTopics(out)
	if len(got) != 2 {
		t.Fatalf("应去重后保留 2 条，实际 %d", len(got))
	}
	if got[0].Name != "howto入门codex" || got[0].DiscussNumDesc != "1.6亿浏览" || !got[0].Hot {
		t.Fatalf("第一条解析错误：%+v", got[0])
	}
	if got[1].ID != "b" || got[1].Name != "开发者选项" {
		t.Fatalf("第二条解析错误：%+v", got[1])
	}
}

func TestParseXhsSearchedTopics(t *testing.T) {
	var out map[string]any
	raw := `{"code":0,"success":true,"data":{"topics":[
		{"topic_info_dto":{"id":"x","name":"课题","link":"xhsdiscover://topic/v2/x","discuss_num_desc":"3.3亿浏览","hot_topic":false}},
		{"topic_info_dto":{"id":"y","name":"课题组","link":"xhsdiscover://topic/v2/y","discuss_num_desc":"1.9亿浏览","hot_topic":true}}
	]}}`
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatal(err)
	}
	got := parseXhsSearchedTopics(out)
	if len(got) != 2 || got[0].Name != "课题" || got[1].Hot != true {
		t.Fatalf("搜索结果解析错误：%+v", got)
	}
}

func TestXhsPostedNoteLink(t *testing.T) {
	got := xhsPostedNoteLink("686df64a000000001202d257", "abc+/=")
	want := "https://www.xiaohongshu.com/explore/686df64a000000001202d257?xsec_token=abc%2B%2F%3D&xsec_source=pc_creatormng"
	if got != want {
		t.Fatalf("笔记地址错误：\n got %s\nwant %s", got, want)
	}
	if empty := xhsPostedNoteLink("id", "  "); empty != "https://www.xiaohongshu.com/explore/id" {
		t.Fatalf("空 token 不应拼查询参数：%s", empty)
	}
}

func TestXhsResultMessageIncludesWarnings(t *testing.T) {
	result := &xhsDraftResult{
		Images:   2,
		Saved:    true,
		Warnings: []string{"话题「测试」未应用：没有等到话题联想结果"},
	}
	message := xhsResultMessage(result, "暂存离开")
	if !strings.Contains(message, "话题「测试」未应用") {
		t.Fatalf("结果提示没有带出 warning：%s", message)
	}
}
