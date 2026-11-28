/**
 * 临时预览：「系统设置 · 个人画像」的版式核对。
 *
 * 套真实的 `SettingsPane`（左导航）与 `PersonalProfileTab`（正文），只把数据层
 * 换成内存实现、把「从文章生成」换成一次假的归纳结果 —— 浏览器里没有 Wails 宿主，
 * 真绑定调不通。
 *
 * URL 参数：
 *   ?theme=dark|light
 *   &empty=1   从空画像开始（看首次进入的状态）
 *
 * 核对完成后本文件与 personal-profile-preview.html 一起删除。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import React, { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'

import { PageHeader } from '@/components/layout/PageHeader'
import { ThemeAppearance } from '@/contexts/ThemeContext'
import { usePreferences } from '@/store/preferences'
import { PersonalProfileTab } from '@/pages/settings/PersonalProfileTab'
import { SettingsPane } from '@/pages/settings/SettingsPane'
import { TAB_GROUPS, type Tab } from '@/pages/settings/tabs'
import type { PersonalProfileDTO, PersonalProfileInput } from '@/types/service-models'
import type { GenerateProfileOptions, GeneratedProfile } from '@/lib/profile/generate'
import type { PersonalProfileStore } from '@/lib/profile/profile-store'
import '../index.css'

usePreferences.persist.setOptions({ name: 'mo-gallery-profile-preview' })

const params = new URLSearchParams(window.location.search)
usePreferences.setState({ theme: params.get('theme') === 'dark' ? 'dark' : 'light' })
const START_EMPTY = params.get('empty') === '1'

const NOW = new Date()
const DAY_AGO = new Date(NOW.getTime() - 24 * 60 * 60 * 1000).toISOString()

function initialProfile(): PersonalProfileDTO {
  if (START_EMPTY) {
    return {
      id: 'default',
      displayName: '',
      headline: '',
      audience: '',
      topics: [],
      tone: '',
      bio: '',
      source: '',
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    }
  }
  return {
    id: 'default',
    displayName: '林一',
    headline: '用数据讲城市商业的独立作者',
    audience: '关注街区与小店经营的 25–40 岁读者，多是店主、选址的人与城市观察爱好者',
    topics: ['城市商业', '独立书店', '老街区改造', '小店账本'],
    tone: '克制、具体、少形容词；先给结论，再用两到三组数字支撑',
    bio: [
      '写了三年老街区观察，习惯先把账算清楚再下判断，不写「氛围感」式的探店。',
      '',
      '常用材料：店主自述的流水区间、街区改造前后的租金、平台公开的客流与推荐数据。材料不够时明说缺口，不拿推测填空。',
      '',
      '不做什么：不接软文、不做纯情绪向内容、不写没有实地走访的「城市指南」。',
    ].join('\n'),
    source: 'articles',
    sourceMeta: {
      articleCount: 8,
      titles: [
        '老城区改造三年后：第一批搬回来的店主在做什么',
        '一杯 18 元的咖啡，在县城怎么活下来',
        '城市漫步路线为什么越来越像',
        '独立书店的「非书业务」能做到多大',
        '社区商业更新：一条街的业态组合怎么定',
      ],
      model: 'qwen3-max',
    },
    generatedAt: DAY_AGO,
    createdAt: DAY_AGO,
    updatedAt: DAY_AGO,
  }
}

function createStore(): PersonalProfileStore {
  let current = initialProfile()
  return {
    get: async () => ({ ...current }),
    save: async (input: PersonalProfileInput) => {
      const now = new Date().toISOString()
      current = {
        ...current,
        displayName: input.displayName,
        headline: input.headline,
        audience: input.audience,
        topics: input.topics ?? [],
        tone: input.tone,
        bio: input.bio,
        source: input.source,
        sourceMeta: input.sourceMeta ?? current.sourceMeta,
        generatedAt: input.generatedAt ?? current.generatedAt,
        updatedAt: now,
      }
      return { ...current }
    },
  }
}

/** 假归纳：模拟读文章 + 生成耗时，返回一份结果让「生成 → 填表 → 保存」能点通。 */
async function fakeGenerate(options: GenerateProfileOptions = {}): Promise<GeneratedProfile> {
  options.onProgress?.('读取文章列表…')
  await new Promise((resolve) => setTimeout(resolve, 500))
  options.onProgress?.('阅读第 2/4 篇正文…')
  await new Promise((resolve) => setTimeout(resolve, 600))
  options.onProgress?.('让本机模型归纳画像…')
  await new Promise((resolve) => setTimeout(resolve, 700))
  return {
    displayName: '林一',
    headline: '用账本讲城市小店怎么活下来的作者',
    audience: '想开店或正在开店的人，以及关注街区变化的城市观察者',
    topics: ['小店经营', '街区商业', '独立书店', '租金与客流'],
    tone: '先给结论、再摆数字，句子短，少形容词',
    bio: [
      '长期写城市里的小店：怎么算账、怎么选位置、怎么在租金上涨时活下来。',
      '',
      '多数素材来自店主自述与公开数据，习惯把「不知道」写出来，而不是用形容词补齐。',
      '',
      '不做探店软文，也不写没有实地走访的路线推荐。',
    ].join('\n'),
    meta: {
      articleCount: 8,
      titles: [
        '老城区改造三年后：第一批搬回来的店主在做什么',
        '一杯 18 元的咖啡，在县城怎么活下来',
        '城市漫步路线为什么越来越像',
        '独立书店的「非书业务」能做到多大',
        '社区商业更新：一条街的业态组合怎么定',
      ],
      model: 'qwen3-max',
      generatedAt: new Date().toISOString(),
    },
  }
}

function Preview() {
  const [tab, setTab] = useState<Tab>('personal-profile')
  const store = useMemo(createStore, [])

  return (
    <div className="flex h-screen flex-col" style={{ backgroundColor: 'var(--background)' }}>
      <PageHeader title="系统设置" description="预览：个人画像（数据为手写示例）" />
      <SettingsPane groups={TAB_GROUPS} activeTab={tab} onSelectTab={setTab}>
        <ScrollArea className="min-h-0 flex-1" contentClassName="p-6" orientation="both">
          <PersonalProfileTab store={store} generate={fakeGenerate} />
        </ScrollArea>
      </SettingsPane>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeAppearance />
    <Preview />
  </React.StrictMode>,
)
