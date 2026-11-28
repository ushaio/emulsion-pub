// 系统设置 · AI · 网络搜索：选一条检索通道，填凭据，试搜一次。
//
// 为什么单独一页而不是塞进模型源：搜索通道与「哪个模型」无关 —— 换模型不必换通道，
// 关掉通道也不影响对话。它是模型之外的一件外部工具，界面上就该是独立的一块。
//
// 「关闭」不是把字段清空，而是 provider 置空：Go 侧据此完全不向模型暴露 web_search
// 工具（见 lib/ai-assistant/tools/web-search.ts），模型无从得知自己能联网，也就不会
// 出现「我去搜一下」然后拿到一句「未配置」的尴尬。
//
// 交互分三层，各管一件事（这一点是这页最容易做拧的地方）：
// - 左栏 = **查看**。点一条只是把右栏换成那家的说明与表单，不写配置 —— 否则「浏览一下
//   另一家怎么配」就等于把线上通道换掉了；
// - 右上角「启用此通道 / 停用」= **启动 / 停止服务**。点了立即落盘：SearchWeb 在 Go 侧
//   读的是已保存的配置，如果也攒到「保存」再落盘，按钮点下去就没有任何反应，
//   用户看不出到底启没启用（这正是原先「点通道即启用、却还要再按保存」的别扭之处）；
// - 右上角「保存」= 只负责凭据、条数这些参数改动。
//
// 凭据与实例地址是全局一份（Go 侧 AISearchConfig 只有一个 api_key / base_url），
// 所以换一家通道时会沿用上一家的 Key —— 这一点在「连接」面板的提示里明说了。

import { ScrollArea } from '@/components/ui/scroll-area'
import { useState } from 'react'
import { Globe, KeyRound, LoaderCircle, PlugZap, Power, Save } from 'lucide-react'
import { AI_SEARCH_ENGINE_ICONS } from '@/components/icons/SearchEngineIcons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Slider } from '@/components/ui/slider'
import { cn } from '@/lib/utils'
import { inputStyle } from '@/pages/settings/shared'
import { AiViewTabs } from './AiViewTabs'
import { Callout, Chip, IconTile, Panel, Row, RowGrid } from './agent-ui'
import { AI_DETAIL_HEADER } from './detailHeader'
import {
  AI_SEARCH_MAX_RESULTS_LIMIT,
  AI_SEARCH_PROVIDERS,
  aiSearchProblem,
  findAiSearchProvider,
  type AiConfig,
  type AiSearchConfig,
  type AiSettingsView,
} from './config'

/** 各通道用自家官方标志：一个通用地球图标分不出博查和 Tavily。新通道没收录图形时回落到地球。 */
const engineIcon = (value: string) => AI_SEARCH_ENGINE_ICONS[value] ?? Globe

/** 与模型源左栏同一套状态语汇：绿点=正在用，灰点=配置齐了但没启用，琥珀点=还差字段。 */
const STATUS_GREEN = '#4f9d69'
const STATUS_AMBER = '#b45309'

