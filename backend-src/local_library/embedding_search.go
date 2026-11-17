package local_library

import (
	"context"
	"errors"
	"fmt"
	"log"
	"sort"
	"strconv"
	"strings"

	"mo-gallery-desktop/storage_plugins"
)

// ── 查询路径（设计文档 §3 阶段 A1「一句话找图」） ─────────────────────────
//
// 索引侧（embedding_index.go）负责把库里的图变成向量，这里是它的读者：把一句话编成
// 查询向量，在同一个向量空间里做暴力 KNN 余弦，再与 FTS5 的关键词排名融成一个顺序。
// 三条不变量：
//
//  1. query 与库内向量必须落在同一个 (model_id, model_version, dim) 空间里，派生与
//     校验都走 embeddingIndexTargetFrom（embedding_index.go:543）。另写一套派生是
//     这一步最容易犯的错，而它的症状是「搜出一堆看似合理的错结果」而不是报错。
//  2. FTS5 不被替换。关键词通道照旧是 buildAssetWhere 里那条 MATCH，语义只额外贡献
//     一份排名；融合只改变顺序，不改变候选集语义（筛选全部先在 SQL 里落地）。
//  3. 语义通道算不出来时必须能降级：ListAssets 静默回落纯 FTS5（listAssetsSemantic），
//     严格入口 SearchAssetsSemantic 则把可判定的错误原样交出去。
//
// 为什么单开一个文件、而不是把这些塞进 store.go：查询路径的失败面与列表页完全不同
// （插件没装 / 模型没下 / 这张库还没建过向量），把它单独放一处才好在同一屏里看清
// 「哪些错要降级、哪些错必须抛」。

const (
	// embeddingSearchPrompt 是插件声明的非对称检索 **query 侧** 任务前缀。索引侧用
	// "document"（embedding_index.go 的 embeddingIndexDocumentPrompt），查询侧必须用
	// "searchQuery"：两者是同一个模型的两个不同投影，用错前缀不会报错，只会让召回
	// 变得莫名其妙。
	embeddingSearchPrompt = "searchQuery"

	// embeddingSearchRankWindow 是每个通道各自取前多少名参与融合。融合结果因此有界
	// （≤ 2×窗口），AssetPage.Total 报的就是融合后的大小——语义检索天生是「最相关
	// 的前 N 张」，不是「全库排序」。
	embeddingSearchRankWindow = 200

	// embeddingSearchRRFConstant 是 RRF（reciprocal rank fusion）的平滑常数：
	// score(id) = Σ 1/(k + rank)。用排名而不是原始分数，是因为余弦与 bm25 的尺度
	// 不可比；RRF 也不需要任何一边做归一化。60 是常规取值，它让「两个通道都排第一」
	// 与「只在单个通道排第一」的差距小于一个名次，从而保留两边的贡献。
	embeddingSearchRRFConstant = 60

	// embeddingSearchImageSpaceSuffix 是图像向量空间 model_version 的尾巴；文本空间
	// 是 "+txt"。两者不共享投影，默认只搜图像空间（A1 = 用文字找图）。
	embeddingSearchImageSpaceSuffix = "+img"
	embeddingSearchTextSpaceSuffix  = "+txt"
)

// embeddingSearchSpace 是库里真实存在的一个向量空间（见 types.go 的 SemanticQuery）。
type embeddingSearchSpace struct {
	ModelID      string
	ModelVersion string
	Dim          int
	// Grid 从 model_version 的派生串里解析；文本空间不含网格段，解析不出来时为 0。
	Grid     int
	TextOnly bool
	Rows     int64
}

// shouldSearchSemantically 决定这次查询走不走混合排序。判据只有一条：调用方给了语义条件，
// 且这个条件是「一句话」或「一张图」。只给关键词（Search）时完全不碰 embedding 插件。
func shouldSearchSemantically(query AssetQuery) bool {
	if query.Semantic == nil {
		return false
	}
	return strings.TrimSpace(query.Semantic.Text) != "" || strings.TrimSpace(query.Semantic.AssetID) != ""
}

