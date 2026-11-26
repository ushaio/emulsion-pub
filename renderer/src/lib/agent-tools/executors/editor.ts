/**
 * editor 场景的执行器（实时编辑器：读状态、落笔、格式命令、草稿读写）。
 *
 * 执行体在 `lib/editor/mcp-tools.ts`——内建模型也走那份实现，这里只按工具名登记。
 *
 * 确认语义：这个场景**没有**二次确认。`editor_set_content` / `editor_type_text` /
 * `editor_press_key` / `editor_set_selection` / `editor_apply_format` / `draft_restore`
 * 都是 `commits-directly`：模型调用即提交，改完要自己回读 `editor_get_format_state` 确认。
 * 这也是 editor 工具目录里反复写「no confirmation step」的原因，声明在这里之后，
 * 代码里也能看出哪些工具是不能撤回的。
 */
import { registerAgentTools } from '../registry'
import { EDITOR_TOOL_HANDLERS } from '@/lib/editor/mcp-tools'

registerAgentTools(
  'editor',
  Object.fromEntries(
    Object.entries(EDITOR_TOOL_HANDLERS).map(([name, handler]) => [
      name,
      async invocation => await handler(invocation.arguments ?? {}),
    ]),
  ),
  {
    editor_set_content: 'commits-directly',
    editor_type_text: 'commits-directly',
    editor_press_key: 'commits-directly',
    editor_set_selection: 'commits-directly',
    editor_apply_format: 'commits-directly',
    draft_restore: 'commits-directly',
  },
)
