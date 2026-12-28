// ⚠️ 此文件由 `pnpm gen:agent-tools` 生成，不要手改。
//
// 来源：backend-src/services/mcp/catalog.json（desktop/zine/editor 投影 sha256 be037c25c67b7f89957458556f557c42cb9691f6b370a0b74d324224b49b0937）
// 生成脚本：scripts/gen-agent-tools-catalog.mjs
//
// 为什么要这份副本：渲染层跑在 Vite 里，不适合跨根引用 backend-src 下的文件；
// 目录的源头只有一个，改工具描述改 catalog.json，然后跑一次生成命令。

import type { AgentToolScene, AgentToolSpec } from './types'

/** desktop：当前打开的那一页 */
const DESKTOP_TOOLS: readonly AgentToolSpec[] = [
  {
    name: "page_read_context",
    description: "Read the page the user currently has open in the Emulsion desktop app. For an article that means its title, the absolute path of its on-disk folder (the body is content/milkdown.md and files dragged into the article are in assets/), the Markdown body, and the images the body references. Call it whenever the user refers to \"this article\", \"my draft\" or \"the current page\" without pasting the content; long bodies come back truncated, together with the offset to continue from.",
    inputSchema: {
      "type": "object",
      "properties": {
        "offset": {
          "type": "integer",
          "description": "Character offset into the rendered snapshot text; omit to start at the beginning."
        },
        "limit": {
          "type": "integer",
          "description": "Maximum characters to return. Default 12000, maximum 40000."
        }
      },
      "additionalProperties": false
    },
  },
  {
    name: "page_apply_edit",
    description: "Write a change back into the article the user currently has open in the Emulsion desktop app. Pass the rewritten Markdown as `replace`, plus either `find` — text copied verbatim from the current body (plain text, blocks joined by blank lines) that matches exactly one place — or `scope` \"document\" to replace the whole article (needed for global requests like \"polish this\", so the diff covers the entire article). Show the same Markdown to the user first, inside a fenced block tagged milkdown so the chat panel renders it as formatted text; the `replace` argument itself takes the Markdown without that fence. The app shows the user a word-level before/after diff and writes only after they confirm, so the result reports applied, refused (with the reason) or cancelled.",
    inputSchema: {
      "type": "object",
      "properties": {
        "find": {
          "type": "string",
          "description": "The existing text to replace, copied verbatim from the body (read it with page_read_context first) and unique within the document. Omit when scope is document."
        },
        "replace": {
          "type": "string",
          "description": "The replacement text, in Markdown. The complete rewrite of the target range (the whole article when scope is document). Pass the Markdown itself — do not wrap it in the milkdown code fence you used to show it in the chat."
        },
        "scope": {
          "type": "string",
          "enum": [
            "document"
          ],
          "description": "Pass document to replace the whole article — required for global requests like polish this, because the diff is then the entire article."
        },
        "label": {
          "type": "string",
          "description": "Short action name shown in the confirmation dialog, e.g. polished opening."
        }
      },
      "required": [
        "replace"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "web_search",
    description: "Search the live web and get back a few results (title, URL, snippet, sometimes a publish date). It goes through the search channel the user configured in the Emulsion settings, so it works without you having any network tool of your own. Call it instead of guessing when an answer depends on recent facts, and cite the URLs you used in your reply.",
    inputSchema: {
      "type": "object",
      "properties": {
        "query": {
          "type": "string",
          "description": "The search query. Write it as a short phrase someone would type into a search box, not a full question when the keywords are clear."
        }
      },
      "required": [
        "query"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "decide",
    description: "Ask the decision service for a calibrated judgement about a piece of material (text, JSON object or array) against questions you define, coming back with probabilities. It is the counterpart of web_search: searching gives you material, deciding gives you a conclusion with a confidence you can act on. Questions come in three types — \"noul\" (probability that a statement holds, 0-1), \"choice\" (pick one option from your criteria) and \"score\" (place the material on an ordered ladder of levels). Use it when the verdict changes what you do next AND the standard can be written down explicitly: moderation, spam, classification, severity, or picking between options against preferences the user stated. Pass the raw material in `state` and keep your own conclusion out of it. If the call fails, fall back to your own judgement and say so explicitly — never present an unverified guess as a verified result.",
    inputSchema: {
      "type": "object",
      "properties": {
        "state": {
          "type": [
            "string",
            "object",
            "array"
          ],
          "description": "The material to judge: the raw text, or a JSON object/array describing it. Put the material itself here, not your conclusion about it."
        },
        "questions": {
          "type": "object",
          "description": "Map of question id to question. Use short stable ids (e.g. damaged, category, severity); answers come back keyed by them.",
          "additionalProperties": {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "enum": [
                  "noul",
                  "choice",
                  "score"
                ]
              },
              "instructions": {
                "type": [
                  "string",
                  "object",
                  "array"
                ],
                "description": "The question to answer, phrased so a stranger could answer it without extra context."
              },
              "criteria": {
                "type": [
                  "object",
                  "array"
                ],
                "description": "For choice: an object mapping option id to its description (at least two). For score: an ordered array of level names, lowest first (at least two). Omit for noul."
              }
            },
            "required": [
              "type",
              "instructions"
            ],
            "additionalProperties": false
          }
        },
        "model": {
          "type": "string",
          "description": "Optional model id. Omit to use whatever the decision service routes by default."
        }
      },
      "required": [
        "state",
        "questions"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "ops_read_radar",
    description: "Read the trend-radar batch the user has open in the ops workbench (运营工作台 → 热点雷达). Returns the batch title, the collected keywords, the account positioning text, the pipeline stage, and every material item with its title, url, platform, publish date, summary, analysis verdict (worth 0-1, angle, heat) and selection state. Call it whenever the user says \"these materials\", \"this batch\" or \"我的热点雷达\" without pasting the list; analysis fields are absent for items that have not been analyzed yet.",
    inputSchema: {
      "type": "object",
      "properties": {
        "includeSummary": {
          "type": "boolean",
          "description": "Include each item summary (default true). Pass false for a compact list when only titles matter."
        },
        "limit": {
          "type": "integer",
          "description": "Maximum number of items to return, counted from the first. Omit for all items."
        }
      },
      "additionalProperties": false
    },
  },
  {
    name: "ops_add_link",
    description: "Add one material to the trend-radar batch by URL. The desktop side fetches the page, extracts the readable body, picks candidate images, asks the local model for a title, a Markdown summary, the platform and the publish date, then appends the result to the batch that is already on screen. Use it as soon as the user pastes a link or says \"把这篇加进来\" — do not tell them to open the manual dialog. Existing items are kept (this is not a new collection run) and duplicates are rejected with a reason. Returns JSON: {\"ok\":true,\"title\":...,\"index\":...} on success, or {\"ok\":false,\"reason\":...} when the page could not be fetched or read.",
    inputSchema: {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The article URL. A bare domain is not enough; pass the full link the user gave."
        }
      },
      "required": [
        "url"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "photos_context",
    description: "Read the real capture metadata of photos by their ids: date and time taken (with timezone), GPS coordinates when present, camera make/model, lens, exposure (aperture, shutter, ISO, focal length), plus a ready-to-use image URL for each photo. Ids come from the conversation (the user selected photos before asking for an article). Call it before writing any photo fact — capture time, place, gear — into a caption, an article or an answer; a fact this tool does not return is a fact you do not have: mark it unknown or ask, never invent it.",
    inputSchema: {
      "type": "object",
      "properties": {
        "ids": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "maxItems": 50,
          "description": "Photo ids from the conversation, in the order the user cares about."
        }
      },
      "required": [
        "ids"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "article_propose_draft",
    description: "Save the finished article as a new local draft in the Emulsion desktop app. Pass the article Markdown as `markdown` (image cards as ::media{...} directives, src/photoId copied verbatim from the conversation) and a short `title`. Only include a ::media directive for an image whose src or photoId you actually have; never emit an empty placeholder directive. When the piece is a rewrite of an article the user already owns, also pass that article's exact `key` (as returned by list_articles) as `sourceKey`: the app then shows the original and the rewrite side by side and the user can save over the original or save a copy. Show the same article to the user first, inside a fenced block tagged milkdown so the chat panel renders it as formatted text; the `markdown` argument takes the same content without the fence. The fence contains the article only, starting with its `# title` line — lead-in and closing words stay OUTSIDE the fence as normal chat text. The app shows a preview card and creates the local draft only after the user confirms, so the result reports created, refused (with the reason) or cancelled.",
    inputSchema: {
      "type": "object",
      "properties": {
        "title": {
          "type": "string",
          "description": "Article title. Short, in the user's language."
        },
        "markdown": {
          "type": "string",
          "description": "The complete article in Markdown, ::media{src=\"...\" photoId=\"...\"} directives for images. Pass the Markdown itself, without the milkdown code fence."
        },
        "sourceKey": {
          "type": "string",
          "description": "The exact key of the existing article this rewrite is based on, as returned by list_articles / read_article. Omit for a brand-new piece; never guess."
        }
      },
      "required": [
        "title",
        "markdown"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "list_articles",
    description: "List the articles in the user's local article workspace, newest first. Each item carries the stable key, title, kind (story/quick_story), content date, isPublished, word count, asset count, the absolute path of its on-disk folder, and a short excerpt. count is the number returned, not the total number of articles in the workspace. isPublished === false means the article has not been published. Pass published: false to get only unpublished articles, true for only published ones; omit for both. When the user asks to publish, work from the exact list returned by published: false. story and quick_story are both narrative articles: include every returned unpublished item, not only story drafts. Never claim two articles are duplicates from their titles alone; compare their excerpts or read both with read_article. Pass query to filter by keyword — it matches the title, content date and the body text, and the excerpt then centers on the hit. Call this instead of asking the user to paste an article: it is how you find out what they have written. Only when the request actually refers to their articles. A bare number, a stray word or a fragment with no task in it is not a search: ask the user what they want instead of guessing. Then call read_article with one of the returned keys to read an actual body.",
    inputSchema: {
      "type": "object",
      "properties": {
        "query": {
          "type": "string",
          "description": "Optional keyword to filter by, e.g. \"山谷\" or \"十月\". Matches title, category, tags and body text."
        },
        "published": {
          "type": "boolean",
          "description": "Only return articles by publish state: false for unpublished drafts, true for published ones. Omit for both."
        },
        "limit": {
          "type": "integer",
          "description": "Maximum number of articles to return. Default 20, maximum 200."
        }
      },
      "additionalProperties": false
    },
  },
  {
    name: "read_article",
    description: "Read one article: its metadata, its full body text, and the list of assets it uses. Pass the key returned by list_articles. The body is Markdown when available (bodyFormat \"markdown\"), otherwise the editor's own snapshot. Long bodies are truncated; the result then carries bodyOffset / bodyChars / bodyTruncated — call again with offset = bodyOffset + bodyChars to continue reading. Do not invent article content: if you have not read it with this tool, say so.",
    inputSchema: {
      "type": "object",
      "properties": {
        "key": {
          "type": "string",
          "description": "The exact `key` value returned by list_articles. Call list_articles first; never guess or reuse an example key."
        },
        "offset": {
          "type": "integer",
          "description": "Character offset into the body; omit to start at the beginning."
        },
        "limit": {
          "type": "integer",
          "description": "Maximum characters to return. Default 12000, maximum 40000."
        }
      },
      "required": [
        "key"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "library_search_assets",
    description: "Search the user's local photo libraries (资源库) — the catalog of every photo, video and file they have added to the app. By default it searches EVERY registered library, newest first globally, and each result says which library it came from; pass library to look at just one (id, name or root path). Each result carries the asset id, when it was added (user local time), when it was taken (the camera's own time), camera, lens, exposure, folder and whether it has GPS. sort \"added\" (default) orders by when the asset entered the library, \"captured\" by when the photo was taken; both newest first. Pass formats for format-level requests: omit it for a broad 查图片 / 查照片 (defaults to the full image whitelist); 查视频 → formats:[\"video\"]; a specific format or mix → concrete extensions such as [\"jpg\"], [\"jpg\",\"png\"], [\"jpg\",\"txt\"], [\"mp4\"]; multiple entries are OR-ed (union). Filters: search (keyword), addedOn / addedWithinDays (one local calendar day — \"latest\", \"today\", \"yesterday\" or \"2026-10-17\" — or a rolling window of the last N×24 hours ending now, so 1 = the last 24 hours), addedAfter / addedBefore, capturedOn / capturedWithinDays / capturedAfter / capturedBefore (the same shapes on the camera clock), favoritesOnly, tags and camera. A time range in the question must go INTO the query, because the thumbnail grid under your reply shows exactly what that query returned. Never look for photos with run_command: the shell runs in the article workspace and the libraries are not there.",
    inputSchema: {
      "type": "object",
      "properties": {
        "sort": {
          "type": "string",
          "enum": [
            "added",
            "captured"
          ],
          "description": "added = when the asset entered the library (default), captured = when the photo was taken. Both newest first."
        },
        "library": {
          "type": "string",
          "description": "Optional: search only this library — its id, its name, or its root path. Omit to search every registered library."
        },
        "formats": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Exactly which file formats to return, as extensions — e.g. [\"jpg\"], [\"jpg\",\"png\"], [\"jpg\",\"txt\"], [\"mp4\"]. Multiple values are OR-ed (the union), so \"jpg 或 png\" and \"jpg 和 png\" are both [\"jpg\",\"png\"], and \"jpg 和 txt\" is [\"jpg\",\"txt\"]. Extensions are normalized (jpg→jpeg, heic→heif, tif→tiff). Omit for a broad 查图片 / 查照片 — it defaults to the app's full image whitelist (heic / raw / 3fr included). The shorthands \"image\" / \"video\" / \"audio\" are also accepted and expand to the full supported whitelist."
        },
        "search": {
          "type": "string",
          "description": "Keyword to match against the library index (titles, file names, tags), e.g. \"山谷\" or \"sunset\"."
        },
        "addedOn": {
          "type": "string",
          "description": "Only assets added on ONE local calendar day: \"latest\" (the most recent day that has any newly added asset, searched across all libraries), \"today\", \"yesterday\", or \"2026-10-17\". Use this instead of addedAfter/addedBefore for a single day."
        },
        "addedWithinDays": {
          "type": "integer",
          "description": "Only assets added in a rolling window of the last N×24 hours, ending now: 1 = the last 24 hours, 7 = the last week. Use for \"最近一天\" / \"最近一周\" / \"这周\" / \"最近几天\"; for one calendar day (\"今天\", \"昨天\", a date) use addedOn instead."
        },
        "capturedOn": {
          "type": "string",
          "description": "Only photos taken on ONE day, on the camera clock written in EXIF: \"latest\", \"today\", \"yesterday\", or \"2026-10-17\"."
        },
        "capturedWithinDays": {
          "type": "integer",
          "description": "Only photos taken within the last N days on the camera clock, today included (1 = today)."
        },
        "addedAfter": {
          "type": "string",
          "description": "Only assets added to the library at or after this moment. ISO date (\"2026-10-01\") or a timestamp."
        },
        "addedBefore": {
          "type": "string",
          "description": "Only assets added at or before this moment. A date-only value includes that whole day."
        },
        "capturedAfter": {
          "type": "string",
          "description": "Only photos taken at or after this moment. ISO date (\"2026-10-01\") or a timestamp."
        },
        "capturedBefore": {
          "type": "string",
          "description": "Only photos taken at or before this moment. A date-only value includes that whole day."
        },
        "favoritesOnly": {
          "type": "boolean",
          "description": "Only assets the user marked as favorites."
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Tag names; every tag must match (logical AND), e.g. [\"山\", \"雾\"]."
        },
        "camera": {
          "type": "string",
          "description": "EXIF camera make or model, case-insensitive, e.g. \"X-T5\" or \"FUJIFILM\". Pass just the make or just the model."
        },
        "limit": {
          "type": "integer",
          "description": "Maximum number of assets to return across all libraries. Default 20, maximum 50."
        }
      },
      "additionalProperties": false
    },
  },
  {
    name: "library_list",
    description: "List the local photo libraries (资源库) the user has registered in the app: name, how many assets each holds, and which one is currently open. Only one library is open at a time, but library_search_assets can search all of them; call this when the user asks what libraries exist or when you need to know whether \"资源库\" means one library or several. Never list disk paths or raw failure text — a library that could not be read gets one plain sentence, and only when it matters to the question.",
    inputSchema: {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
  },
  {
    name: "get_current_datetime",
    description: "Returns the user's current local date, time, weekday and time zone from this computer's clock. Call it whenever the answer depends on \"now\": today's date, the current time, what weekday a date falls on relative to today, how many days until or since a date, or a date to write into an article. Do not guess the date from your training data and do not ask the user what day it is.",
    inputSchema: {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
  },
  {
    name: "run_command",
    description: "Run one shell command inside the user's local article workspace and return its exit code, stdout and stderr. Every call is shown to the user as an approval card first and nothing is remembered, so batch related work into ONE command with && instead of firing several small ones. Two refusals are possible and neither means the command ran: with no AI conversation open the card has nowhere to appear and the call is refused immediately, and if the user does not answer within about 85 seconds it is refused too — always read the result, never assume. The working directory is limited to the article workspace: cwd defaults to its root and any path outside it is refused; relative paths resolve against that directory. stdin is empty (the command cannot ask questions) and it is killed after timeoutSeconds (default 30, and on this channel at most 25 — the approval card and the command share one time window, so ask for a shorter command or give the user the command to run himself). On Windows it may run under Git Bash (if installed) or cmd — their syntax differs, so probe with something harmless like \"echo ok\" when it matters; on macOS it runs under bash. Use list_articles / read_article for reading articles and this tool for what they cannot do: file listings, word counts, renames, format conversion, git state, running scripts. Inspect before you overwrite: never delete or rewrite the user's files without saying so first, and report the exact command and exit code when something fails. The photo library is NOT inside this workspace: to find photos call library_search_assets, never ls / find over the filesystem for images.",
    inputSchema: {
      "type": "object",
      "properties": {
        "command": {
          "type": "string",
          "description": "The full command line to run, e.g. \"wc -m content/milkdown.md\" or \"ls -la\"."
        },
        "cwd": {
          "type": "string",
          "description": "Directory to run in: relative to the article workspace, or an absolute path inside it. Omit for the workspace root."
        },
        "timeoutSeconds": {
          "type": "integer",
          "description": "Seconds before the command is killed. Default 30, at most 25 on this channel (it shares the approval window)."
        }
      },
      "required": [
        "command"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "ask_user_question",
    description: "Ask the user one or more questions and wait for the answers. A card appears inline in your reply in the AI conversation the user currently has open; every question you send is listed on it, each with clickable options plus a box for typing a custom answer, and nothing is submitted until the user presses 回复. Use it only when you genuinely need the user to decide something before you can continue — which direction to take, a value only they know, a detail they must supply. Do NOT use it to confirm your own plan (\"这样行吗\") or to report progress. Put every related question in ONE call (up to 5): they answer them all at once and submit once, so do not fire several cards in a row. Wait limits: if no AI conversation is open the card has nowhere to appear and the call is refused at once; if the user does not answer within about 85 seconds the card is withdrawn and you get a timeout — then ask in one plain sentence in your reply instead of re-firing the card. Per question give 2-4 short concrete options in the user's language when the choice is narrow, set multiSelect true only when several answers can hold at the same time, and keep allowFreeText on unless your options already exhaust the answer. The answers come back as the tool result, one entry per question (selected list plus any typed text); continue the task with them — do not repeat the questions or restate the answers.",
    inputSchema: {
      "type": "object",
      "properties": {
        "questions": {
          "type": "array",
          "description": "要问的问题，1-5 个。相关的一次问完，用户填完点「回复」一次性提交。",
          "items": {
            "type": "object",
            "properties": {
              "question": {
                "type": "string",
                "description": "问题本身，一句话，尽量短。"
              },
              "options": {
                "type": "array",
                "items": {
                  "type": "string"
                },
                "description": "可点选的答案，2-6 个短句。留空表示只能自由输入。"
              },
              "multiSelect": {
                "type": "boolean",
                "description": "是否允许多选，默认单选。"
              },
              "allowFreeText": {
                "type": "boolean",
                "description": "是否允许用户自己输入答案，默认允许。只有选项已穷尽时才置 false。"
              }
            },
            "required": [
              "question"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "questions"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "generate_image",
    description: "Generate one image from a text prompt and add it to this conversation as its own message. Only in image mode: the user has to switch to 生图 in the composer; in a plain chat turn the app refuses the call, so never start drawing on your own. Before calling: if the request (or the Skill you are following) depends on information only the user can give — text that must appear in the image, brand or product names, exact copy, the intended use or required aspect ratio — ask them in one short sentence (or with ask_user_question) and wait for the answer; never invent such details, and never ask about anything you can decide yourself. Write the prompt yourself: subject, composition, lighting, palette, style and any text to render, concrete and without meta commentary — do not paste the user's chat message verbatim and do not mention tools or Skills inside the prompt. If the user attached photos (this turn or earlier in this conversation) the call edits them in place: the app itself tells the image model to keep the subject, viewpoint, framing and layout, so your prompt describes only the restyle and the text to render, not the scene again; pass recompose: true only when the user explicitly asked for a different composition, angle or crop. Every call costs real money, so exactly one image per reply — after one success the app refuses a second; if the result is clearly wrong, say what is wrong and ask whether to redo it. The picture appears as its own message, so you can look at it and suggest adjustments.",
    inputSchema: {
      "type": "object",
      "properties": {
        "prompt": {
          "type": "string",
          "description": "Complete description of the image to generate. Concrete subject, composition, lighting, palette, style, and any text that must be rendered."
        },
        "aspect": {
          "type": "string",
          "enum": [
            "square",
            "portrait",
            "landscape"
          ],
          "description": "Aspect ratio: square (1:1), portrait (2:3), landscape (16:9). Omit to use the size currently selected in the composer."
        },
        "userConfirmedSlots": {
          "type": "boolean",
          "description": "Set to true only after you have actually asked the user about the Skill's user-fillable slots (PLACE / DATE / CAPTION …) and they answered. Leave it out otherwise. Never invent values for those slots."
        },
        "recompose": {
          "type": "boolean",
          "description": "Only when the user explicitly asked for a different composition, crop or viewpoint than the photo (e.g. \"换个角度\"\"重新构图\"\"不要这张的构图\"). Leave it out otherwise: by default the photo's subject, framing and layout are preserved and your prompt only describes the restyle."
        }
      },
      "required": [
        "prompt"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "library_read_view",
    description: "Read the currently visible local resource library page: library identity, exact sidebar filters, visible viewport assets, selected assets, focused details, large preview and capture metadata including EXIF/GPS. Use this first for “这一屏 / these / selected photos”, never a guessed date or cross-library search. scope=query pages the currently loaded filtered results and reports loading and total counts. Subsequent pages must pass viewId from the first result. An inactive or pending page is reported explicitly.",
    inputSchema: {
      "type": "object",
      "properties": {
        "scope": {
          "type": "string",
          "enum": [
            "visible",
            "selected",
            "focused",
            "preview",
            "query"
          ],
          "description": "Defaults to visible. Visible excludes virtualized overscan; query is the loaded filtered result."
        },
        "offset": {
          "type": "integer",
          "minimum": 0
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 200
        },
        "viewId": {
          "type": "string",
          "description": "Required when offset is greater than zero; rejects a changed library or query."
        }
      },
      "additionalProperties": false
    },
  },
  {
    name: "library_update_view",
    description: "Interact with the current local resource library using its existing UI: select assets (empty list clears selection), preview one active asset, open the batch organization panel for at least two assets, or navigate a sidebar scope, folder or existing collection. Pass viewId from library_read_view and only exact asset ids from that view. This tool changes UI state only. organize opens the existing editing panel; the user must submit metadata changes there. Never report that collections, tags or ratings were saved from this call. Rejects stale views or assets outside the current result.",
    inputSchema: {
      "type": "object",
      "properties": {
        "viewId": {
          "type": "string",
          "minLength": 1
        },
        "action": {
          "type": "string",
          "enum": [
            "select",
            "preview",
            "organize",
            "scope",
            "folder",
            "collection"
          ]
        },
        "assetIds": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1
          },
          "maxItems": 200
        },
        "scope": {
          "type": "string",
          "enum": [
            "all",
            "favorites",
            "videos",
            "livePhoto",
            "missing",
            "trashed"
          ]
        },
        "folder": {
          "type": "string",
          "description": "Exact library-relative folder path; empty string opens the root."
        },
        "collectionId": {
          "type": "string",
          "minLength": 1
        }
      },
      "required": [
        "viewId",
        "action"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "read_conversation",
    description: "Read one saved AI conversation from the local conversation database (editor-ai.db) by its Session ID, in chronological order. The Session ID is the conversation's id shown by the conversation list's right-click menu item \"复制 Session ID\" (usually a 24-character lowercase hex id). Use the exact id the user provides; never guess one or reuse an example. Returns the conversation metadata plus its messages (index, role, content, status, model, createdAt). Long conversations are paginated by message: the result carries messageCount, returned, hasMore and nextOffset — call again with offset = nextOffset to continue reading. A very long message body is capped at 12000 characters and flagged contentTruncated with contentChars / contentTotalChars. Read-only. If you have not read a message with this tool, do not claim what the earlier conversation said.",
    inputSchema: {
      "type": "object",
      "properties": {
        "sessionId": {
          "type": "string",
          "description": "The exact Session ID the user copied from the conversation list (the conversation id in the local editor-ai.db). Never guess or reuse an example id."
        },
        "offset": {
          "type": "integer",
          "description": "Message index to start from (0-based); omit to start at the first message."
        },
        "limit": {
          "type": "integer",
          "description": "Maximum number of messages to return. Default 30, maximum 100."
        }
      },
      "required": [
        "sessionId"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "social_list_platforms",
    description: "List the social platforms the Emulsion social accounts page (社媒平台 · 账号管理) knows. Each entry carries the platform slug, display name, how it can be connected (pkce / server / manual) with a short hint, and what to type into the account ID and profile URL fields. Call this before creating or filtering by a platform so you use the exact slug and ID format. Read-only.",
    inputSchema: {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
  },
  {
    name: "social_list_accounts",
    description: "List the user's social platform accounts (社媒平台 · 账号管理): the accounts content is to be published to. Each account carries id, platform, displayName, customName, group, handle, profileUrl, bindMethod (manual / login / oauth), connected, note, avatarUrl and timestamps. It never includes cookies, tokens or secrets. Pass platform (slug or Chinese name, e.g. \"xiaohongshu\" or \"小红书\") to keep one platform only, and query to filter by name / handle / group / note. Pass includeLoginStatus true to also check each account's live login state (logged_in / logged_out / no_login / unknown) — it reads the account's persistent browser partition and opens no window, but may take several seconds per account. Read-only. Use the returned ids for social_save_account and social_delete_account — never guess an id.",
    inputSchema: {
      "type": "object",
      "properties": {
        "platform": {
          "type": "string",
          "description": "Optional platform slug or Chinese name to filter by, e.g. \"xiaohongshu\" or \"小红书\". Omit to list every platform."
        },
        "query": {
          "type": "string",
          "description": "Optional keyword matched against the account name, alias, handle, group and note."
        },
        "includeLoginStatus": {
          "type": "boolean",
          "description": "Also check each account's live login state (default false). Slower — it reads each account's persisted login cookies."
        }
      },
      "additionalProperties": false
    },
  },
  {
    name: "social_save_account",
    description: "Create a new social platform account record, or update an existing one (社媒平台 · 账号管理). Pass id (the exact id from social_list_accounts) to update; omit id to create. On update, only the fields you pass are changed. platform accepts a slug from social_list_platforms or its Chinese name (required when creating); displayName is the account name (required when creating). customName is a local alias, group a free-form client grouping (e.g. 品牌号 / 矩阵号), handle the platform ID (微信号, 小红书号, UID, @handle), profileUrl the profile page, note a free note. bindMethod: manual (default; a record only, no login state — use this when the user just wants to register an account here), login or oauth only when the user explicitly says the account already has local login state. This records profile metadata only: it never stores cookies or tokens and cannot sign an account in. When the user wants to actually sign in / bind an account (扫码登录 / 验证码 / 账号密码), use social_login_account instead — it shows an interactive login card inside this conversation. Writes the account list, so it follows the Agent permission mode: confirm mode waits for the user's approval, read-only refuses. Returns JSON {\"ok\":true,\"account\":{...}} or {\"ok\":false,\"reason\":\"...\"} — report the real outcome.",
    inputSchema: {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "description": "The exact account id returned by social_list_accounts to update an existing account. Omit to create a new one."
        },
        "platform": {
          "type": "string",
          "description": "Platform slug from social_list_platforms or its Chinese name, e.g. \"xiaohongshu\" or \"小红书\". Required when creating; omit on update to keep the current platform."
        },
        "displayName": {
          "type": "string",
          "description": "The account name shown in the list. Required when creating; omit on update to keep it."
        },
        "customName": {
          "type": "string",
          "description": "Optional local alias used only in this app (leave empty to clear)."
        },
        "group": {
          "type": "string",
          "description": "Optional client-side group, e.g. 品牌号 / 矩阵号 (leave empty to clear)."
        },
        "handle": {
          "type": "string",
          "description": "Optional platform ID: 微信号, 小红书号, UID, @handle (leave empty to clear)."
        },
        "profileUrl": {
          "type": "string",
          "description": "Optional profile page URL (leave empty to clear)."
        },
        "note": {
          "type": "string",
          "description": "Optional free-form note (leave empty to clear)."
        },
        "bindMethod": {
          "type": "string",
          "enum": [
            "manual",
            "login",
            "oauth"
          ],
          "description": "How the record was added. Defaults to manual for new accounts; omit on update to keep the current value."
        }
      },
      "additionalProperties": false
    },
  },
  {
    name: "social_delete_account",
    description: "Delete one social platform account record by its exact id (from social_list_accounts). This removes the account from the user's list and clears the local login state / saved credential for it; it does not delete the account on the platform itself. Confirm with the user which account they mean before calling. Delete operation, so it follows the Agent permission mode: confirm mode waits for approval, read-only refuses. Returns JSON {\"ok\":true,\"id\":...} or {\"ok\":false,\"reason\":\"...\"}.",
    inputSchema: {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "description": "The exact account id returned by social_list_accounts. Never guess an id."
        }
      },
      "required": [
        "id"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "social_login_account",
    description: "Open the「添加社媒账号」(add / sign in a social account) card inside this AI conversation. The card is part of the conversation message stream and replaces the 社媒平台 · 账号管理 page interaction for adding an account — the same flow as that page: pick a platform (platform tiles), then pick how to add it (登录接入 sign-in, or 手动登记 manual record), then for sign-in the platform's real login page (QR scan / verification code / password) opens right inside the conversation and the same card turns into the account confirmation form (optional custom name / group / note) before the account is created; for manual entry a short form saves a profile record. After it finishes the card stays as a one-line result until the user closes it. The tool returns IMMEDIATELY after showing the card — the turn ends there, and the card stays in the conversation waiting for the user with NO timeout (do not wait for the login result and do not poll it). Then briefly tell the user to continue in the card (e.g. 「在回复里的卡片中选择平台」). Call it whenever the user wants to log in to / add / bind a social account (登录账号 / 添加账号 / 登录接入 / 扫码登录 / 验证码登录 / 绑定账号). platform is optional: pass the platform slug from social_list_platforms (or its Chinese name) when the user already named the platform — the card starts at the entry-method step for that platform; omit it to let the user pick the platform in the card. Do NOT use ask_user_question to ask which platform or which entry method — the card handles all of that. Do NOT call social_login_account a second time for the same request: the card opened for it is still in the conversation. Never ask the user to type passwords or QR codes in the chat. Read-only permission mode refuses; other modes rely on the card's own confirmation step. Returns JSON {\"ok\":true,\"shown\":true,\"step\":\"platform\"|\"method\",\"platform\":\"...\"} — report that the card is shown; do not claim an account was created (the user completes it in the card).",
    inputSchema: {
      "type": "object",
      "properties": {
        "platform": {
          "type": "string",
          "description": "Optional platform slug from social_list_platforms or its Chinese name, e.g. \"xiaohongshu\" or \"小红书\". When omitted the card starts by letting the user pick a platform; when given the card starts at the entry-method step (登录接入 / 手动登记) for that platform."
        }
      },
      "additionalProperties": false
    },
  },
]

/** zine：影集跨页 */
const ZINE_TOOLS: readonly AgentToolSpec[] = [
  {
    name: "zine_read_spread",
    description: "Read the Zine spread the user currently has open: its revision, pages, text/image slots, geometry and the asset index available for assignment. Pass the returned revision back to zine_submit_operations; a batch built on a stale revision is rejected instead of being applied to different content.",
    inputSchema: {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
  },
  {
    name: "zine_operations_guide",
    description: "Return the operation vocabulary the Zine editor accepts (operation types, required fields, units and limits). Read this before writing operations; unknown or malformed operations are rejected by the host.",
    inputSchema: {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
  },
  {
    name: "zine_submit_operations",
    description: "Submit exactly one operation batch for the current spread. The host validates the batch against the revision from zine_read_spread, checks authorization (deletions are refused unless the user allowed them), simulates it, and commits it as an undoable change set. The user can undo the whole batch as one step.",
    inputSchema: {
      "type": "object",
      "properties": {
        "baseRevision": {
          "type": "string",
          "description": "The revision returned by zine_read_spread."
        },
        "summary": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "One short line per user-visible change; shown to the user in the change-set card."
        },
        "operations": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": true
          },
          "description": "Zine operations as described by zine_operations_guide."
        }
      },
      "required": [
        "baseRevision",
        "summary",
        "operations"
      ],
      "additionalProperties": false
    },
  },
]

/** editor：实时编辑器 */
const EDITOR_TOOLS: readonly AgentToolSpec[] = [
  {
    name: "editor_status",
    description: "List the editor targets currently mounted in the app, most recently registered first, most recent last read as active. Each entry reports its kind (milkdown / tiptap) and a capability map: a false capability means that target cannot do it, so check before calling. The story editor host stays mounted while hidden, so read this before targeting an editor by id.",
    inputSchema: {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
  },
  {
    name: "editor_open_document",
    description: "Open a story in the editor and wait until its target is ready. The local draft is loaded by default; pass source \"database\" to ignore it. Returns the target descriptor (with its capabilities) and the resulting editor body.",
    inputSchema: {
      "type": "object",
      "properties": {
        "documentId": {
          "type": "string",
          "description": "Story id."
        },
        "documentKind": {
          "type": "string",
          "enum": [
            "story"
          ]
        },
        "source": {
          "type": "string",
          "enum": [
            "draft",
            "database"
          ],
          "description": "Load the local draft (default) or the stored document."
        }
      },
      "required": [
        "documentId",
        "documentKind"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "editor_get_state",
    description: "Read the live editor: its body, the body's format (markdown or html), the structured JSON when the editor exposes it, the current selection (from/to/anchor/head), block type and active marks. Read it to find the positions editor_set_selection needs, and again after a write to confirm what actually changed.",
    inputSchema: {
      "type": "object",
      "properties": {
        "documentId": {
          "type": "string",
          "description": "Editor target id. Omit to use the most recently registered target."
        },
        "documentKind": {
          "type": "string",
          "enum": [
            "story"
          ],
          "description": "Editor kind. Pass together with documentId for deterministic targeting."
        }
      },
      "additionalProperties": false
    },
  },
  {
    name: "editor_get_format_state",
    description: "Read the document's formatting as the editor sees it: block type, heading level, active inline marks, alignment, font size, font family, text colour, background colour, list/quote membership, and whether undo/redo are available. Unlike poking at the rendered toolbar, this comes from the editor itself, so it is correct even when the toolbar is hidden or collapsed. The result names the editor kind so you can tell which editor answered.",
    inputSchema: {
      "type": "object",
      "properties": {
        "documentId": {
          "type": "string",
          "description": "Editor target id. Omit to use the most recently registered target."
        },
        "documentKind": {
          "type": "string",
          "enum": [
            "story"
          ],
          "description": "Editor kind. Pass together with documentId for deterministic targeting."
        }
      },
      "additionalProperties": false
    },
  },
  {
    name: "editor_set_content",
    description: "Replace the whole body of the target editor in one call. Read editor_get_state first to learn whether the target expects Markdown or HTML, and to keep any part of the current body you need. The app shows a diff or an approval card and writes only after the user confirms; read-only mode refuses it.",
    inputSchema: {
      "type": "object",
      "properties": {
        "documentId": {
          "type": "string",
          "description": "Editor target id. Omit to use the most recently registered target."
        },
        "documentKind": {
          "type": "string",
          "enum": [
            "story"
          ],
          "description": "Editor kind. Pass together with documentId for deterministic targeting."
        },
        "content": {
          "type": "string",
          "description": "New body, in the target's format as reported by editor_get_state."
        }
      },
      "required": [
        "content"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "editor_type_text",
    description: "Type text through the editor's text-input handlers, so Markdown input rules run where the editor supports them (a leading \"## \" becomes a heading, \"- \" a list item). Use it instead of set_content when the resulting block structure should come from the editor itself.",
    inputSchema: {
      "type": "object",
      "properties": {
        "documentId": {
          "type": "string",
          "description": "Editor target id. Omit to use the most recently registered target."
        },
        "documentKind": {
          "type": "string",
          "enum": [
            "story"
          ],
          "description": "Editor kind. Pass together with documentId for deterministic targeting."
        },
        "text": {
          "type": "string",
          "description": "Text to type at the current selection."
        }
      },
      "required": [
        "text"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "editor_press_key",
    description: "Send one key through the editor keymap — Enter, Backspace, Tab, arrows or a shortcut such as Ctrl+B. Pass a structured event ({key, code, ctrlKey, altKey, shiftKey, metaKey}); do not fold modifiers into the key string. Prefer editor_apply_format for formatting: it is explicit about intent and does not depend on keymap behaviour.",
    inputSchema: {
      "type": "object",
      "properties": {
        "documentId": {
          "type": "string",
          "description": "Editor target id. Omit to use the most recently registered target."
        },
        "documentKind": {
          "type": "string",
          "enum": [
            "story"
          ],
          "description": "Editor kind. Pass together with documentId for deterministic targeting."
        },
        "key": {
          "type": "string",
          "description": "Key value, e.g. b or Enter."
        },
        "code": {
          "type": "string",
          "description": "Physical key code, e.g. KeyB. Needed by shortcuts that read event.code."
        },
        "ctrlKey": {
          "type": "boolean"
        },
        "altKey": {
          "type": "boolean"
        },
        "shiftKey": {
          "type": "boolean"
        },
        "metaKey": {
          "type": "boolean"
        }
      },
      "required": [
        "key"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "editor_set_selection",
    description: "Place the editor selection at a document position. Positions must be positive integers; omit `to` for a collapsed caret. Formatting commands act on this selection, so place it before calling editor_apply_format. Read editor_get_state to get the positions you need.",
    inputSchema: {
      "type": "object",
      "properties": {
        "documentId": {
          "type": "string",
          "description": "Editor target id. Omit to use the most recently registered target."
        },
        "documentKind": {
          "type": "string",
          "enum": [
            "story"
          ],
          "description": "Editor kind. Pass together with documentId for deterministic targeting."
        },
        "from": {
          "type": "integer",
          "minimum": 1
        },
        "to": {
          "type": "integer",
          "minimum": 1,
          "description": "Selection end; omit to collapse the selection."
        }
      },
      "required": [
        "from"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "editor_apply_format",
    description: "Run exactly one formatting command on the current selection. It goes straight to the editor's own command layer, so it works whether or not the toolbar is visible and does not depend on clicking rendered controls. Pass `command` plus its own field: `toggleMark` with `mark` (bold | italic | underline | strike | code); `setParagraph`; `setHeading` with `level` (1-6); `setAlign` with `align` (left | center | right); `toggleList` with `list` (bulletList | orderedList); `toggleBlockquote`; `clearFormatting`; `setFontSize` / `setFontFamily` with `value` (omit or null to clear); `setTextColor` / `setBackgroundColor` with `value` (hex, or null to clear); `undo`; `redo`. Returns the applied command plus the resulting format state, or a failure with a reason (no selection, unsupported block, nothing to undo). The app asks the user first in confirm mode and refuses it in read-only mode.",
    inputSchema: {
      "type": "object",
      "properties": {
        "documentId": {
          "type": "string",
          "description": "Editor target id. Omit to use the most recently registered target."
        },
        "documentKind": {
          "type": "string",
          "enum": [
            "story"
          ],
          "description": "Editor kind. Pass together with documentId for deterministic targeting."
        },
        "command": {
          "type": "string",
          "enum": [
            "toggleMark",
            "setParagraph",
            "setHeading",
            "setAlign",
            "toggleList",
            "toggleBlockquote",
            "clearFormatting",
            "setFontSize",
            "setFontFamily",
            "setTextColor",
            "setBackgroundColor",
            "undo",
            "redo"
          ]
        },
        "mark": {
          "type": "string",
          "enum": [
            "bold",
            "italic",
            "underline",
            "strike",
            "code"
          ],
          "description": "Required for toggleMark."
        },
        "level": {
          "type": "integer",
          "minimum": 1,
          "maximum": 6,
          "description": "Required for setHeading."
        },
        "align": {
          "type": "string",
          "enum": [
            "left",
            "center",
            "right"
          ],
          "description": "Required for setAlign."
        },
        "list": {
          "type": "string",
          "enum": [
            "bulletList",
            "orderedList"
          ],
          "description": "Required for toggleList."
        },
        "value": {
          "type": [
            "string",
            "null"
          ],
          "description": "Font size, font family, or colour (#rrggbb). Null clears the attribute. Required for setFontSize / setFontFamily / setTextColor / setBackgroundColor."
        }
      },
      "required": [
        "command"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "editor_list_metrics",
    description: "Read every list item's text, list type and depth together with the computed font size and family of the rendered item and its ::marker. Use it when the request is about list numbering or bullet styling — that is a rendering question, so it cannot be answered from the document model alone.",
    inputSchema: {
      "type": "object",
      "properties": {
        "documentId": {
          "type": "string",
          "description": "Editor target id. Omit to use the most recently registered target."
        },
        "documentKind": {
          "type": "string",
          "enum": [
            "story"
          ],
          "description": "Editor kind. Pass together with documentId for deterministic targeting."
        }
      },
      "additionalProperties": false
    },
  },
  {
    name: "draft_get",
    description: "Read a persisted draft from the local drafts database by key, e.g. story_editor_<id>. The returned `data` is the complete restore payload: keep it if you are about to do something destructive.",
    inputSchema: {
      "type": "object",
      "properties": {
        "key": {
          "type": "string",
          "description": "Draft key, e.g. story_editor_<storyId>."
        }
      },
      "required": [
        "key"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "draft_wait_saved",
    description: "Wait until a draft autosave has a savedAt newer than the baseline you pass (from a previous draft_get). Timeout is capped at 30 seconds (default 5). Use it to confirm the editor really persisted a change before reporting success.",
    inputSchema: {
      "type": "object",
      "properties": {
        "key": {
          "type": "string"
        },
        "afterSavedAt": {
          "type": "integer",
          "minimum": 0,
          "description": "The savedAt value from the last draft_get."
        },
        "timeoutMs": {
          "type": "integer",
          "minimum": 100,
          "maximum": 30000
        }
      },
      "required": [
        "key",
        "afterSavedAt"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "draft_restore",
    description: "Write a complete draft snapshot back to the local drafts database. Pass the whole `data` object a previous draft_get returned — a partial payload corrupts the draft. It follows the Agent permission mode (confirm asks first, read-only refuses), so only use it to undo a change you made yourself.",
    inputSchema: {
      "type": "object",
      "properties": {
        "key": {
          "type": "string"
        },
        "data": {
          "type": "object",
          "description": "The complete data object previously returned by draft_get.",
          "additionalProperties": true
        }
      },
      "required": [
        "key",
        "data"
      ],
      "additionalProperties": false
    },
  },
  {
    name: "editor_compare_draft",
    description: "Compare the live editor body with the persisted draft for one key: returns both sides plus content/json equality flags (JSON compared structurally, ignoring object key order). Use it to verify that an edit reached drafts.db, not just the editor.",
    inputSchema: {
      "type": "object",
      "properties": {
        "documentId": {
          "type": "string",
          "description": "Editor target id. Omit to use the most recently registered target."
        },
        "documentKind": {
          "type": "string",
          "enum": [
            "story"
          ],
          "description": "Editor kind. Pass together with documentId for deterministic targeting."
        },
        "key": {
          "type": "string"
        }
      },
      "required": [
        "key"
      ],
      "additionalProperties": false
    },
  },
]

export const AGENT_TOOL_CATALOG: Record<AgentToolScene, readonly AgentToolSpec[]> = {
  desktop: DESKTOP_TOOLS,
  zine: ZINE_TOOLS,
  editor: EDITOR_TOOLS,
}

export const AGENT_TOOL_CATALOG_SHA256 = "be037c25c67b7f89957458556f557c42cb9691f6b370a0b74d324224b49b0937"