// embeddingSearchIsImageQuery 判断这次语义条件是不是「以图搜图」。它决定三件事：查询向量
// 从哪来（编一张图而不是一句话）、要不要 searchQuery 前缀、以及通道算不出来时能不能降级。
func embeddingSearchIsImageQuery(query AssetQuery) bool {
	return query.Semantic != nil && strings.TrimSpace(query.Semantic.AssetID) != ""
}

// SearchAssetsSemantic 是语义检索的严格入口：没有语义条件时它等价于普通列表查询
// （这样调用方不必分叉），有语义条件而通道不可用时把可判定的错误原样返回，调用方据此
// 决定是回落 FTS5 还是把原因显示出来（EmbeddingInferenceErrorCode / ErrorCode）。
//
// 列表页走的不是这个入口而是 ListAssets：那里必须静默降级，见 listAssetsSemantic。
func (m *Manager) SearchAssetsSemantic(ctx context.Context, query AssetQuery) (AssetPage, error) {
	session, err := m.currentSession()
	if err != nil {
		return AssetPage{}, err
	}
	session.mu.RLock()
	scan := session.scan
	session.mu.RUnlock()
	if !shouldSearchSemantically(query) {
		return session.store.listAssets(ctx, query, session.manifest.LibraryID, scan)
	}
	return m.searchAssetsSemantic(ctx, session, query, scan)
}

// listAssetsSemantic 是 ListAssets 的混合分支：语义通道能算就用融合结果，算不了
// （插件没装 / 模型没下 / 库里还没建向量）就静默回落纯 FTS5。列表页不允许因为语义检索
// 不可用而报错或变空——否则「装了插件但还没建向量」这段时间里搜索框会从可用变成坏掉。
func (m *Manager) listAssetsSemantic(session *librarySession, query AssetQuery, scan ScanStatus) (AssetPage, error) {
	page, err := m.searchAssetsSemantic(session.ctx, session, query, scan)
	if err == nil {
		return page, nil
	}
	if !embeddingSearchDegradable(err) {
		return AssetPage{}, err
	}
	if embeddingSearchIsImageQuery(query) {
		// 以图搜图没有「关键词版本」可回落：摘掉 Semantic 之后剩下的就是一条不带 search
		// 的全库列表，用户看到的是「搜出来一整库」这种看似成功、实则无关的结果。宁可把
		// 原因报出来（界面据此说明「还没建图像向量 / 插件不可用」）。
		return AssetPage{}, err
	}
	log.Printf("[local-library] semantic search unavailable, falling back to keyword search: %s", err)
	fallback := query
	fallback.Semantic = nil
	return session.store.listAssets(session.ctx, fallback, session.manifest.LibraryID, scan)
}

// embeddingSearchDegradable 判断一个语义检索错误是否该让 ListAssets 静默回落。
// 判据只有两条：插件侧报出来的错（没装 / 没启用 / 模型没下 / 推理失败），或者「语义
// 检索现在算不出可信结果」这一类（库里没有可比的向量空间、空间不是当前后端编的、空间
// 档位与当前声明对不上）。其余错误（调用方显式钉住的维度不符、筛选值非法、游标坏、
// SQL 出错）是调用方或数据自己的问题，必须原样抛出去——静默回落只会把 bug 藏起来。
func embeddingSearchDegradable(err error) bool {
	if err == nil {
		return false
	}
	if EmbeddingInferenceErrorCode(err) != "" {
		return true
	}
	var appErr *AppError
	if errors.As(err, &appErr) && appErr.Code == ErrSemanticUnavailable {
		return true
	}
	return false
}

