/**
 * editor 场景的执行器（实时编辑器：读状态、落笔、格式命令、草稿读写）。
 *
 * 执行体在 `lib/editor/mcp-tools.ts`——内建模型也走那份实现，这里只按工具名登记。
 *
 * 确认语义：`editor_set_content` 标成 `user-confirmed`（Milkdown 的差异浮窗 / TipTap
 * adapter 补的审批卡），其余写入动作标成 `commits-directly`，由应用级业务权限闸门在
 * confirm 档弹一次审批；`editor_set_selection` 只动选区，不算业务写入。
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
    // 整体替换在两种编辑器上都自带一次用户确认：Milkdown 是字级差异浮窗，
    // TipTap 由 adapter 补审批卡（见 targets.ts）；闸门不再叠加第二张卡。
    editor_set_content: 'user-confirmed',
    editor_type_text: 'commits-directly',
    editor_press_key: 'commits-directly',
    editor_apply_format: 'commits-directly',
    draft_restore: 'commits-directly',
  },
)
