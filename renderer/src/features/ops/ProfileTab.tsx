/**
 * 账号画像。
 *
 * 这一页要回答两个不同的问题，别混在一起：
 *  - 「我填的定位」：本地文本，会作为判定标准原样发给决策服务（分析时）；
 *  - 「服务端理解成的画像」：内容情报服务根据关键词与这段定位归纳出来的主题、受众、检索式。
 *
 * 分开显示的价值在于能看出理解偏差：你写「做城市人文」，它却归纳成「美食探店」，
 * 那这批素材再准也不是你要的。原先这两样在界面上一个都没有。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { useState } from 'react'
import { toast } from 'sonner'
import { Check, Fingerprint, Save, Trash2, UserRound } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { getErrorMessage } from '@/lib/session/auth-errors'
import { desktopProfileStore } from '@/lib/profile/profile-store'

import { formatCount } from './format'
import { PlannedNote, SectionLabel } from './parts'
import type { OpsWorkspace } from './useOpsWorkspace'

export function ProfileTab({ workspace }: { workspace: OpsWorkspace }) {
  const { profile, setProfile, presets, savePreset, removePreset, applyPreset, insight, items, keywords } = workspace
  const [presetName, setPresetName] = useState('')
  const [importing, setImporting] = useState(false)

  /**
   * 把「系统设置 · 个人画像」带进这次的账号定位。
   *
   * 两份东西的用途不同：画像是长期人设（跨任务不变），账号定位是**这次分析**的判据
   * （可以为了一个系列临时收窄）。所以这里只做一次性带入，不建立同步——
   * 否则改了画像会静默改写正在进行的任务。
   */
  const importFromProfile = async () => {
    setImporting(true)
    try {
      const data = await desktopProfileStore.get()
      const parts = [
        data.headline?.trim() ?? '',
        data.audience?.trim() ? `写给：${data.audience.trim()}` : '',
        data.tone?.trim() ? `语气：${data.tone.trim()}` : '',
        data.bio?.trim() ?? '',
      ].filter(Boolean)
      if (parts.length === 0) {
        toast.info('个人画像还是空的：到「系统设置 → 个人画像」填写，或让它读文章生成')
        return
      }
      setProfile(parts.join('\n\n'))
      toast.success('已带入个人画像——点「分析」前先核对一遍')
    } catch (error) {
      toast.error(`读取个人画像失败：${getErrorMessage(error)}`)
    } finally {
      setImporting(false)
    }
  }

  return (
    <ScrollArea className="min-h-0 flex-1" orientation="both">
      <div className="mx-auto grid max-w-5xl gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <div className="space-y-4">
          <section
            className="rounded-lg border p-3"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
          >
            <SectionLabel
              action={
                <span className="text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                  {profile.trim().length} 字
                </span>
              }
            >
              账号定位与受众
            </SectionLabel>
            <Textarea
              className="mt-2 min-h-40 text-[12px] leading-relaxed"
              placeholder={
                '写给谁看：\n'
                + '例如「面向 25–35 岁准备装修的租房/首套房人群，讲预算内的改造方案」。\n\n'
                + '你能提供什么：\n'
                + '例如「实测过的材料价格、避坑清单、可照抄的动线」。\n\n'
                + '不做什么：\n'
                + '例如「不接硬广，不做纯情绪向内容」。'
              }
              value={profile}
              onChange={(event) => setProfile(event.target.value)}
            />
            <p className="mt-2 text-[10px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
              这段文字会原样作为「分析」的判定标准发给决策服务：它决定「值得做」高不高。
              越具体越准，空着会让判断只剩关键词。
            </p>
            <div className="mt-1.5 flex items-center gap-2">
              <Button
                variant="ghost"
                size="xs"
                className="h-6 gap-1 px-1.5 text-[10px]"
                disabled={importing}
                onClick={() => void importFromProfile()}
              >
                <Fingerprint size={11} />
                {importing ? '读取中…' : '从个人画像带入'}
              </Button>
              <span className="text-[9.5px]" style={{ color: 'var(--muted-foreground)' }}>
                一次性带入，不会跟着画像变化
              </span>
            </div>

            <div className="mt-3 flex items-center gap-1.5 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
              <Input
                className="h-7 flex-1 text-[11px]"
                value={presetName}
                onChange={(event) => setPresetName(event.target.value)}
                placeholder="给这份定位起个名字（如：装修号）"
                maxLength={24}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    savePreset(presetName)
                    setPresetName('')
                  }
                }}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!profile.trim()}
                onClick={() => {
                  savePreset(presetName)
                  setPresetName('')
                }}
              >
                <Save size={12} />
                存为预设
              </Button>
            </div>
            <p className="mt-1.5 text-[9.5px]" style={{ color: 'var(--muted-foreground)' }}>
              预设存在本机：一个账号一份，切号时套用即可，不会上传。
            </p>
          </section>

          <section>
            <SectionLabel
              action={
                <Badge variant="secondary" className="h-4 rounded-sm px-1.5 text-[9.5px] font-normal tabular-nums">
                  {presets.length}
                </Badge>
              }
            >
              定位预设
            </SectionLabel>
            {presets.length === 0 ? (
              <p className="mt-2 text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                还没有预设。写好上面的定位后点「存为预设」，之后换账号或多平台分发时可以一键切回。
              </p>
            ) : (
              <ul className="mt-2 space-y-1">
                {presets.map((preset) => {
                  const active = preset.text.trim() === profile.trim()
                  return (
                    <li
                      key={preset.id}
                      className="group flex items-start gap-2 rounded-lg border px-2.5 py-2"
                      style={{
                        borderColor: active
                          ? 'color-mix(in srgb, var(--primary) 30%, var(--border))'
                          : 'var(--border)',
                        backgroundColor: 'var(--card)',
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[11.5px] font-medium">{preset.name}</span>
                          {active ? (
                            <span className="inline-flex items-center gap-0.5 text-[9px]" style={{ color: 'var(--muted-foreground)' }}>
                              <Check size={9} />
                              使用中
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[10px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                          {preset.text}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          variant="outline"
                          size="xs"
                          className="h-6 text-[10px]"
                          onClick={() => applyPreset(preset)}
                          disabled={active}
                        >
                          套用
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className="text-muted-foreground"
                          aria-label={`删除预设 ${preset.name}`}
                          title="删除预设"
                          onClick={() => removePreset(preset.id)}
                        >
                          <Trash2 size={11} />
                        </Button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </div>

        <div className="space-y-4">
          <section
            className="rounded-lg border p-3"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
          >
            <SectionLabel>服务端理解的画像</SectionLabel>
            {insight?.profile ? (
              <div className="mt-2 space-y-2.5">
                <Field label="身份" value={insight.profile.identity} />
                <Field label="受众" value={insight.profile.audience} />
                <TagField label="主题" values={insight.profile.topics} />
                {/* 检索式是整句话，用横向 chip 会在窄栏里挤成三段；改成逐条一行更可读。 */}
                <TagField label="检索式" values={insight.profile.queries} mono stack />
                <div
                  className="flex items-center justify-between border-t pt-2 text-[9.5px]"
                  style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
                >
                  <span>{insight.cached ? '来自缓存' : '本次实时归纳'}</span>
                  <span className="font-mono">{insight.requestId.slice(0, 12) || '—'}</span>
                </div>
              </div>
            ) : (
              <div className="mt-2 flex items-start gap-2">
                <UserRound size={13} className="mt-0.5 shrink-0" style={{ color: 'var(--muted-foreground)' }} />
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                  还没有画像。先在热点雷达用 {keywords.length > 0 ? `${keywords.length} 个关键词` : '关键词'}
                  {items.length > 0 ? '重新采集一次' : '采集一次'}
                  ，服务端会把这段定位归纳成身份、受众、主题与检索式，回来这里就能核对它理解得对不对。
                </p>
              </div>
            )}
          </section>

          <section
            className="rounded-lg border p-3"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
          >
            <SectionLabel>采集用量</SectionLabel>
            {insight?.usage ? (
              <div className="mt-2 space-y-1.5 text-[11px]">
                <Row label="输入 tokens" value={formatCount(insight.usage.tokensIn)} />
                <Row label="输出 tokens" value={formatCount(insight.usage.tokensOut)} />
                <Row label="剩余额度" value={formatCount(insight.usage.quotaRemaining)} />
                <Row label="结果来源" value={insight.cached ? '服务端缓存（未重复计费）' : '本次实时抓取'} />
                <p className="pt-1 text-[9.5px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                  额度是内容情报服务侧的配额，不是账号余额；额度耗尽时采集会直接失败并提示重置时间。
                </p>
              </div>
            ) : (
              <p className="mt-2 text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                本次任务还没有用量记录。历史任务不还原用量（当时没有存档），只还原画像。
              </p>
            )}
          </section>

          <PlannedNote title="多账号切换还在规划中">
            现在可以靠「定位预设」手动切换身份，但素材库、简报、用量仍属于同一份本机档案。
            真正的多账号需要把任务与预设绑定、并让历史列表按账号分组——那要动本地存储结构，
            先不假装已经有了。
          </PlannedNote>
        </div>
      </div>
    </ScrollArea>
  )
}

function Field({ label, value }: { label: string; value?: string }) {
  return (
    <div>
      <div className="text-[9px] uppercase tracking-wide" style={{ color: 'var(--muted-foreground)' }}>
        {label}
      </div>
      <div className="text-[11px] leading-relaxed">{value?.trim() || '—'}</div>
    </div>
  )
}

function TagField({
  label,
  values,
  mono,
  stack,
}: {
  label: string
  values?: string[]
  mono?: boolean
  stack?: boolean
}) {
  return (
    <div>
      <div className="text-[9px] uppercase tracking-wide" style={{ color: 'var(--muted-foreground)' }}>
        {label}
      </div>
      {values && values.length > 0 ? (
        stack ? (
          <ul className="mt-1 space-y-0.5">
            {values.map((value) => (
              <li
                key={value}
                className="truncate text-[9.5px] leading-relaxed"
                style={{ color: 'var(--foreground)' }}
                title={value}
              >
                · {value}
              </li>
            ))}
          </ul>
        ) : (
          <div className="mt-1 flex flex-wrap gap-1">
            {values.map((value) => (
              <span
                key={value}
                className={`rounded-sm border px-1.5 py-0.5 text-[9.5px] leading-none ${mono ? 'font-mono' : ''}`}
                style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}
              >
                {value}
              </span>
            ))}
          </div>
        )
      ) : (
        <div className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
          —
        </div>
      )}
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span style={{ color: 'var(--muted-foreground)' }}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  )
}