// searchAssetsSemantic 是这条路径的主干：选空间 → 编查询向量 → 取候选集 → 两个通道
// → RRF 融合 → 按游标取一页 → 用列表页的取行逻辑回填 DTO。
func (m *Manager) searchAssetsSemantic(ctx context.Context, session *librarySession, query AssetQuery, scan ScanStatus) (AssetPage, error) {
	store := session.store
	text := strings.TrimSpace(query.Semantic.Text)
	client, err := m.requireEmbeddingInference()
	if err != nil {
		return AssetPage{}, err
	}
	declaration, err := client.declaration(ctx)
	if err != nil {
		return AssetPage{}, err
	}
	// 只有文本查询才需要 searchQuery 前缀：图像查询走的是与索引侧完全对称的「不带前缀的
	// image 任务」（见 embeddingIndexTargetFrom 里 prompt 只在 TextOnly 时才有值），要求
	// 插件为图像检索再声明一个 prompt 是多余的。
	if !embeddingSearchIsImageQuery(query) && len(declaration.Prompts) > 0 && !containsString(declaration.Prompts, embeddingSearchPrompt) {
		return AssetPage{}, newError(ErrSemanticUnavailable, fmt.Sprintf("embedding 插件没有声明 %q 检索任务前缀（声明为 %v）", embeddingSearchPrompt, declaration.Prompts), nil)
	}
	// 当前后端不认图像时，以图搜图要在这里就停住。否则会走到「库里有旧图像空间、但派生
	// 串已经对不上」那条更绕的报错上，用户看到的是「空间不一致」，而他真正该知道的是
	// 「现在用的这个模型站不能按图搜图」。
	if embeddingSearchIsImageQuery(query) && declaration.TextOnly {
		return AssetPage{}, newError(ErrSemanticUnavailable, "当前 embedding 后端只支持文本，无法以图搜图", nil)
	}
	spaces, err := store.embeddingSearchSpaces(ctx)
	if err != nil {
		return AssetPage{}, err
	}
	space, err := embeddingSearchSelectSpace(declaration, spaces, query.Semantic, embeddingSearchIsImageQuery(query))
	if err != nil {
		return AssetPage{}, err
	}
	if query.Semantic.Dim > 0 && query.Semantic.Dim != space.Dim {
		// 维度不同就是不同的向量空间。截断到低维（MRL）在这里是**错的**：调用方明确
		// 要的是另一个空间的语义，凑出来的分数看起来完全合理，却和库里的向量无关。
		return AssetPage{}, newError(ErrInvalidScope, fmt.Sprintf("查询请求的向量维度 %d 与库内向量空间 %s/%s 的维度 %d 不一致", query.Semantic.Dim, space.ModelID, space.ModelVersion, space.Dim), map[string]any{
			"requestedDim": query.Semantic.Dim,
			"spaceDim":     space.Dim,
			"modelId":      space.ModelID,
			"modelVersion": space.ModelVersion,
		})
	}
	// 与索引侧同一套派生：把选中的空间再按插件声明重建一次 model_id / model_version。
	// 对不上说明这个空间不是当前插件编出来的（revision / variant / 网格 / 维度 / 模态
	// 任一换档都会体现在派生串里），宁可显式报错也不要拿两套空间的向量互比。
	target, err := embeddingIndexTargetFrom(declaration, EmbeddingIndexScope{
		Dim:          space.Dim,
		Grid:         space.Grid,
		TextOnly:     space.TextOnly,
		ModelID:      query.Semantic.ModelID,
		ModelVersion: query.Semantic.ModelVersion,
	})
	if err != nil {
		return AssetPage{}, err
	}
	if target.ModelID != space.ModelID {
		// 空间属于另一个编码器。这不是「查询写错了」，而是「这个空间不该拿来比」——
		// 与上面那条一样按可降级处理：列表页回落关键词，严格入口给出可判定的原因。
		return AssetPage{}, newError(ErrSemanticUnavailable, fmt.Sprintf("库内向量空间 %s/%s 不是当前编码后端（%s）编出来的，请重新构建索引", space.ModelID, space.ModelVersion, target.ModelID), map[string]any{
			"derivedModelId":    target.ModelID,
			"spaceModelId":      space.ModelID,
			"spaceModelVersion": space.ModelVersion,
		})
	}
	if target.ModelVersion != space.ModelVersion {
		// 同一个编码器（model_id 相同）但派生串不同：换过量化档位、向量维度、图像网格，
		// 或者插件 revision 变了。这一支以前报 ErrInvalidScope，但它不是「调用方查错了」
		// ——用户就是在设置里换了个精度档，语义检索不该因此把搜索框弄坏。所以按可降级
		// 处理：列表页回落关键词，严格入口给出可判定的原因。
		//
		// 能被走到这里，说明调用方没有显式钉住空间（钉住时 ModelVersion 会原样进
		// scope，派生出来必然相等），所以「版本对不上」只可能是库里还没按新档位重建。
		return AssetPage{}, newError(ErrSemanticUnavailable, fmt.Sprintf("库内向量空间 %s 与当前声明的 %s 不是同一档（换过量化精度、向量维度、图像网格或插件版本），请重新构建索引", space.ModelVersion, target.ModelVersion), map[string]any{
			"derivedModelId":      target.ModelID,
			"derivedModelVersion": target.ModelVersion,
			"spaceModelId":        space.ModelID,
			"spaceModelVersion":   space.ModelVersion,
		})
	}
	// 查询向量与库内向量同维，而且必须由同一套归一化产生：文本走插件声明的 searchQuery
	// 前缀，图像走索引侧同一条预处理 + 同一次 image 调用（见 embeddingSearchAssetVector）；
	// 两条路最后都过 embeddingVectorForSpace，所以「正好 dim 维、范数为 1」这件事与写入侧
	// 是同构的。
	var queryVector []float32
	if embeddingSearchIsImageQuery(query) {
		queryVector, err = embeddingSearchAssetVector(ctx, session, client, target, AssetID(strings.TrimSpace(query.Semantic.AssetID)))
	} else {
		response, textErr := client.text(ctx, EmbeddingInferenceTextRequest{Prompt: embeddingSearchPrompt, Text: text, Dim: space.Dim})
		if textErr != nil {
			return AssetPage{}, textErr
		}
		queryVector, err = embeddingVectorForSpace(response, space.Dim)
	}
	if err != nil {
		return AssetPage{}, err
	}
	// 除关键词以外的一切筛选先在 SQL 里落地：语义只在候选集内重排，不能绕过
	// 文件夹 / 评分 / 标签 / 集合 / availability 这些既有条件。
	filterQuery := query
	filterQuery.Semantic = nil
	filterQuery.Search = ""
	filterQuery.Cursor = ""
	filterQuery.Limit = 0
	candidates, _, err := store.assetIDsForQuery(ctx, filterQuery)
	if err != nil {
		return AssetPage{}, err
	}
	candidateSet := make(map[AssetID]struct{}, len(candidates))
	for _, id := range candidates {
		candidateSet[id] = struct{}{}
	}
	if embeddingSearchIsImageQuery(query) {
		// 查询图自己是必然的第一名（余弦恒为 1）。不移除它，用户看到的就是"第一张正是
		// 我刚右键的那张"，其余名次被整体后推一位——那不是搜索结果，是回声。
		delete(candidateSet, AssetID(strings.TrimSpace(query.Semantic.AssetID)))
	}
	semanticRank, err := store.embeddingSearchSemanticRank(ctx, space, queryVector, candidateSet)
	if err != nil {
		return AssetPage{}, err
	}
	keywordRank, err := store.embeddingSearchKeywordRank(ctx, filterQuery, buildAssetSearchQuery(query.Search))
	if err != nil {
		return AssetPage{}, err
	}
	order, scores := embeddingSearchFuse(keywordRank, semanticRank)
	page, err := store.embeddingSearchPage(ctx, query, session.manifest.LibraryID, scan, order, scores)
	if err != nil {
		return AssetPage{}, err
	}
	return page, nil
}

