import type { ReactNode } from 'react'

interface PageHeaderProps {
  title: string
  description?: string
  /**
   * 标题右侧的同行插槽：放与该页内容模式强相关的切换控件（来源 / 照片类型这类
   * 分段页签），位置对齐资源库顶栏「标题 + 云端/本地/微信」的左簇排布。
   * 页面级动作按钮仍走 `actions`（贴右边缘）。
   */
  children?: ReactNode
  actions?: ReactNode
}

export function PageHeader({ title, description, children, actions }: PageHeaderProps) {
  return (
    <div
      className="desktop-page-header flex h-14 shrink-0 items-center justify-between border-b pr-6"
      /* 底部分割线：与资源库侧栏边线同一规格（78% 透明度 hairline） */
      style={{ borderColor: 'color-mix(in srgb, var(--border) 78%, transparent)' }}
    >
      {/* 标题簇自己带左内边距（px-6），行尾 `pr-6` 收边：这一行的控件（标题右侧的分段页签、
          行尾的动作按钮）因此与下方内容对齐，也不给中间的空白格硬塞一个定宽内边距。 */}
      <div className="flex min-w-0 items-center gap-4 px-6">
        <div className="min-w-0">
          {/* 标题规格对齐本地资源库标题栏（LocalLibraryWorkbench header）：
              1.05rem 半粗 + -0.02em 字距，保持各菜单页与资源库视觉一致 */}
          <h1 className="truncate text-[1.05rem] font-semibold tracking-[-0.02em]">{title}</h1>
          {description && (
            <p className="mt-0.5 truncate text-[11px] leading-tight" style={{ color: 'var(--muted-foreground)' }}>
              {description}
            </p>
          )}
        </div>
        {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
      </div>
      {/* 中间留白由 `justify-between` 吃：标题簇贴左、`actions` 贴右。页面级工具条不再投进
          这一行——内嵌平台网页的地址栏在窗口标题栏中间（见 PlatformWebToolbar 头注）。 */}
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  )
}
