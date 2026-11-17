package mcp

import "encoding/json"

// Desktop MCP：把「用户此刻打开的那一页」交给外部 CLI Agent（Claude Code / Codex /
// opencode）：既读它的内容，也把改写结果写回去。与 Zine MCP 共用同一台协议机（见
// zine_mcp.go 的 mcpScene），差别只有两点：场景说明与工具目录，以及工具由前端回答
// 而不是 zine 编辑器。
//
// 关于写：早先这里只有读，理由是「外部 Agent 要改文章时写的是它自己 CLI 工作目录里的
// 文件」。实际用下来这条不成立 —— 用户指的是**应用里打开的那一篇**，不在那个工作目录里，
// 于是模型只能把整段改写贴进对话让用户自己复制。现在补一条写通道，但落点仍是宿主：
// 前端收到 page_apply_edit 后按原文定位、弹差异浮窗、用户点确认才以一次事务写入编辑器，
// 因此「能不能改」始终由用户当场决定（和 zine 的宿主校验 + 可撤销改动集同一个思路）。
const (
	// DesktopMCPPageReadContext 读取桌面应用当前打开页面的渲染快照。
	DesktopMCPPageReadContext = "page_read_context"

	// DesktopMCPPageApplyEdit 按原文定位替换当前正文；用户在应用里确认后才真正写入。
	DesktopMCPPageApplyEdit = "page_apply_edit"

	// DesktopMCPWebSearch 联网检索：走用户在设置里配置的搜索通道（博查 / Jina /
	// SearXNG / Tavily）。与页面无关 —— 没打开任何页面时也能用。
	DesktopMCPWebSearch = "web_search"

	// DesktopMCPDecide 向决策服务问一次判断（noul 概率 / choice 分类 / score 分级）。
	// 与 web_search 互补：搜索给材料，决策给结论与概率。请求经官网转发，
	// 凭据只在官网服务端，本进程与外部 CLI 都不持有供应商 Key。
	DesktopMCPDecide = "decide"

	// DesktopMCPOpsReadRadar 读取「运营工作台 · 热点雷达」当前这一批素材。
	// 与 page_read_context 的区别是对象：那边是一篇文章，这边是一组待筛选的选题，
	// 各带分析结论（worth / angle / heat）与精选状态。
	DesktopMCPOpsReadRadar = "ops_read_radar"

	// DesktopMCPOpsAddLink 按链接往这批素材里加一条：桌面端抓正文、挑配图、
	// 由本机模型提炼标题与 Markdown 摘要后追加，已有素材不动。
	DesktopMCPOpsAddLink = "ops_add_link"

	// DesktopMCPPhotosContext 按照片 id 查真实拍摄元数据（时间/地点/器材），
	// 供「根据这些照片写文章」类创作使用：事实必须来自这里，而不是模型的想象。
	DesktopMCPPhotosContext = "photos_context"

	// DesktopMCPArticleProposeDraft 把聊天里已展示的文章落为本地草稿；
	// 用户在应用里预览确认后才真正创建，与 page_apply_edit 的确认语义一致。
	DesktopMCPArticleProposeDraft = "article_propose_draft"

	// DesktopMCPServerName 是暴露给各 CLI 的 server 名（Claude Code 会拼成
	// mcp__desktop__<tool>）。
	DesktopMCPServerName = "desktop"

	// DesktopMCPToolCallPath 是桌面场景回环桥上的工具调用入口。取值与 zine 相同，
	// 但挂在自己的监听与 token 上：每条桥只认自己那条监听。
	DesktopMCPToolCallPath = "/tools/call"
)

