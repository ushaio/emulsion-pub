import type { MoEditorCore } from './core/editor-core.ts'
import type { SchemaSpec } from './model/schema.ts'

export interface MoEditorPluginContext {
  readonly root: HTMLElement | null
  readonly storage: Map<string, unknown>
  readonly core: MoEditorCore
  registerCommand(id: string, command: (...args: unknown[]) => boolean | void): void
  unregisterCommand(id: string): void
}

/**
 * 插件接口。插件可以：
 * - 通过 `extendSchema` 注册自定义节点 / mark；
 * - 通过 `transformMarkdown` 在解析前改写 Markdown（兼容旧文档语法）；
 * - 通过 `commands` 注册命令（`core.runPluginCommand('id')` 或 `'pluginId:id'`）；
 * - 通过 `onChange` 监听正文变化，`onLoad` 拿到根节点做 DOM 增强。
 */
export interface MoEditorPlugin {
  id: string
  name?: string
  version?: string
  extendSchema?: (spec: SchemaSpec) => SchemaSpec
  commands?: Record<string, (context: MoEditorPluginContext) => boolean | void>
  onLoad?: (context: MoEditorPluginContext) => void | (() => void)
  onChange?: (markdown: string, context: MoEditorPluginContext) => void
  transformMarkdown?: (markdown: string) => string
  handleKeyDown?: (event: KeyboardEvent, context: MoEditorPluginContext) => boolean
}