// 系统设置 · AI · 网络搜索：选一条检索通道，填凭据，试搜一次。
//
// 为什么单独一页而不是塞进模型源：搜索通道与「哪个模型」无关 —— 换模型不必换通道，
// 关掉通道也不影响对话。它是模型之外的一件外部工具，界面上就该是独立的一块。
//
// 「关闭」不是把字段清空，而是 provider 置空：Go 侧据此完全不向模型暴露 web_search
// 工具（见 lib/ai-assistant/tools/web-search.ts），模型无从得知自己能联网，也就不会
// 出现「我去搜一下」然后拿到一句「未配置」的尴尬。

import { useState } from 'react'
import { Globe, KeyRound, LoaderCircle, PlugZap, Save } from 'lucide-react'
import { AI_SEARCH_ENGINE_ICONS } from '@/components/icons/SearchEngineIcons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Slider } from '@/components/ui/slider'
import { inputStyle } from '@/pages/settings/shared'
import { AiViewTabs } from './AiViewTabs'
import { Chip, IconTile, Panel, Row, RowGrid } from './agent-ui'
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

/** 「不使用」也当成左栏的一项：否则用户没办法把开关关掉，只能把 Key 删掉装没事 */
const DISABLED = ''

/** 各通道用自家官方标志：一个通用地球图标分不出博查和 Tavily。新通道没收录图形时回落到地球。 */
const engineIcon = (value: string) => AI_SEARCH_ENGINE_ICONS[value] ?? Globe

