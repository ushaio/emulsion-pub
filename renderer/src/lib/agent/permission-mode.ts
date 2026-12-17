/**
 * Agent 业务操作权限的档位定义。
 *
 * 放在 `lib/agent` 而不是设置页：业务权限是运行时契约，MCP 桥和内建循环都要读它，
 * 不应反向依赖设置页的 UI 模块。设置页只负责编辑与保存。
 */
export type AgentPermissionMode = 'read-only' | 'confirm' | 'full-access'

/** 空值与未知值一律回到 confirm：绝不静默升级成 full-access。与 Go 侧同一规则。 */
export function normalizeAgentPermissionMode(value: unknown): AgentPermissionMode {
  return value === 'read-only' || value === 'full-access' ? value : 'confirm'
}