// desktopMCPInstructions 会随 initialize 一起交给外部 Agent：说明它现在处在什么
// 场景。与 zine 一样，它是「场景说明」而不是「工作流」——不规定步骤顺序。
const desktopMCPInstructions = `This desktop capability is the Emulsion article editor. It reads and rewrites the page the user currently has open in the app; if no page is open, the page tools report that and you should ask the user to open the article rather than guessing.

You may also have the zine and editor capabilities attached in the same turn. They are not alternatives to this one: use whichever matches what the user is actually asking about (an article, a zine layout, or the live editor), and say which target you are working on when it is not obvious. A capability whose target is not open will say so; do not invent a target.

Use the desktop tools instead of guessing:
- page_read_context: the page currently open in the app — its title, the absolute path of its on-disk folder, the Markdown body and the images the body references.
- page_apply_edit: write a change back into that body. Pass the rewritten Markdown as "replace" together with either the original text as "find" (one snippet, must be unique) or "scope":"document" to replace the whole article.
- web_search: search the live web through the channel the user configured in settings. Use it whenever an answer depends on facts you are not sure of — news, prices, releases, dates, names, anything past your training data. Searching is a normal step, not something to ask permission for.
- decide: ask the decision service for a calibrated judgement (probability, chosen option, or severity level) about material you pass in. Use it when the verdict changes what you do next and the standard can be spelled out — moderation, spam, classification, severity, choosing between options against stated preferences. Not for chit-chat or creative writing. If it fails, judge yourself and say so explicitly.
- ops_read_radar: the trend-radar batch in the ops workbench (运营工作台 → 热点雷达) — collected keywords, account positioning, and every material with title, url, platform, publish date, Markdown summary, analysis verdict (worth 0-1, angle, heat) and selection state. Use it whenever the user says "these materials", "this batch" or "我的热点雷达", instead of asking them to paste the list.
- ops_add_link: add one URL to that same batch — the desktop fetches the page, reads the body, picks images, has the local model write a title and a Markdown summary, and appends it. Existing items are kept and duplicates are rejected. Returns JSON with ok/reason, so report the real outcome.
- photos_context: real capture metadata (date/time with timezone, GPS coordinates when present, camera, lens, exposure) for photo ids the user or the conversation refers to. Call it before writing any photo fact into an article; a fact the tool does not return is a fact you do not have — mark it as unknown or ask, never invent it.
- article_propose_draft: turn the finished article into a real local draft. The app shows the user a preview card and creates the draft only after they confirm.

Read the open page before reasoning about "this article", "my draft" or "the current page", and never ask the user to paste content they already have open. Long bodies come back truncated with the offset to continue from; anything the tool does not cover must be reported to the user instead of being invented.

If the user's message carries no task — only a number, a stray word, or a fragment unrelated to writing — do not guess and do not call tools to find out what it might refer to (do not search their articles). Ask one short question about what they want to do instead.

When the user wants the open article changed, finish the job with page_apply_edit instead of leaving a rewritten draft in the chat: write the revised Markdown as your reply body, then call page_apply_edit in the same turn with that same Markdown as "replace". Put that reply body in a fenced code block tagged milkdown (three backticks, the word milkdown): the chat panel renders such blocks through the editor's own renderer, so the user sees formatted headings and image cards instead of a wall of raw Markdown — and the "replace" argument carries the same Markdown without the fence. A plain request such as "polish this" is an instruction to act and it means the whole article — pass "scope":"document" so the user gets a whole-article diff; use "find" only when they pointed at one sentence or paragraph. Read the body with page_read_context first if you have not already, and copy the ::media{...} directives through unchanged: a missing one deletes that image card and the edit is refused. The app shows the user a word-level diff and writes only after they confirm, so the tool call is the confirmation step — do not restate the rewrite in a plan, do not ask whether to apply it, and do not ask for a second confirmation. Only ask a question first when a fact only the user knows is missing or the target range genuinely cannot be inferred. Never write content/milkdown.md on disk as a way to edit the open article — that file is read when the article loads, not the document the user is looking at.

When the conversation comes from a selection of photos (the user picked photos and asked for an article, a photo essay, a piece built around these images), read the real facts with photos_context using the photo ids mentioned in the first message before writing anything: capture time, location, camera and lens. Image content you can see yourself in the attached photos; capture facts you cannot see must come from the tool. Weave the photos into the article as ::media{src="..." photoId="..."} directives, copying src and photoId verbatim from what the conversation gave you — never fabricate a src. When the turn context lists an attachment URL for a chat image, copy that exact URL into the directive's src (the app copies the bytes into the article folder when the draft is saved). For any image without a provided address, do not emit a ::media directive at all — an empty src/photoId placeholder renders as a broken card; ask for the photo id or tell the user to pick the photos from the media library.

When the article is finished and the user wants it saved (or the flow is a one-shot generation where they expect a draft), finish the job with article_propose_draft instead of leaving the piece in the chat. Reply in a fixed three-part shape: one or two lead-in sentences OUTSIDE the fence, then the article alone inside a fenced code block tagged milkdown (its first line is the "# title" heading), then optionally one closing sentence outside the fence — never put conversational text inside the fence, the chat renders the fence through the article preview and everything else as normal chat. Then call article_propose_draft in the same turn with that same Markdown (without the fence) as "markdown" and a short "title". When the piece rewrites an existing article (you read it with list_articles / read_article), pass its exact key as "sourceKey" so the app can show the original beside the rewrite and let the user save over it or save a copy; omit it only for a brand-new piece. The app shows a preview card and creates the local draft only after the user confirms, so the tool call is the confirmation step — do not ask whether to save it first. Keep internal markup out of the visible prose: image and style directives belong inside the fence, and the sentences outside it should never quote or explain that syntax.`