// embeddingSearchAssetVector 把一张库内照片编成查询向量——「以图搜图」的 query 侧。
//
// 它与索引侧的 encode（embedding_index.go:507）刻意走同一条路：resolveWithinRoot →
// faceImageForAnalysis（长边缩到人脸/嵌入共用的上限、转 RGB8）→ 插件的 image 任务 →
// embeddingVectorForSpace 归一化。不直接复用 embeddingIndexRun，是因为那个类型绑着
// 「往 asset_embedding_status 写行」的职责，而搜一次图不该改变「这个库索引到哪了」。
//
// 也不先去 asset_embeddings 捞现成向量：这张图可能还没被这一轮索引编到，而「右键就能搜」
// 不该依赖索引恰好跑过它。现编一次的代价正好等于索引侧编一张图的代价，结论也更可信。
func embeddingSearchAssetVector(ctx context.Context, session *librarySession, client *embeddingInferenceClient, target embeddingIndexTarget, assetID AssetID) ([]float32, error) {
	asset, found, err := session.store.embeddingIndexAssetByID(ctx, assetID)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, newError(ErrAssetNotFound, "找不到要以图搜图的这张照片", map[string]any{"assetId": string(assetID)})
	}
	path, err := resolveWithinRoot(session.root, asset.RelativePath)
	if err != nil {
		return nil, err
	}
	image, err := faceImageForAnalysis(ctx, path, asset.Orientation)
	if err != nil {
		return nil, err
	}
	response, err := client.image(ctx, EmbeddingInferenceImageRequest{
		Image: EmbeddingInferenceImage{Width: image.Width, Height: image.Height, RGB: image.RGB},
		Grid:  target.Grid,
		Dim:   target.Dim,
	})
	if err != nil {
		return nil, err
	}
	return embeddingVectorForSpace(response, target.Dim)
}

