import { ScrollArea } from '@/components/ui/scroll-area'
import { ShieldAlert } from 'lucide-react'
import { AGENT_TOOL_APPROVAL_TIMEOUT_MS, answerAgentToolApproval, useAgentToolApprovals } from '@/lib/agent/tool-approval'
import { Button } from '@/components/ui/button'
import './AgentToolApprovalBar.css'

const RISK_LABELS: Record<string, string> = {
  read: '读取',
  write: '写入',
  execute: '执行命令',
  delete: '删除',
  network: '联网',
}

const TIMEOUT_SECONDS = Math.round(AGENT_TOOL_APPROVAL_TIMEOUT_MS / 1000)

/**
 * 工具审批卡：外形与位置都对齐模型提问卡（UserQuestionBar）——盖在输入框上，不插在上方。
 *
 * 不再占一行是有原因的：插在输入框上方时，卡片一出现整块对话被顶高、批完又缩回去，
 * 来回跳；而它要的注意力恰好和输入框是同一块地方，浮上来既不动布局，也紧挨着用户的手。
 * 定位基准由宿主那层 `relative` 提供（见 AgentToolApprovalBar.css）。
 *
 * 一轮里可能并发好几个 MCP 调用，卡片纵向堆叠、壳自己滚动；与提问卡同层且互斥——
 * 审批在等的时候模型是被卡住的，不可能同时在提问。
 */
export function AgentToolApprovalBar({ conversationId }: { conversationId: string | null }) {
  const approvals = useAgentToolApprovals(conversationId)
  if (approvals.length === 0) return null
  return (
    <ScrollArea className="agent-approval-overlay">
      <div className="mx-auto max-w-[44rem] space-y-2 px-3 py-3">
        {approvals.map((approval) => {
          const canRemember = approval.riskClass === 'read'
          return (
            <div
              key={approval.id}
              className="agent-approval-card rounded-md border"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--background)' }}
            >
              <div className="flex items-start gap-2 px-3 pt-3">
                <ShieldAlert size={15} className="mt-0.5 shrink-0 text-amber-500" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium">
                    需要批准：{approval.serverName} / {approval.toolName}
                  </div>
                  <div className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    风险：{RISK_LABELS[approval.riskClass] ?? approval.riskClass} · 参数：{approval.parameterSummary}
                  </div>
                </div>
              </div>

              <div className="agent-approval-actions mt-3 flex items-center justify-end gap-2 border-t px-3 py-2">
                <span className="mr-auto text-[11px] text-muted-foreground">
                  {TIMEOUT_SECONDS} 秒内不处理按超时拒绝
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => answerAgentToolApproval(approval.id, 'deny')}
                  className="rounded-md px-2.5 py-1 text-[11px]"
                >
                  拒绝
                </Button>
                {canRemember ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => answerAgentToolApproval(approval.id, 'approve_session')}
                      className="rounded-md px-2.5 py-1 text-[11px]"
                    >
                      本会话允许
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => answerAgentToolApproval(approval.id, 'approve_remembered')}
                      className="rounded-md px-2.5 py-1 text-[11px]"
                    >
                      允许并记住
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => answerAgentToolApproval(approval.id, 'approve')}
                    className="rounded-md px-2.5 py-1 text-[11px]"
                  >
                    允许本次
                  </Button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </ScrollArea>
  )
}
