/**
 * 搜索框里的「语义搜索」图标开关。
 *
 * 以前它是工具栏里一个写着「语义排序」的复选框，和视图/排序那些控件并排；现在收进搜索框
 * 右端（清空按钮左侧）。理由：它改的**不是排序**，而是这次搜索要不要同时走语义通道——挂在
 * 搜索框上比挂在一排排序控件里贴切，也给工具栏省下一格宽度。
 *
 * 只用一个图标：开启态靠主色图标 + 淡主色底区分，关闭态是普通灰色图标。代价是没有地方再
 * 写「为什么开不了」——以前禁用时那句话是直接印在开关旁边的，现在整句走 title，所以外壳
 * 负责悬停提示（见下面 pointer-events 的注释，禁用控件自身的悬停提示不可靠）。
 *
 * 悬停文案必须停在「会尝试融合、不可用时自动只用关键词」这一层：后端降级时前端拿不到
 * 「这次到底用没用语义」的返回值（见 local/types.ts 里 SemanticQuery 的注释），所以不能
 * 写「本次已使用语义」这类会被后端否定的话。不能开启时，同一位置改说原因。
 */
import { Sparkles } from 'lucide-react'
import { HoverTip } from '@/components/ui/HoverTip'
import { Toggle } from '@/components/ui/toggle'
import { cn } from '@/lib/utils'

interface SemanticSearchToggleProps {
  /** 用户意图：开关是不是打开着（不代表这次查询真的用了语义）。 */
  enabled: boolean
  /** 语义通道现在是否可用（插件 + 模型 + 已有向量都齐了）。 */
  ready: boolean
  /** 不能开启的原因；ready 时不传。 */
  reason?: string
  onChange: (enabled: boolean) => void
}

const LABEL = '语义搜索'
const HINT = '搜索时由关键词 + 语义融合（RRF）；语义不可用时自动只用关键词'

export function SemanticSearchToggle({ enabled, ready, reason, onChange }: SemanticSearchToggleProps) {
  const active = enabled && ready

  const tipContent = (
    <div className="space-y-1 text-left">
      <div className="flex items-center gap-1.5 text-xs font-medium">
        <span
          className={cn(
            'size-1.5 rounded-full',
            !ready ? 'bg-destructive/70' : active ? 'bg-primary' : 'bg-muted-foreground/60'
          )}
        />
        <span>
          {!ready
            ? '语义搜索不可用'
            : active
              ? '语义搜索 · 已启用'
              : '语义搜索 · 未开启'}
        </span>
      </div>
      <p className="text-[11px] leading-normal text-muted-foreground">
        {!ready
          ? (reason || '语义检索依赖的模型或向量索引未就绪')
          : active
            ? '搜索时将语义向量与关键词一起参与排序（RRF）；点击可关闭'
            : '点击开启：搜索时把语义向量与关键词一起参与排序（RRF）'}
      </p>
    </div>
  )

  return (
    <HoverTip content={tipContent} side="bottom" align="center" maxWidth={260}>
      <span
        onMouseDown={(event) => event.preventDefault()}
        className={cn('inline-flex shrink-0 items-center justify-center', !ready && 'cursor-not-allowed')}
      >
        <Toggle
          aria-label={LABEL}
          pressed={active}
          onPressedChange={(next) => onChange(next)}
          disabled={!ready}
          className={cn(
            'flex size-6 min-w-0 shrink-0 items-center justify-center rounded-md p-0 transition-all outline-none',
            'focus-visible:ring-1 focus-visible:ring-ring',
            active
              ? 'border border-primary/25 bg-primary/15 text-primary shadow-2xs hover:border-primary/35 hover:bg-primary/20 dark:border-primary/35 dark:bg-primary/25 dark:hover:bg-primary/30'
              : 'border border-transparent text-muted-foreground/80 hover:bg-muted hover:text-foreground',
            !ready && 'pointer-events-none opacity-40'
          )}
        >
          <Sparkles className="size-3.5" />
        </Toggle>
      </span>
    </HoverTip>
  )
}

export { HINT as SEMANTIC_SEARCH_HINT }