export function WebSearchSettings({ aiConfig, onUpdateSearch, dirty, saving, onSave, testing, onTest, view, onViewChange }: {
  aiConfig: AiConfig
  onUpdateSearch: (patch: Partial<AiSearchConfig>) => void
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
  const problem = aiSearchProblem(search)

  // 点了「不使用」之后仍要能看各通道的说明，所以当前查看项与「已启用」分开记：
  // 左栏高亮跟随选中项，而真正写进配置的只有 provider 那一次点击。
  const [viewing, setViewing] = useState<string>(search.provider || AI_SEARCH_PROVIDERS[0].value)
  const shown = active ?? findAiSearchProvider(viewing) ?? AI_SEARCH_PROVIDERS[0]

  const select = (value: string) => {
    setViewing(value || AI_SEARCH_PROVIDERS[0].value)
    onUpdateSearch({ provider: value })
  }

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-64 shrink-0 flex-col overflow-hidden border-r bg-card" style={{ borderColor: 'var(--border)' }}>
        <div className="shrink-0 border-b p-3" style={{ borderColor: 'var(--border)' }}>
          <AiViewTabs view={view} onViewChange={onViewChange} />
        </div>
        <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-2">
          <div className="space-y-0.5">
            <Button
              type="button"
              variant="ghost"
              size="default"
              onClick={() => select(DISABLED)}
              className="h-auto w-full justify-start gap-2.5 rounded-lg px-2 py-2 text-left"
              style={!search.provider ? { backgroundColor: 'var(--accent)' } : undefined}
            >
              <IconTile icon={PlugZap} size="sm" active={!search.provider} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium">不使用</span>
              </span>
            </Button>

            {AI_SEARCH_PROVIDERS.map(option => {
              const selected = search.provider === option.value
              const ready = !aiSearchProblem({ ...search, provider: option.value })
              return (
                <Button
                  key={option.value}
                  type="button"
                  variant="ghost"
                  size="default"
                  onClick={() => select(option.value)}
                  className="h-auto w-full justify-start gap-2.5 rounded-lg px-2 py-2 text-left"
                  style={selected ? { backgroundColor: 'var(--accent)' } : undefined}
                >
                  <IconTile icon={engineIcon(option.value)} size="sm" active={selected} />
                  {/* 供应商的一句说明只在右栏详情头部出现：左栏宽度只有 232px，
                      两行小字既放不完整，也会把列表撑成一高一矮。 */}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium">{option.label}</span>
                      {ready ? <Chip tone="success">已配置</Chip> : null}
                    </span>
                  </span>
                </Button>
              )
            })}
          </div>
        </div>
      </aside>

      <div className="flex min-h-0 flex-1 flex-col">
        <div
          className={`${AI_DETAIL_HEADER} gap-2.5`}
          style={{
            borderColor: 'var(--border)',
            backgroundImage: 'linear-gradient(180deg, color-mix(in srgb, var(--primary) 7%, transparent), transparent 82%)',
          }}
        >
          <IconTile icon={active ? engineIcon(active.value) : PlugZap} size="lg" tone="primary" />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold" style={{ color: 'var(--foreground)' }}>
              {active ? active.label : '不使用网络搜索'}
            </h2>
            <p className="mt-0.5 line-clamp-2 text-[11px] leading-4" style={{ color: 'var(--muted-foreground)' }}>
              {active ? active.hint : '关闭时不向模型暴露 web_search 工具，AI 不会以为自己能联网。'}
            </p>
          </div>
          {active ? (problem ? <Chip tone="warning">待补全</Chip> : <Chip tone="success">已配置</Chip>) : <Chip tone="neutral">已关闭</Chip>}
          {dirty ? <span className="shrink-0 text-[10px]" style={{ color: '#b45309' }}>未保存</span> : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onTest}
            disabled={!active || testing}
            className="px-3 text-xs disabled:opacity-50"
          >
            {testing ? <LoaderCircle size={13} className="animate-spin" /> : <PlugZap size={13} />} 测试通道
          </Button>
          <Button onClick={onSave} disabled={!dirty || saving} variant="default" size="sm" className="px-3.5 text-xs bg-primary text-primary-foreground">
            {saving ? <LoaderCircle size={13} className="animate-spin" /> : <Save size={13} />} 保存
          </Button>
        </div>

        <div className="custom-scrollbar min-h-0 flex-1 overflow-auto">
          <div className="space-y-4 px-6 py-6">
            {active ? (
              <>
                <Panel
                  icon={KeyRound}
                  title="连接"
                  subtitle={problem ?? '凭据已就绪。'}
                  hint="只保存在本机的配置里，随其它 AI 设置一起写入 settings.json。"
                >
                  {/* 凭据与地址并排（对标模型源页「连接」的两列栅格）：铺满整行时
                      一个密码框能拉到 1400px 宽，读起来像个待填的长文本框。 */}
                  <RowGrid>
                    {active.requiresKey ? (
                      <Row flush label="API Key" hint="被调用方用来计量，不会写进日志。">
                        <Input
                          type="password"
                          value={search.api_key}
                          onChange={event => onUpdateSearch({ api_key: event.target.value })}
                          placeholder="sk-…"
                          spellCheck={false}
                          autoComplete="off"
                          className="w-full rounded-md border bg-input px-3 py-2 text-xs md:text-xs outline-none transition-all placeholder:text-muted-foreground/60 focus:border-ring focus:ring-1 focus:ring-ring"
                          style={inputStyle}
                        />
                      </Row>
                    ) : null}

                    {active.requiresBaseUrl ? (
                      <Row flush label="实例地址" hint="例如 https://searx.example.com，不要带 /search。实例需开启 format=json，否则会返回 HTML。">
                        <Input
                          value={search.base_url}
                          onChange={event => onUpdateSearch({ base_url: event.target.value })}
                          placeholder="https://searx.example.com"
                          spellCheck={false}
                          autoComplete="off"
                          className="w-full rounded-md border bg-input px-3 py-2 text-xs md:text-xs outline-none transition-all placeholder:text-muted-foreground/60 focus:border-ring focus:ring-1 focus:ring-ring"
                          style={inputStyle}
                        />
                      </Row>
                    ) : null}

                    {!active.requiresKey ? (
                      <Row
                        flush
                        label="API Key（可选）"
                        hint={active.requiresBaseUrl ? '实例需要鉴权时才填。' : '不填也能用，只是额度与速率偏低；填了更稳。'}
                      >
                        <Input
                          type="password"
                          value={search.api_key}
                          onChange={event => onUpdateSearch({ api_key: event.target.value })}
                          placeholder="留空即可"
                          spellCheck={false}
                          autoComplete="off"
                          className="w-full rounded-md border bg-input px-3 py-2 text-xs md:text-xs outline-none transition-all placeholder:text-muted-foreground/60 focus:border-ring focus:ring-1 focus:ring-ring"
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
                    <li>· 关掉之后工具完全不出现；已经产生的对话记录不受影响。</li>
                  </ul>
                </Panel>
              </>
            ) : (
              <Panel icon={PlugZap} title="网络搜索已关闭" subtitle="模型看不到任何搜索工具。">
                <p className="text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>
                  遇到需要查证的事实，AI 会直接说自己不确定，而不是编一段听起来合理的内容。
                  想启用时在左栏选一个通道即可；原来填过的凭据仍然保留在配置里，不必重新输入。
                </p>
              </Panel>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
