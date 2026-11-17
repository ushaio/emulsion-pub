// 目录式小节：大字距标签 + 说明，细线分隔替代卡片容器

export function AiSection({ label, badge, description, action, children }: {
  label: string
  /** 跟着标签走的小标记（如「3 个模型」）：贴着标签右侧，不占右端操作位 */
  badge?: React.ReactNode
  description?: string
  /** 右端操作（按钮等），与标签同一行、靠右 */
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section>
      {/* 有说明时整块顶部对齐（说明占多行，按钮不该跟着居中）；只有一行标签时整行垂直居中，
          让标签、计数与右端按钮落在同一条视觉中线上 */}
      <div className={`mb-3 flex justify-between gap-3 ${description ? 'items-start' : 'items-center'}`}>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.18em]" style={{ color: 'var(--foreground)' }}>{label}</h3>
            {badge}
          </div>
          {description && <p className="mt-1 text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>{description}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  )
}
