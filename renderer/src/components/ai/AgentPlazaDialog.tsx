/**
 * 专家广场弹窗 —— 专家浮层里「更多专家」的出口。
 *
 * 广场本体（`AgentPlazaPanel`）自带完整能力：读真实 AiConfig、装配套 Skill、把模板写成
 * `AiExpertProfile`，落到配置里之后立刻出现在输入区的「专家」浮层里，而不会往 Agent
 * 清单里加东西。所以这里不重做任何业务，只负责给它一个模态外壳：浮在输入框旁边的小浮层
 * 装不下那批卡片，用户挑角色时也不该被输入区的点按打断。
 *
 * 通过 `layerZ={200}` 盖在输入区的专家浮层（`z-[140]`）上，并向嵌套确认弹窗传递层级；
 * 与草稿恢复弹窗同档（见 `lib/ui/overlay-layers.ts` 的阶梯表）。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { X } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { AgentPlazaPanel } from '@/features/agents/AgentPlazaPanel'

export function AgentPlazaDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { locale } = useLanguage()
  const text = (zh: string, en: string) => locale === 'zh' ? zh : en

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onClose() }}>
      <DialogContent
        layerZ={200}
        showCloseButton={false}
        aria-describedby={undefined}
        className="desktop-dialog-surface flex max-h-[min(86vh,760px)] w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl"
      >
        <div className="flex items-center justify-between px-5 pt-5 pb-3">
          <DialogTitle style={{ color: 'var(--popover-foreground)' }}>
            {text('专家广场', 'Expert gallery')}
          </DialogTitle>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            className="text-muted-foreground"
            aria-label={text('关闭', 'Close')}
          >
            <X className="size-3.5" />
          </Button>
        </div>
        {/* 面板自己有滚动与内边距，这里只给一个高度受限的容器。 */}
        <ScrollArea className="min-h-0 flex-1" contentClassName="px-5 py-4">
          <AgentPlazaPanel />
        </ScrollArea>
      </DialogContent>
    </Dialog>
  )
}