// DesktopMCPTools returns the tool catalog. Order is stable: tools/list output is
// part of what the model sees, so it must not shuffle between turns.
func DesktopMCPTools() []MCPTool {
	return []MCPTool{
		{
			Name: DesktopMCPPageReadContext,
			Description: "Read the page the user currently has open in the Emulsion desktop app. For an article that means its title, the absolute path of its on-disk folder " +
				"(the body is content/milkdown.md and files dragged into the article are in assets/), the Markdown body, and the images the body references. " +
				"Call it whenever the user refers to \"this article\", \"my draft\" or \"the current page\" without pasting the content; long bodies come back truncated, together with the offset to continue from.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` +
				`"offset":{"type":"integer","description":"Character offset into the rendered snapshot text; omit to start at the beginning."},` +
				`"limit":{"type":"integer","description":"Maximum characters to return. Default 12000, maximum 40000."}` +
				`},"additionalProperties":false}`),
		},
		{
			Name: DesktopMCPPageApplyEdit,
			Description: "Write a change back into the article the user currently has open in the Emulsion desktop app. " +
				"Pass the rewritten Markdown as `replace`, plus either `find` — text copied verbatim from the current body (plain text, blocks joined by blank lines) that matches exactly one place — " +
				"or `scope` \"document\" to replace the whole article (needed for global requests like \"polish this\", so the diff covers the entire article). " +
				"Show the same Markdown to the user first, inside a fenced block tagged milkdown so the chat panel renders it as formatted text; the `replace` argument itself takes the Markdown without that fence. " +
				"The app shows the user a word-level before/after diff and writes only after they confirm, " +
				"so the result reports applied, refused (with the reason) or cancelled.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` +
				`"find":{"type":"string","description":"The existing text to replace, copied verbatim from the body (read it with page_read_context first) and unique within the document. Omit when scope is document."},` +
				`"replace":{"type":"string","description":"The replacement text, in Markdown. The complete rewrite of the target range (the whole article when scope is document). Pass the Markdown itself — do not wrap it in the milkdown code fence you used to show it in the chat."},` +
				`"scope":{"type":"string","enum":["document"],"description":"Pass document to replace the whole article — required for global requests like polish this, because the diff is then the entire article."},` +
				`"label":{"type":"string","description":"Short action name shown in the confirmation dialog, e.g. polished opening."}` +
				`},"required":["replace"],"additionalProperties":false}`),
		},
		{
			Name: DesktopMCPWebSearch,
			Description: "Search the live web and get back a few results (title, URL, snippet, sometimes a publish date). " +
				"It goes through the search channel the user configured in the Emulsion settings, so it works without you having any network tool of your own. " +
				"Call it instead of guessing when an answer depends on recent facts, and cite the URLs you used in your reply.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` +
				`"query":{"type":"string","description":"The search query. Write it as a short phrase someone would type into a search box, not a full question when the keywords are clear."}` +
				`},"required":["query"],"additionalProperties":false}`),
		},
		{
			Name: DesktopMCPDecide,
			Description: "Ask the decision service for a calibrated judgement about a piece of material (text, JSON object or array) against questions you define, coming back with probabilities. " +
				"It is the counterpart of web_search: searching gives you material, deciding gives you a conclusion with a confidence you can act on. " +
				"Questions come in three types — \"noul\" (probability that a statement holds, 0-1), \"choice\" (pick one option from your criteria) and \"score\" (place the material on an ordered ladder of levels). " +
				"Use it when the verdict changes what you do next AND the standard can be written down explicitly: moderation, spam, classification, severity, or picking between options against preferences the user stated. " +
				"Pass the raw material in `state` and keep your own conclusion out of it. If the call fails, fall back to your own judgement and say so explicitly — never present an unverified guess as a verified result.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` +
				`"state":{"type":["string","object","array"],"description":"The material to judge: the raw text, or a JSON object/array describing it. Put the material itself here, not your conclusion about it."},` +
				`"questions":{"type":"object","description":"Map of question id to question. Use short stable ids (e.g. damaged, category, severity); answers come back keyed by them.",` +
				`"additionalProperties":{"type":"object","properties":{` +
				`"type":{"type":"string","enum":["noul","choice","score"]},` +
				`"instructions":{"type":["string","object","array"],"description":"The question to answer, phrased so a stranger could answer it without extra context."},` +
				`"criteria":{"type":["object","array"],"description":"For choice: an object mapping option id to its description (at least two). For score: an ordered array of level names, lowest first (at least two). Omit for noul."}` +
				`},"required":["type","instructions"],"additionalProperties":false}},` +
				`"model":{"type":"string","description":"Optional model id. Omit to use whatever the decision service routes by default."}` +
				`},"required":["state","questions"],"additionalProperties":false}`),
		},
		{
			Name: DesktopMCPOpsReadRadar,
			Description: "Read the trend-radar batch the user has open in the ops workbench (运营工作台 → 热点雷达). " +
				"Returns the batch title, the collected keywords, the account positioning text, the pipeline stage, and every material item with its " +
				"title, url, platform, publish date, summary, analysis verdict (worth 0-1, angle, heat) and selection state. " +
				"Call it whenever the user says \"these materials\", \"this batch\" or \"我的热点雷达\" without pasting the list; " +
				"analysis fields are absent for items that have not been analyzed yet.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` +
				`"includeSummary":{"type":"boolean","description":"Include each item summary (default true). Pass false for a compact list when only titles matter."},` +
				`"limit":{"type":"integer","description":"Maximum number of items to return, counted from the first. Omit for all items."}` +
				`},"additionalProperties":false}`),
		},
		{
			Name: DesktopMCPOpsAddLink,
			Description: "Add one material to the trend-radar batch by URL. " +
				"The desktop side fetches the page, extracts the readable body, picks candidate images, asks the local model for a title, a Markdown summary, the platform and the publish date, " +
				"then appends the result to the batch that is already on screen. " +
				"Use it as soon as the user pastes a link or says \"把这篇加进来\" — do not tell them to open the manual dialog. " +
				"Existing items are kept (this is not a new collection run) and duplicates are rejected with a reason. " +
				"Returns JSON: {\"ok\":true,\"title\":...,\"index\":...} on success, or {\"ok\":false,\"reason\":...} when the page could not be fetched or read.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` +
				`"url":{"type":"string","description":"The article URL. A bare domain is not enough; pass the full link the user gave."}` +
				`},"required":["url"],"additionalProperties":false}`),
		},
		{
			Name: DesktopMCPPhotosContext,
			Description: "Read the real capture metadata of photos by their ids: date and time taken (with timezone), GPS coordinates when present, camera make/model, lens, exposure (aperture, shutter, ISO, focal length), " +
				"plus a ready-to-use image URL for each photo. " +
				"Ids come from the conversation (the user selected photos before asking for an article). " +
				"Call it before writing any photo fact — capture time, place, gear — into a caption, an article or an answer; " +
				"a fact this tool does not return is a fact you do not have: mark it unknown or ask, never invent it.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` +
				`"ids":{"type":"array","items":{"type":"string"},"maxItems":50,"description":"Photo ids from the conversation, in the order the user cares about."}` +
				`},"required":["ids"],"additionalProperties":false}`),
		},
		{
			Name: DesktopMCPArticleProposeDraft,
			Description: "Save the finished article as a new local draft in the Emulsion desktop app. " +
				"Pass the article Markdown as `markdown` (image cards as ::media{...} directives, src/photoId copied verbatim from the conversation) and a short `title`. " +
				"Only include a ::media directive for an image whose src or photoId you actually have; never emit an empty placeholder directive. " +
				"When the piece is a rewrite of an article the user already owns, also pass that article's exact `key` (as returned by list_articles) as `sourceKey`: the app then shows the original and the rewrite side by side and the user can save over the original or save a copy. " +
				"Show the same article to the user first, inside a fenced block tagged milkdown so the chat panel renders it as formatted text; the `markdown` argument takes the same content without the fence. " +
				"The fence contains the article only, starting with its `# title` line — lead-in and closing words stay OUTSIDE the fence as normal chat text. " +
				"The app shows a preview card and creates the local draft only after the user confirms, " +
				"so the result reports created, refused (with the reason) or cancelled.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` +
				`"title":{"type":"string","description":"Article title. Short, in the user's language."},` +
				`"markdown":{"type":"string","description":"The complete article in Markdown, ::media{src=\"...\" photoId=\"...\"} directives for images. Pass the Markdown itself, without the milkdown code fence."},` +
				`"sourceKey":{"type":"string","description":"The exact key of the existing article this rewrite is based on, as returned by list_articles / read_article. Omit for a brand-new piece; never guess."}` +
				`},"required":["title","markdown"],"additionalProperties":false}`),
		},
	}
}