// embeddingSearchSpaces 列出库里真实存在的向量空间，供检索侧挑一个来比。它只做类型转换：
// SQL 与派生串解析都在 listEmbeddingSpaces（embedding_index_store.go），因为界面上的
// 「这个库建了多少」要的正是同一份答案。
func (s *store) embeddingSearchSpaces(ctx context.Context) ([]embeddingSearchSpace, error) {
	found, err := s.listEmbeddingSpaces(ctx)
	if err != nil {
		return nil, err
	}
	spaces := make([]embeddingSearchSpace, 0, len(found))
	for _, space := range found {
		spaces = append(spaces, embeddingSearchSpace{
			ModelID:      space.ModelID,
			ModelVersion: space.ModelVersion,
			Dim:          space.Dim,
			Grid:         space.Grid,
			TextOnly:     space.TextOnly,
			Rows:         int64(space.Count),
		})
	}
	return spaces, nil
}

// embeddingSearchSpaceShape 从 model_version 的派生串里取回网格与模态。派生串的生产者
// 是 embeddingModelVersionFrom（embedding_index.go:617），这里是它唯一的读者；解析不出
// 来的段一律当未知（网格 0），让上层用 embeddingIndexTargetFrom 去显式报错，而不是在这里猜。
func embeddingSearchSpaceShape(modelVersion string) (grid int, textOnly bool) {
	for _, part := range strings.Split(modelVersion, "+") {
		if len(part) < 2 {
			continue
		}
		switch part[0] {
		case 'g':
			if value, err := strconv.Atoi(part[1:]); err == nil {
				grid = value
			}
		case 't':
			if part == "txt" {
				textOnly = true
			}
		}
	}
	return grid, textOnly
}

