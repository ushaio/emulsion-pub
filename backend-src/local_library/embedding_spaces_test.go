package local_library

import (
	"context"
	"testing"
)

// TestEmbeddingIndexSpacesSurviveSnapshotLoss 钉住「重开 app 之后界面仍然知道这个库编过
// 向量」这件事：Spaces / Stored 必须来自库文件（asset_embeddings），而不是进程内那一次
// 运行的快照。清掉快照之后 Stored 仍是真实条数，界面的就绪判定才不会在重启后把
// 「已经有了几万条向量」显示成「未开始」、把「语义排序」开关一直禁用着。
func TestEmbeddingIndexSpacesSurviveSnapshotLoss(t *testing.T) {
	harness := embeddingIndexTestHarness(t, 3, nil)
	harness.start(t, EmbeddingIndexScope{})
	finished := harness.finished(t)
	if finished.Indexed != 3 || finished.Failed != 0 {
		t.Fatalf("索引结果不对：%+v", finished)
	}
	harness.waitRunStopped(t)

	ctx := context.Background()
	status := harness.manager.EmbeddingIndexWithSpaces(ctx)
	if status.Stored != 3 {
		t.Fatalf("Stored 应为 3，得到 %d（spaces=%+v）", status.Stored, status.Spaces)
	}
	if len(status.Spaces) != 1 {
		t.Fatalf("应只有 1 个向量空间，得到 %+v", status.Spaces)
	}
	space := status.Spaces[0]
	if space.Grid != fakeEmbeddingDefaultGrid || space.TextOnly {
		t.Fatalf("空间形状不对（网格应为插件默认 %d 且不是文本空间）：%+v", fakeEmbeddingDefaultGrid, space)
	}
	if space.Count != 3 {
		t.Fatalf("空间条数应为 3，得到 %d", space.Count)
	}

	// 模拟新进程：进程内快照没有了。Spaces / Stored 只能从库里读出来。
	harness.manager.embeddingIndexMu.Lock()
	harness.manager.embeddingIndex = EmbeddingIndexStatus{}
	harness.manager.embeddingIndexMu.Unlock()
	if snapshot := harness.manager.EmbeddingIndex(); snapshot.Processed != 0 {
		t.Fatalf("快照应已清空，得到 Processed=%d", snapshot.Processed)
	}
	reopened := harness.manager.EmbeddingIndexWithSpaces(ctx)
	if reopened.Stored != 3 {
		t.Fatalf("清掉进程内快照后 Stored 仍应为 3，得到 %d", reopened.Stored)
	}
}

// TestEmbeddingIndexSpacesEmptyBeforeAnyRun 说明空与「读不出来」的区别：库打开着、但一条
// 向量都没编过时，Spaces 是空、Stored 是 0——这正是界面要显示「未建索引」的依据。
func TestEmbeddingIndexSpacesEmptyBeforeAnyRun(t *testing.T) {
	harness := embeddingIndexTestHarness(t, 2, nil)
	status := harness.manager.EmbeddingIndexWithSpaces(context.Background())
	if status.Stored != 0 || len(status.Spaces) != 0 {
		t.Fatalf("还没编过就该是空的，得到 stored=%d spaces=%+v", status.Stored, status.Spaces)
	}
}