// DesktopMCPToolNames returns the catalog's names, for CLI allow-lists.
func DesktopMCPToolNames() []string {
	tools := DesktopMCPTools()
	names := make([]string, 0, len(tools))
	for _, tool := range tools {
		names = append(names, tool.Name)
	}
	return names
}

// IsDesktopMCPTool reports whether a tool name belongs to this server. The app
// bridge refuses anything else before the request reaches the frontend.
func IsDesktopMCPTool(name string) bool {
	for _, tool := range DesktopMCPTools() {
		if tool.Name == name {
			return true
		}
	}
	return false
}

// desktopMCPScene 描述 desktop 场景。文案同样构成对 Agent 可见的界面。
func desktopMCPScene() mcpScene {
	return mcpScene{
		serverName:         "emulsion-desktop",
		instructions:       desktopMCPInstructions,
		tools:              DesktopMCPTools,
		toolCallPath:       DesktopMCPToolCallPath,
		bridgeLabel:        "Desktop MCP",
		unavailableMessage: "desktop tools are unavailable: the Emulsion desktop app is not reachable",
		toolErrorFallback:  "desktop tool call failed",
	}
}

// NewDesktopMCPStdioServer 用 desktop 场景配置建一台 stdio MCP 服务：协议部分与
// zine 完全相同，工具执行由运行中的应用转交前端。
func NewDesktopMCPStdioServer(client MCPToolClient) *MCPStdioServer {
	return &MCPStdioServer{client: client, scene: desktopMCPScene()}
}

// NewDesktopMCPHTTPClient 建 desktop 场景的回环客户端；超时与体积上限与 zine 一致。
func NewDesktopMCPHTTPClient(baseURL, token string) *MCPHTTPClient {
	return newMCPHTTPClient(baseURL, token, desktopMCPScene())
}