// embeddingSearchSelectSpace 从库里真实存在的空间里挑一个来比。选择必须确定性：同一个库
// 同一个查询两次搜出来的顺序不能不一样，所以候选多于一个时按固定优先级收敛。
// imageQuery 为真时只会返回图像空间（见下方模态那一段）。
func embeddingSearchSelectSpace(declaration storage_plugins.EmbeddingModelSpecs, spaces []embeddingSearchSpace, requested *SemanticQuery, imageQuery bool) (embeddingSearchSpace, error) {
	candidates := make([]embeddingSearchSpace, 0, len(spaces))
	for _, space := range spaces {
		if requested.ModelID != "" && space.ModelID != requested.ModelID {
			continue
		}
		if requested.ModelVersion != "" && space.ModelVersion != requested.ModelVersion {
			continue
		}
		candidates = append(candidates, space)
	}
	if len(candidates) == 0 {
		return embeddingSearchSpace{}, newError(ErrSemanticUnavailable, "资源库里还没有可比的向量空间", map[string]any{"spaces": embeddingSearchSpaceNames(spaces)})
	}
	// 没有显式钉住空间时先收敛到当前插件派生的那个 model_id：库里并存两个编码器时
	// 不能把另一个编码器的向量当成可比的。
	if requested.ModelID == "" {
		expected := embeddingModelIDFrom(declaration)
		matching := make([]embeddingSearchSpace, 0, len(candidates))
		for _, space := range candidates {
			if space.ModelID == expected {
				matching = append(matching, space)
			}
		}
		if len(matching) > 0 {
			candidates = matching
		} else {
			// 库里一个由当前后端编出来的空间都没有——最常见的成因就是刚在设置里把编码
			// 后端从本地模型换成模型站（或换回来）。这时如果继续往下走，就会拿另一个
			// 编码器的空间去和当前后端的派生串比对，最后报出「向量维度 256 不在可选维度
			// [1536] 内」这种看起来像 bug 的错。真实原因只有一个：还没为新后端建索引。
			return embeddingSearchSpace{}, newError(ErrSemanticUnavailable, fmt.Sprintf("当前编码后端（%s）在资源库里还没有向量空间，请先在资源库里重新构建索引", expected), map[string]any{
				"spaces":  embeddingSearchSpaceNames(spaces),
				"modelId": expected,
			})
		}
	}
	// 模态：文字找图默认只要图像空间（A1 = 用文字找图）。库里只有文本空间时退到文本空间
	// ——那是同一次非对称检索的另一头（searchQuery vs document），比直接降级更有用。以图
	// 搜图没有这条退路：图像向量与文本向量是同一个模型的两个不同投影，互比不报错，只会
	// 给出一堆看似合理的错结果。
	images := make([]embeddingSearchSpace, 0, len(candidates))
	for _, space := range candidates {
		if !space.TextOnly {
			images = append(images, space)
		}
	}
	if len(images) > 0 {
		candidates = images
	} else if imageQuery {
		return embeddingSearchSpace{}, newError(ErrSemanticUnavailable, "资源库里还没有图像向量空间，无法以图搜图", map[string]any{"spaces": embeddingSearchSpaceNames(spaces)})
	} else {
		texts := make([]embeddingSearchSpace, 0, len(candidates))
		for _, space := range candidates {
			if space.TextOnly {
				texts = append(texts, space)
			}
		}
		if len(texts) == 0 {
			return embeddingSearchSpace{}, newError(ErrSemanticUnavailable, "资源库里没有可比的向量空间", map[string]any{"spaces": embeddingSearchSpaceNames(spaces)})
		}
		candidates = texts
	}
	if len(candidates) == 1 {
		return candidates[0], nil
	}
	// 同一编码器编过多个档位（不同网格 / 维度）时优先取插件声明的默认档，
	// 挑不到就取行数最多的那个；并列再按 model_version 升序。必须确定性。
	if target, err := embeddingIndexTargetFrom(declaration, EmbeddingIndexScope{}); err == nil {
		for _, space := range candidates {
			if space.ModelID == target.ModelID && space.ModelVersion == target.ModelVersion {
				return space, nil
			}
		}
	}
	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].Rows != candidates[j].Rows {
			return candidates[i].Rows > candidates[j].Rows
		}
		return candidates[i].ModelVersion < candidates[j].ModelVersion
	})
	return candidates[0], nil
}

func embeddingSearchSpaceNames(spaces []embeddingSearchSpace) []string {
	names := make([]string, 0, len(spaces))
	for _, space := range spaces {
		names = append(names, fmt.Sprintf("%s/%s(dim=%d,rows=%d)", space.ModelID, space.ModelVersion, space.Dim, space.Rows))
	}
	return names
}

