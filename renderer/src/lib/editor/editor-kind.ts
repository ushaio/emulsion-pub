/**
 * 叙事编辑器可切换的编辑器。
 *
 * 当前生效的编辑器记在文章自己的 `editorType` 上，各编辑器各自保留一份正文记录：
 * tiptap → `tiptapContent`（HTML），milkdown → `milkContent`（Markdown），
 * mo-editor → `moContent`（原生文档模型 JSON）。
 * 这里只描述可选项与文案。
 */

export type StoryEditorKind = 'tiptap' | 'milkdown' | 'mo-editor'

export const STORY_EDITOR_KINDS: ReadonlyArray<{
  kind: StoryEditorKind
  label: string
  title: string
}> = [
  {
    kind: 'tiptap',
    label: 'TipTap',
    title: '使用 TipTap 编辑器（HTML 记录：tiptapContent；切换时从最新正文转换）',
  },
  {
    kind: 'milkdown',
    label: 'Milkdown',
    title: '使用 Milkdown 编辑器（Markdown 记录：milkContent；切换时从最新正文转换）',
  },
  {
    kind: 'mo-editor',
    label: 'MoEditor',
    title: '使用自研 mo-editor（文档模型 JSON 记录：moContent；切换时从最新正文转换）',
  },
]