export function WebSearchSettings({
  aiConfig, onUpdateSearch, onSetEnabled, enabling, dirty, saving, onSave, testing, onTest, view, onViewChange,
}: {
  aiConfig: AiConfig
  onUpdateSearch: (patch: Partial<AiSearchConfig>) => void
  /** 启用 / 停用通道：传通道标识即启用，传空串即关闭。调用方负责立即落盘。 */
  onSetEnabled: (provider: string) => void
  /** 启用 / 停用的落盘请求进行中 */
  enabling: boolean
  dirty: boolean
  saving: boolean
  onSave: () => void
  testing: boolean
  onTest: () => void
  view: AiSettingsView
  onViewChange: (view: AiSettingsView) => void
}) {
  const search = aiConfig.search
  const active = findAiSearchProvider(search.provider)
  // 当前查看的通道：与「已启用」分开。点左栏只改这里，不写配置。
  const [viewing, setViewing] = useState<string>(search.provider || AI_SEARCH_PROVIDERS[0].value)
  const shown = findAiSearchProvider(viewing) ?? active ?? AI_SEARCH_PROVIDERS[0]
  const shownEnabled = search.provider === shown.value
  // 「这条通道还差什么」按**正在查看**的那家算：凭据是全局一份，换一家可能要换 Key。
  const shownProblem = aiSearchProblem({ ...search, provider: shown.value })

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-64 shrink-0 flex-col overflow-hidden border-r bg-card" style={{ borderColor: 'var(--border)' }}>
        <div className="shrink-0 border-b p-3" style={{ borderColor: 'var(--border)' }}>
          <AiViewTabs view={view} onViewChange={onViewChange} />
        </div>
        <ScrollArea className="min-h-0 flex-1" contentClassName="p-2">
          <div className="space-y-0.5">
            {AI_SEARCH_PROVIDERS.map(option => {
              const selected = shown.value === option.value
              const running = search.provider === option.value
              const ready = !aiSearchProblem({ ...search, provider: option.value })
              const status = running ? '使用中' : ready ? '已配置' : '待补全'
              const dot = running ? STATUS_GREEN : ready ? 'var(--muted-foreground)' : STATUS_AMBER
              return (
                <Button
                  key={option.value}
                  type="button"
                  variant="ghost"
                  size="default"
                  aria-pressed={selected}
                  onClick={() => setViewing(option.value)}
                  className={cn(
                    'h-auto w-full justify-start gap-2.5 rounded-lg px-2 py-2 text-left',
                    selected ? '' : 'hover:bg-secondary',
                  )}
                  style={selected ? { backgroundColor: 'var(--accent)' } : undefined}
                >
                  <IconTile icon={engineIcon(option.value)} size="sm" active={selected} />
                  {/* 通道说明只在右栏出现：左栏宽度只有 232px，两行小字放不完整，
                      也会把列表撑成一高一矮。 */}
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span className="truncate text-xs font-medium">{option.label}</span>
                    <span
                      className="ml-auto flex shrink-0 items-center gap-1 text-[10px]"
                      style={{ color: 'var(--muted-foreground)' }}
                    >
                      <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: dot }} />
                      {status}
                    </span>
                  </span>
                </Button>
              )
            })}
          </div>
        </ScrollArea>
      </aside>

      <div className="flex min-h-0 flex-1 flex-col">
        <div
          className={`${AI_DETAIL_HEADER} gap-2.5`}
          style={{
            borderColor: 'var(--border)',
            backgroundImage: 'linear-gradient(180deg, color-mix(in srgb, var(--primary) 7%, transparent), transparent 82%)',
          }}
        >
          <IconTile icon={engineIcon(shown.value)} size="lg" tone="primary" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-semibold" style={{ color: 'var(--foreground)' }}>
                {shown.label}
              </h2>
              {shownEnabled
                ? <Chip tone="success">使用中</Chip>
                : <Chip tone="neutral">未启用</Chip>}
              {shownEnabled && shownProblem ? <Chip tone="warning">待补全</Chip> : null}
              {dirty ? <span className="shrink-0 text-[10px]" style={{ color: STATUS_AMBER }}>未保存</span> : null}
            </div>
          </div>

          {/* 动作成组：标题可以截断，按钮不许被挤扁（与模型源详情头部一致）。 */}
          <div className="flex shrink-0 items-center gap-2">
            {/* 测试只能测「已保存且正在使用」的通道：SearchWeb 读的是落盘配置，
                对着一条没启用的通道点测试，实际测的是另一家。 */}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onTest}
              disabled={!shownEnabled || testing}
              title={shownEnabled
                ? '用已保存的通道试搜一次（有未保存的改动会先一并保存）'
                : '先启用这条通道才能测试'}
              className="px-3 text-xs disabled:opacity-50"
            >
              {testing ? <LoaderCircle size={13} className="animate-spin" /> : <PlugZap size={13} />} 测试通道
            </Button>

            {shownEnabled ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onSetEnabled('')}
                disabled={enabling}
                title="关闭网络搜索：模型将看不到搜索工具"
                className="px-3 text-xs"
              >
                {enabling ? <LoaderCircle size={13} className="animate-spin" /> : <Power size={13} />} 停用
              </Button>
            ) : active ? (
              /* 正在看别的通道时也留一个明确的关闭入口：否则关不掉正在用的那一家。 */
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onSetEnabled('')}
                disabled={enabling}
                title={`关闭网络搜索（当前使用 ${active.label}）`}
                className="max-w-44 truncate px-3 text-xs"
              >
                {enabling ? <LoaderCircle size={13} className="animate-spin" /> : <Power size={13} />} 停用「{active.label}」
              </Button>
            ) : null}

            {!shownEnabled ? (
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={() => onSetEnabled(shown.value)}
                disabled={enabling}
                title={shownProblem
                  ? `启用后会立即生效。${shownProblem}`
                  : '启用后立即生效：AI 遇到需要查证的事实会自己联网检索'}
                className="px-3.5 text-xs bg-primary text-primary-foreground"
              >
                {enabling ? <LoaderCircle size={13} className="animate-spin" /> : <Power size={13} />} 启用此通道
              </Button>
            ) : null}

            {/* 保存只负责字段改动：启用 / 停用已经自己落盘，不该再让用户多按一次。 */}
            <Button
              type="button"
              onClick={onSave}
              disabled={!dirty || saving}
              variant={shownEnabled ? 'default' : 'outline'}
              size="sm"
              title={dirty ? '保存凭据与条数' : '没有待保存的改动'}
              className={cn('px-3.5 text-xs', shownEnabled && 'bg-primary text-primary-foreground')}
            >
              {saving ? <LoaderCircle size={13} className="animate-spin" /> : <Save size={13} />} 保存
            </Button>
          </div>
        </div>

        <ScrollArea className="min-h-0 flex-1" orientation="both">
          <div className="space-y-4 px-6 py-6">
            {!active ? (
              <Callout
                icon={PlugZap}
                title="网络搜索当前已关闭"
                description="模型看不到任何搜索工具，遇到需要查证的事实会直接说自己不确定，而不是编一段听起来合理的内容。挑一条通道，点右上角「启用此通道」即可开通；原来填过的凭据仍然保留在配置里。"
              />
            ) : null}

            <Panel
              icon={KeyRound}
              title="连接"
              subtitle={shownProblem
                ?? (shownEnabled ? '凭据已就绪，AI 现在可以用这条通道联网检索。' : '凭据已就绪，点右上角「启用此通道」即可开通。')}
              hint="只保存在本机的配置里，随其它 AI 设置一起写入 settings.json。凭据与实例地址是全局一份：换一家通道时会沿用，记得换成那家的 Key。"
            >
              {/* 凭据与地址并排（对标模型源页「连接」的两列栅格）：铺满整行时
                  一个密码框能拉到 1400px 宽，读起来像个待填的长文本框。 */}
              <RowGrid>
                {shown.requiresKey ? (
                  <Row flush label="API Key" hint={`${shown.label} 必填；被调用方用来计量，不会写进日志。`}>
                    <Input
                      type="password"
                      value={search.api_key}
                      onChange={event => onUpdateSearch({ api_key: event.target.value })}
                      placeholder="sk-…"
                      spellCheck={false}
                      autoComplete="off"
                      className={INPUT_CLASS}
                      style={inputStyle}
                    />
                  </Row>
                ) : null}

                {shown.requiresBaseUrl ? (
                  <Row flush label="实例地址" hint="例如 https://searx.example.com，不要带 /search。实例需开启 format=json，否则会返回 HTML。">
                    <Input
                      value={search.base_url}
                      onChange={event => onUpdateSearch({ base_url: event.target.value })}
                      placeholder="https://searx.example.com"
                      spellCheck={false}
                      autoComplete="off"
                      className={INPUT_CLASS}
                      style={inputStyle}
                    />
                  </Row>
                ) : null}

                {!shown.requiresKey ? (
                  <Row
                    flush
                    label="API Key（可选）"
                    hint={shown.requiresBaseUrl ? '实例需要鉴权时才填。' : '不填也能用，只是额度与速率偏低；填了更稳。'}
                  >
                    <Input
                      type="password"
                      value={search.api_key}
                      onChange={event => onUpdateSearch({ api_key: event.target.value })}
                      placeholder="留空即可"
                      spellCheck={false}
                      autoComplete="off"
                      className={INPUT_CLASS}
                      style={inputStyle}
                    />
                  </Row>
                ) : null}
              </RowGrid>

              <Row label="每次返回条数" hint={`范围 1–${AI_SEARCH_MAX_RESULTS_LIMIT}。它限制的是「搜一次拿回几个候选」，不是「模型能看到多少」：没命中的话它会换搜索词再搜一轮。调大只是让单次摘要变长，挤占对话篇幅。`}>
                <div className="flex items-center gap-3">
                  <Slider
                    min={1}
                    max={AI_SEARCH_MAX_RESULTS_LIMIT}
                    step={1}
                    value={[search.max_results]}
                    onValueChange={([value]) => onUpdateSearch({ max_results: value })}
                    aria-label="每次返回条数"
                    className="max-w-md min-w-0 flex-1"
                  />
                  <span className="w-6 shrink-0 text-right text-[12px] tabular-nums" style={{ color: 'var(--foreground)' }}>{search.max_results}</span>
                </div>
              </Row>
            </Panel>

            <Panel icon={Globe} title="它会怎么用" hint="这一段是给用户看的，不会发给模型。">
              <ul className="space-y-1.5 text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>
                <li>· 模型遇到时效性或者自己拿不准的事实（新闻、价格、版本、日期、人名），会主动搜一次，不需要用户点确认。</li>
                <li>· 拿回来的只有标题、链接和一段摘要，不包含网页正文；所以条数调小不会让它「看不到」，没命中它会换搜索词再搜一轮。</li>
                <li>· 搜索结果只在这一轮对话里用；用到的链接会以 Markdown 给出，不会写进正文，也不会改变文章内容。</li>
                <li>· 搜索词会发送给 {shown.label}。正文本身不会整篇发出去 —— 除非模型判断必须如此，那也只能是它自己选择拼进 query。</li>
                <li>· 停用之后工具完全不出现；已经产生的对话记录不受影响，凭据也照旧留着。</li>
              </ul>
            </Panel>
          </div>
        </ScrollArea>
      </div>
    </div>
  )
}

const INPUT_CLASS =
  'w-full rounded-md border bg-input px-3 py-2 text-xs md:text-xs outline-none transition-all placeholder:text-muted-foreground/60 focus:border-ring'