// embeddingSearchSemanticRank 是语义通道：读该空间全部向量，在候选集内算余弦并按分数
// 排出一份排名。向量索引时已经 L2 归一化（embeddingVectorForSpace），所以余弦就是点积。
//
// 与 assetEmbeddingRows 的**有意差异**：坏行（解不出来、长度与空间不符）在这里跳过并
// 计数，而不是让整次查询失败。写入侧的坏行该立刻炸（那是写入者自己的错），但读者侧的
// 一行坏向量不该让整库搜不出来。零向量同样跳过——它没有方向，点积恒为 0，混进排名里
// 会假装自己是一个「最不相关」的合法结果。
func (s *store) embeddingSearchSemanticRank(ctx context.Context, space embeddingSearchSpace, queryVector []float32, candidates map[AssetID]struct{}) ([]AssetID, error) {
	if len(candidates) == 0 {
		return nil, nil
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT asset_id, dim, embedding
		FROM asset_embeddings
		WHERE model_id = ? AND model_version = ?
		ORDER BY asset_id`, space.ModelID, space.ModelVersion)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	hits := make([]embeddingSearchHit, 0, len(candidates))
	skipped := 0
	for rows.Next() {
		var assetID string
		var declaredDim int
		var encoded []byte
		if err := rows.Scan(&assetID, &declaredDim, &encoded); err != nil {
			return nil, err
		}
		if _, ok := candidates[AssetID(assetID)]; !ok {
			continue
		}
		vector, err := decodeEmbedding(encoded)
		if err != nil || (space.Dim > 0 && len(vector) != space.Dim) {
			skipped++
			continue
		}
		if embeddingVectorIsZero(vector) {
			skipped++
			continue
		}
		hits = append(hits, embeddingSearchHit{AssetID: AssetID(assetID), Score: faceVectorDot(queryVector, vector)})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if skipped > 0 {
		log.Printf("[local-library] semantic search skipped %d unusable vector row(s) in %s/%s", skipped, space.ModelID, space.ModelVersion)
	}
	// 分数降序，并列按 asset_id 升序：并列必须有名次兜底，否则同一请求两次的顺序可能不同。
	sort.SliceStable(hits, func(i, j int) bool {
		if hits[i].Score != hits[j].Score {
			return hits[i].Score > hits[j].Score
		}
		return hits[i].AssetID < hits[j].AssetID
	})
	if len(hits) > embeddingSearchRankWindow {
		hits = hits[:embeddingSearchRankWindow]
	}
	rank := make([]AssetID, 0, len(hits))
	for _, hit := range hits {
		rank = append(rank, hit.AssetID)
	}
	return rank, nil
}

// embeddingSearchKeywordRank 是关键词通道：FTS5 照旧做匹配与排序（bm25），这里只是把
// 同一套筛选条件加进去取前若干名的 id。filterQuery 已经把 Search 清掉，所以筛选条件与
// 候选集查询完全一致——两个通道看到的是同一个候选集，融合才有意义。
func (s *store) embeddingSearchKeywordRank(ctx context.Context, filterQuery AssetQuery, search string) ([]AssetID, error) {
	if search == "" {
		return nil, nil
	}
	// 关键词排在改名/加标签之后第一次搜索时也要生效，与 listAssets 一样先冲一次脏队列。
	if err := s.flushAssetSearch(ctx); err != nil {
		return nil, err
	}
	availability := filterQuery.Availability
	if availability == "" {
		availability = "active"
	}
	excludedFolders, err := s.excludedFolderKeys(ctx)
	if err != nil {
		return nil, err
	}
	where, args, err := buildAssetWhere(filterQuery, availability, excludedFolders)
	if err != nil {
		return nil, err
	}
	queryArgs := make([]any, 0, len(args)+2)
	queryArgs = append(queryArgs, search)
	queryArgs = append(queryArgs, args...)
	queryArgs = append(queryArgs, embeddingSearchRankWindow)
	rows, err := s.db.QueryContext(ctx, `
		SELECT a.id
		FROM asset_search
		JOIN assets a ON a.local_id = asset_search.rowid
		LEFT JOIN folders f ON f.id = a.folder_id
		LEFT JOIN exif e ON e.asset_id = a.id
		WHERE asset_search MATCH ? AND `+strings.Join(where, " AND ")+`
		ORDER BY bm25(asset_search)
		LIMIT ?`, queryArgs...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var rank []AssetID
	for rows.Next() {
		var id AssetID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		rank = append(rank, id)
	}
	return rank, rows.Err()
}

// embeddingSearchHit 是语义通道里的一条候选。
type embeddingSearchHit struct {
	AssetID AssetID
	Score   float64
}

// embeddingSearchFuse 把两个通道的排名融成一个顺序：RRF（reciprocal rank fusion），
// score(id) = Σ 1/(k + rank)，rank 从 1 起，缺席的通道贡献 0。用排名而不是原始分数，
// 是因为余弦与 bm25 的尺度不可比，RRF 也不需要任何一边做归一化；k 见常量说明。
// 并列按 asset_id 升序兜底，保证同一请求两次得到同一顺序。
func embeddingSearchFuse(keyword, semantic []AssetID) ([]AssetID, map[AssetID]float64) {
	if len(keyword) > embeddingSearchRankWindow {
		keyword = keyword[:embeddingSearchRankWindow]
	}
	if len(semantic) > embeddingSearchRankWindow {
		semantic = semantic[:embeddingSearchRankWindow]
	}
	scores := make(map[AssetID]float64, len(keyword)+len(semantic))
	order := make([]AssetID, 0, len(keyword)+len(semantic))
	seen := make(map[AssetID]struct{}, len(keyword)+len(semantic))
	for _, channel := range [2][]AssetID{keyword, semantic} {
		for index, id := range channel {
			if _, ok := seen[id]; !ok {
				seen[id] = struct{}{}
				order = append(order, id)
			}
			scores[id] += 1 / float64(embeddingSearchRRFConstant+index+1)
		}
	}
	sort.Slice(order, func(i, j int) bool {
		if scores[order[i]] != scores[order[j]] {
			return scores[order[i]] > scores[order[j]]
		}
		return order[i] < order[j]
	})
	return order, scores
}

// embeddingSearchPage 把融合后的顺序切成游标分页的一页，并用列表页既有的取行逻辑回填
// DTO。游标沿用 value+id 的形状（store.go:1017 的 cursorValue），value 是 RRF 分数：
// 它与既有的「按排序值定位」语义同形，只是排序值换成了融合分数，所以翻页不会因为
// 序号的语义而漂移。
func (s *store) embeddingSearchPage(ctx context.Context, query AssetQuery, libraryID LibraryID, scan ScanStatus, order []AssetID, scores map[AssetID]float64) (AssetPage, error) {
	limit := query.Limit
	if limit <= 0 {
		limit = 60
	}
	if limit > 200 {
		limit = 200
	}
	start := 0
	if query.Cursor != "" {
		cursor, err := decodeCursor(query.Cursor)
		if err != nil {
			return AssetPage{}, newError(ErrInvalidPath, "分页游标无效", nil)
		}
		score, err := strconv.ParseFloat(cursor.Value, 64)
		if err != nil {
			return AssetPage{}, newError(ErrInvalidPath, "分页游标无效", nil)
		}
		// 融合顺序是「分数降序、并列按 id 升序」，所以下一页的起点是第一个严格排在上一条
		// 之后的位置。predicate 在这个顺序上是单调的（false→true），可以直接二分。
		start = sort.Search(len(order), func(i int) bool {
			current := scores[order[i]]
			return current < score || (current == score && string(order[i]) > cursor.ID)
		})
	}
	if start > len(order) {
		start = len(order)
	}
	hasMore := len(order)-start > limit
	pageIDs := order[start:]
	if len(pageIDs) > limit {
		pageIDs = pageIDs[:limit]
	}
	page := AssetPage{
		Items:      make([]AssetDTO, 0, len(pageIDs)),
		Total:      int64(len(order)),
		IsComplete: scan.State == "completed",
		Scan:       scan,
	}
	if hasMore && len(pageIDs) > 0 {
		last := pageIDs[len(pageIDs)-1]
		page.NextCursor = encodeCursor(strconv.FormatFloat(scores[last], 'g', -1, 64), string(last))
	}
	if len(pageIDs) == 0 {
		return page, nil
	}
	// 用列表页那条 50 列的取行路径回填 DTO（缩略图 URL、组织信息、剪辑等），只是把
	// 「取哪些行」换成我们排好的这一小段。Search 与 Semantic 都要清掉：候选集已经
	// 是关键词命中与语义命中的并集，再过滤一次会把语义独有命中整批砍掉。
	fetch := query
	fetch.Semantic = nil
	fetch.Search = ""
	fetch.Cursor = ""
	fetch.Sort = ""
	fetch.SortDirection = ""
	fetch.Limit = len(pageIDs)
	fetch.IDs = make([]string, 0, len(pageIDs))
	for _, id := range pageIDs {
		fetch.IDs = append(fetch.IDs, string(id))
	}
	fetched, err := s.listAssets(ctx, fetch, libraryID, scan)
	if err != nil {
		return AssetPage{}, err
	}
	// SQL 只负责取行，顺序是这里的：按融合顺序重排。
	position := make(map[AssetID]int, len(pageIDs))
	for index, id := range pageIDs {
		position[id] = index
	}
	items := fetched.Items
	sort.SliceStable(items, func(i, j int) bool {
		return position[items[i].ID] < position[items[j].ID]
	})
	page.Items = items
	return page, nil
}
