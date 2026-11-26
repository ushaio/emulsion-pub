// 系统设置 · 模型配置状态（加载 / 脏值 / 保存 / 模型源与模型增删改）

import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import { broadcastDataRevision, getDataRevision } from '@/lib/cache/data-revision'
import { useAiConfigStore } from '@/store/ai-config'
import {GetAiConfig, GetStoryAiProviderModels, SearchWeb, UpdateAiConfig} from '@/../bindings/mo-gallery-desktop/app'
import * as wailsConfig from '@/../bindings/mo-gallery-desktop/config/models'
import { getErrorMessage } from '@/pages/settings/shared'
import {
  fetchCatalog,
  lookupSpecs,
  specToCapabilities,
  type CatalogProviderOption,
  type CatalogStatus,
  type ModelSpec,
} from './catalog'
import {
  aiSearchProblem,
  buildAiConfigPayload,
  createEmptyAgent,
  createEmptyAiProvider,
  emptyAiConfig,
  findAiSearchProvider,
  isModelUnconfigured,
  normalizeAiConfig,
  readSelectedAiProvider,
  writeSelectedAiProvider,
  type AiCapabilityKey,
  type AiConfig,
  type AiAgentProfile,
  type AiProviderConfig,
  type AiSearchConfig,
} from './config'
import * as mutate from './mutations'

export function useAiConfig() {
  const [aiConfig, setAiConfig] = useState<AiConfig>(emptyAiConfig)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [fetchingProvider, setFetchingProvider] = useState<string | null>(null)
  const [modelCandidates, setModelCandidates] = useState<Record<string, string[]>>({})
  const [selectedProvider, setSelectedProvider] = useState<string | null>(readSelectedAiProvider())
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null)
  // 最近一次加载/保存的规范化配置快照，用于脏状态判断
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null)
  // 同一份快照的对象引用：切换模型源时要按它把表单还原（见 selectProvider）
  const savedConfigRef = useRef<AiConfig | null>(null)
  // models.dev 官方规格：模型源 → 模型名 → 规格。用于「自动/手动」标识与参考信息展示
  const [specs, setSpecs] = useState<Record<string, Record<string, ModelSpec>>>({})
  const [catalogProviders, setCatalogProviders] = useState<CatalogProviderOption[]>([])
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(null)
  const [autoFilling, setAutoFilling] = useState(false)
  // 已发起过查询的 `模型源:模型名`，避免对同一模型（含未命中的）重复请求
  const attemptedRef = useRef<Record<string, boolean>>({})

  /** 记下「已保存」的基线：脏状态判断与切换模型源时的还原都以它为准。 */
  const markSaved = (config: AiConfig) => {
    savedConfigRef.current = config
    setSavedSnapshot(JSON.stringify(buildAiConfigPayload(config)))
  }

  /**
   * 落盘成功后统一收尾：更新基线 + 广播「AI 配置域失效」。
   *
   * AI 配置有多个读者（AI 助手页、悬浮球、zine 设计助手、首页交接、用量统计），
   * 它们各自在挂载时读一次就缓着，只有设置页知道自己刚改过——所以失效信号必须由写入方发。
   * 用 broadcast 而不是本地 bump：多窗口时（如独立设置窗口）别的窗口也要重读。
   *
   * 只发 'ai-config'，不发 'settings'：后者是设置页站点配置的骨架判据（SettingsPage
   * 用 token+settingsRevision 作 configKey），复用同一个键会让保存 AI 配置时整个设置页
   * 重新拉一遍并闪一遍骨架——用户看到的「页面重新加载了」。
   */
  const selfBumpRevisionRef = useRef<number | null>(null)
  const currentRevisionSum = () => getDataRevision('settings') + getDataRevision('ai-config')
  const markPersisted = (config: AiConfig, payload: unknown) => {
    savedConfigRef.current = config
    setSavedSnapshot(JSON.stringify(payload))
    broadcastDataRevision('ai-config')
    // 记下这次 bump 后的版本号：这次失效是本页自己造成的，加载 effect 见到它就跳过
    // （重读只会把刚保存的表单换成 Go 侧的规范化副本）；外部写入的版本号对不上，照常重读。
    selfBumpRevisionRef.current = currentRevisionSum()
    // 推给共享状态：AI 对话页、悬浮球、zine、生图页等读者都订阅它，
    // 保存完当场读到的就是这份新配置，不用等各自重读一次 IPC。
    // 必须放在 broadcast 之后：applySaved 记的是广播后的版本号。
    useAiConfigStore.getState().applySaved(config)
  }

  const aiConfigRevision = useDataRevision('settings', 'ai-config')
  useCachedPageEffect(() => {
    // 自己发的那次失效：本页状态已是权威值，跳过重读（否则刚填完的表单会被换掉）。
    if (selfBumpRevisionRef.current !== null && aiConfigRevision === selfBumpRevisionRef.current) {
      selfBumpRevisionRef.current = null
      return
    }
    // 只在首次进入时显示骨架：外部失效时界面上已经有内容，再切一次骨架只会闪一下。
    if (!savedConfigRef.current) setLoading(true)
    void GetAiConfig()
      .then(result => {
        const normalized = normalizeAiConfig(result)
        setAiConfig(normalized)
        markSaved(normalized)
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [aiConfigRevision])

  // 目录概览随设置页加载一次；不可用时静默降级为纯手动配置
  useEffect(() => {
    let cancelled = false
    void fetchCatalog().then(({ providers, status }) => {
      if (cancelled) return
      setCatalogProviders(providers)
      setCatalogStatus(status)
    })
    return () => { cancelled = true }
  }, [])

  const dirty = useMemo(() => (
    savedSnapshot !== null && JSON.stringify(buildAiConfigPayload(aiConfig)) !== savedSnapshot
  ), [aiConfig, savedSnapshot])

  const providerIds = Object.keys(aiConfig.providers).sort()
  // 选中项跟随数据变化：删除/重命名后自动回退到第一个可用模型源
  const selectedId = selectedProvider && aiConfig.providers[selectedProvider]
    ? selectedProvider
    : providerIds[0] ?? null
  const selectedAgentId = selectedAgent && aiConfig.agents.some(agent => agent.id === selectedAgent)
    ? selectedAgent
    : aiConfig.default_agent_id || aiConfig.agents[0]?.id || null

  // 选中模型源持久化（与胶卷页视图偏好一致：跨页面/重启保留）
  useEffect(() => {
    writeSelectedAiProvider(selectedId)
  }, [selectedId])

  const updateProvider = (providerId: string, patch: Partial<AiProviderConfig>) => {
    setAiConfig(prev => ({
      ...prev,
      providers: { ...prev.providers, [providerId]: { ...prev.providers[providerId], ...patch } },
    }))
  }

  /**
   * 左列表切换条目时丢掉未保存的改动，右侧表单回到「已存值」。
   *
   * 每个条目是一张独立表单，不应该出现「切到下一条，还挂着上一条的未保存改动」：
   * 那会让头部一直显示「未保存」，也让「我到底改了谁」变得含混。草稿只有一份
   * （整个 AiConfig），所以这里按分区把草稿还原成最近一次落盘的基线：
   * - `providers`：模型源（连接、模型清单）
   * - `agents`：Agent 的档案字段（名称/后端/模型/提示词/步数/温度）；`default_agent_id`
   *   是列表级设置（「设为默认」），不属于某一项的档案，切换时不回退
   * - `prompts`：各条提示词的覆盖文案
   *
   * 只还原「已落盘过」的项，本次新建、还没保存过的条目保留，否则「添加模型源 / 添加 Agent」
   * 之后切一下就不见了。重命名与新建走各自的入口，不经过这里。
   */
  const restoreFromSaved = (section: 'providers' | 'agents' | 'prompts') => {
    const saved = savedConfigRef.current
    if (!saved) return
    setAiConfig(prev => {
      if (section === 'providers') {
        const providers: Record<string, AiProviderConfig> = { ...prev.providers }
        for (const id of Object.keys(prev.providers)) {
          const persisted = saved.providers[id]
          if (persisted) providers[id] = JSON.parse(JSON.stringify(persisted)) as AiProviderConfig
        }
        return { ...prev, providers }
      }
      if (section === 'agents') {
        const agents = prev.agents.map(agent => {
          const persisted = saved.agents.find(item => item.id === agent.id)
          return persisted ? (JSON.parse(JSON.stringify(persisted)) as AiAgentProfile) : agent
        })
        return { ...prev, agents }
      }
      return { ...prev, prompts: { ...saved.prompts } }
    })
  }

  const selectProvider = (next: string | null) => {
    // 与当前选中项比较（selectedProvider 可能在删除/重命名后与派生值脱节）
    if (next !== selectedId) restoreFromSaved('providers')
    setSelectedProvider(next)
  }

  const selectAgent = (next: string | null) => {
    if (next !== selectedAgentId) restoreFromSaved('agents')
    setSelectedAgent(next)
  }

  /**
   * 自动填入：查询官方规格并写进配置。
   * `models` 省略时处理该模型源下全部模型；`overwrite` 为 true 时无视既有配置强制按目录填充
   * （用于「按目录重新填充」与单行「恢复自动」）。
   */
  const autoFillSpecs = async (providerId: string, models?: string[], overwrite = false): Promise<number> => {
    const provider = aiConfig.providers[providerId]
    if (!provider) return 0
    const targets = (models ?? provider.models).map(model => model.trim()).filter(Boolean)
    if (targets.length === 0) return 0

    setAutoFilling(true)
    try {
      const found = await lookupSpecs(provider, targets)
      if (found.size === 0) return 0

      // 记录规格供 UI 判定「自动/手动」与展示参考信息
      setSpecs(prev => ({
        ...prev,
        [providerId]: { ...(prev[providerId] ?? {}), ...Object.fromEntries(found) },
      }))

      setAiConfig(prev => {
        const current = prev.providers[providerId]
        if (!current) return prev
        const applicable = new Map<string, ReturnType<typeof specToCapabilities>>()
        for (const [model, spec] of found) {
          // 非强制模式下只填「尚未配置过」的模型，避免覆盖用户的手动修改
          if (!overwrite && !isModelUnconfigured(current, model)) continue
          applicable.set(model, specToCapabilities(spec))
        }
        if (applicable.size === 0) return prev
        return mutate.applySpecs(prev, providerId, applicable)
      })
      return found.size
    } finally {
      setAutoFilling(false)
    }
  }


  /**
   * 手动输入的模型名确认后自动填入官方参数（onBlur / Enter 触发）。
   * 不用防抖猜测输入结束：明确的确认动作比定时器可靠，也不会对中间态发请求。
   */
  const commitModelName = (providerId: string, model: string) => {
    const modelName = model.trim()
    if (!modelName) return
    const key = `${providerId}:${modelName}`
    if (attemptedRef.current[key] === true) return
    attemptedRef.current[key] = true
    void autoFillSpecs(providerId, [modelName])
  }

  // 「默认对话模型」已从设置页下线：对话页新开一轮沿用上一次选的模型（store/preferences
  // 的 lastUsedModelId），配置里的 default_model 只作为兜底保留，不再由界面改写。
  const setDefaultImageModel = (value: string) => setAiConfig(prev => ({ ...prev, default_image_model: value }))

  const updateAgent = (agentId: string, patch: Partial<AiAgentProfile>) => {
    setAiConfig(prev => ({
      ...prev,
      agents: prev.agents.map(agent => agent.id === agentId ? { ...agent, ...patch } : agent),
    }))
  }

  const addAgent = (): string => {
    let index = aiConfig.agents.length + 1
    let id = `agent${index}`
    while (aiConfig.agents.some(agent => agent.id === id)) {
      index += 1
      id = `agent${index}`
    }
    setAiConfig(prev => ({ ...prev, agents: [...prev.agents, createEmptyAgent(id)], default_agent_id: prev.default_agent_id || id }))
    setSelectedAgent(id)
    return id
  }

  const removeAgent = (agentId: string) => {
    setAiConfig(prev => {
      const agents = prev.agents.filter(agent => agent.id !== agentId)
      const defaultAgentId = prev.default_agent_id === agentId ? (agents[0]?.id || '') : prev.default_agent_id
      return { ...prev, agents, default_agent_id: defaultAgentId }
    })
    setSelectedAgent(prev => prev === agentId ? null : prev)
  }

  /** 重命名模型源；标识为空/重复时返回 false，由调用方提示 */
  const renameProvider = (oldId: string, nextId: string): boolean => {
    const id = nextId.trim()
    if (!id || id === oldId) return true
    if (aiConfig.providers[id]) return false
    setAiConfig(prev => mutate.renameProvider(prev, oldId, id))
    setModelCandidates(prev => {
      const { [oldId]: candidates, ...rest } = prev
      return candidates ? { ...rest, [id]: candidates } : rest
    })
    setSelectedProvider(id)
    return true
  }

  /** 新建模型源并选中，返回其标识（调用方据此进入标识编辑态） */
  const addProvider = (): string => {
    let index = providerIds.length + 1
    let providerId = `provider${index}`
    while (aiConfig.providers[providerId]) {
      index += 1
      providerId = `provider${index}`
    }
    setAiConfig(prev => ({
      ...prev,
      providers: { ...prev.providers, [providerId]: createEmptyAiProvider() },
    }))
    setSelectedProvider(providerId)
    return providerId
  }

  const removeProvider = (providerId: string) => {
    setAiConfig(prev => mutate.removeProvider(prev, providerId))
    setModelCandidates(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== providerId)))
  }

  const updateModel = (providerId: string, index: number, value: string) => {
    setAiConfig(prev => mutate.renameModel(prev, providerId, index, value))
  }

  const updateContextWindow = (providerId: string, model: string, rawValue: string) => {
    setAiConfig(prev => mutate.setContextWindow(prev, providerId, model, rawValue))
  }

  const updateMaxOutputTokens = (providerId: string, model: string, rawValue: string) => {
    setAiConfig(prev => mutate.setMaxOutputTokens(prev, providerId, model, rawValue))
  }

  const removeModel = (providerId: string, index: number) => {
    setAiConfig(prev => mutate.removeModel(prev, providerId, index))
  }

  const toggleCapability = (providerId: string, model: string, capability: AiCapabilityKey, enabled: boolean) => {
    setAiConfig(prev => mutate.toggleCapability(prev, providerId, model, capability, enabled))
  }

  /** 追加一行空白模型输入 */
  const addModel = (providerId: string) => {
    setAiConfig(prev => {
      const provider = prev.providers[providerId]
      return { ...prev, providers: { ...prev.providers, [providerId]: { ...provider, models: [...provider.models, ''] } } }
    })
  }

  /**
   * 从服务发现结果添加模型（已存在时忽略），并立即按官方参数填入。
   * 这里模型名是确定的，不需要等待输入结束，直接查询。
   */
  const addModels = (providerId: string, names: string[]) => {
    setAiConfig(prev => mutate.appendModels(prev, providerId, names))
    const added = names.map(name => name.trim()).filter(Boolean)
    if (added.length === 0) return
    for (const model of added) attemptedRef.current[`${providerId}:${model}`] = true
    void autoFillSpecs(providerId, added)
  }

  /** 更新一条提示词的覆盖值。写成默认文案即等于「恢复默认」——保存时 normalizePrompts 会把它丢掉。 */
  const updatePrompt = (id: string, text: string) => {
    setAiConfig(previous => ({ ...previous, prompts: { ...previous.prompts, [id]: text } }))
  }

  /** 网络搜索通道：整块替换（字段少，没必要逐个 setter） */
  const setSearch = (patch: Partial<AiSearchConfig>) => {
    setAiConfig(previous => ({ ...previous, search: { ...previous.search, ...patch } }))
  }

  const [enablingSearch, setEnablingSearch] = useState(false)

  /**
   * 启用 / 停用网络搜索通道（传空串即关闭），**立即落盘**。
   *
   * 为什么不像凭据那样等「保存」：启用是一件「现在起就生效」的决定，用户点下按钮
   * 期待的是当场能看到 AI 会联网；而 SearchWeb 在 Go 侧读的是已保存的配置，若把
   * 这次改动留在草稿里，按钮就等于没起作用（这与设置页其它字段「改完点保存」的
   * 习惯并不冲突：那些是参数，这个是开关）。
   *
   * 整份 AI 配置一起写：UpdateAiConfig 本来就是整份落盘，顺带把同一页里改了一半的
   * Key / 条数一起存下，用户点「启用」之后不会又看到「未保存」。
   */
  const setSearchEnabled = async (provider: string) => {
    if (provider === aiConfig.search.provider) return
    setEnablingSearch(true)
    try {
      const next: AiConfig = { ...aiConfig, search: { ...aiConfig.search, provider } }
      const payload = buildAiConfigPayload(next)
      await UpdateAiConfig(wailsConfig.AIConfig.createFrom(payload))
      setAiConfig(next)
      markPersisted(next, payload)
      const label = findAiSearchProvider(provider)?.label
      // 没配齐也允许启用（先开通、再补 Key 是合理顺序），但不能说成「已经能搜」。
      const problem = aiSearchProblem(next.search)
      if (label && problem) toast.warning(`已启用「${label}」，但暂时还不能用：${problem}`)
      else if (label) toast.success(`已启用「${label}」，AI 现在可以联网检索`)
      else toast.success('已关闭网络搜索')
    } catch (error: unknown) {
      toast.error('切换通道失败: ' + getErrorMessage(error))
    } finally {
      setEnablingSearch(false)
    }
  }

  const [testingSearch, setTestingSearch] = useState(false)

  /**
   * 试搜一次，验证通道与密钥是否真的能出网。
   *
   * 必须先落盘再测：SearchWeb 在 Go 侧读的是已保存的配置，不保存就测等于在测上一次的设置，
   * 用户改完 Key 点测试却仍然失败，只会以为是 Key 不对。
   */
  const testSearch = async () => {
    const problem = aiSearchProblem(aiConfig.search)
    if (problem) {
      toast.error(problem)
      return
    }
    setTestingSearch(true)
    try {
      const payload = buildAiConfigPayload(aiConfig)
      await UpdateAiConfig(wailsConfig.AIConfig.createFrom(payload))
      markPersisted(aiConfig, payload)
      const result = await SearchWeb('Emulsion Desktop 桌面应用')
      const hitCount = result?.hits?.length ?? 0
      if (hitCount === 0) toast.warning('通道通了，但这次没有返回结果，换个关键词再试')
      else toast.success(`通道可用：返回 ${hitCount} 条结果`)
    } catch (error: unknown) {
      toast.error('测试失败: ' + getErrorMessage(error))
    } finally {
      setTestingSearch(false)
    }
  }

  const save = async () => {
    setSaving(true)
    try {
      const payload = buildAiConfigPayload(aiConfig)
      await UpdateAiConfig(wailsConfig.AIConfig.createFrom(payload))
      markPersisted(aiConfig, payload)
      toast.success('配置已保存')
    } catch (error: unknown) {
      toast.error('保存失败: ' + getErrorMessage(error))
    } finally { setSaving(false) }
  }

  /** 按目录重新填充整个模型源：强制覆盖，包含用户手动改过的模型 */
  const refillFromCatalog = async (providerId: string) => {
    const provider = aiConfig.providers[providerId]
    if (!provider) return
    const models = provider.models.map(model => model.trim()).filter(Boolean)
    if (models.length === 0) {
      toast.error('请先添加模型')
      return
    }
    for (const model of models) attemptedRef.current[`${providerId}:${model}`] = true
    const matched = await autoFillSpecs(providerId, models, true)
    if (matched === 0) toast.error('目录中没有匹配到这些模型')
    else toast.success(`已按官方参数填充 ${matched} 个模型`)
  }

  /** 单行恢复自动：清空手动值后重新按目录填充 */
  const restoreModelAuto = async (providerId: string, model: string) => {
    const modelName = model.trim()
    if (!modelName) return
    setAiConfig(prev => mutate.clearModelSpec(prev, providerId, modelName))
    attemptedRef.current[`${providerId}:${modelName}`] = true
    const matched = await autoFillSpecs(providerId, [modelName], true)
    if (matched === 0) toast.error(`目录中没有「${modelName}」，已清空手动参数`)
  }

  /** 切换该模型源对应的 models.dev 模型源，并按新归属重新查询 */
  const setCatalogProvider = (providerId: string, catalogProviderId: string) => {
    updateProvider(providerId, { catalog_provider: catalogProviderId })
    // 归属变化会改变匹配结果，清掉查询记录让自动填入重新评估
    const prefix = `${providerId}:`
    for (const key of Object.keys(attemptedRef.current)) {
      if (key.startsWith(prefix)) delete attemptedRef.current[key]
    }
    setSpecs(prev => {
      const { [providerId]: _dropped, ...rest } = prev
      return rest
    })
  }

  /** 手动刷新目录缓存 */
  const refreshCatalog = async () => {
    const { providers, status } = await fetchCatalog(true)
    setCatalogProviders(providers)
    setCatalogStatus(status)
    if (status.available) toast.success(`模型目录已更新（${status.modelCount} 个模型）`)
    else toast.error(status.error || '模型目录刷新失败')
  }

  /** 获取模型：先保存当前配置，再从该模型源拉取可用模型列表 */
  const fetchModels = async (providerId: string) => {
    const provider = aiConfig.providers[providerId]
    if (!provider?.base_url || !provider?.api_key) {
      toast.error('请先填写 API 地址和 Key')
      return
    }
    setFetchingProvider(providerId)
    try {
      const payload = buildAiConfigPayload(aiConfig)
      await UpdateAiConfig(wailsConfig.AIConfig.createFrom(payload))
      // 这次也落盘了，基线跟着走，否则切换模型源时会把这些值还原掉
      markPersisted(aiConfig, payload)
      const result = await GetStoryAiProviderModels(providerId)
      const list = result?.models
        ?.map(model => model.model || String(model.id || '').split(':').slice(1).join(':'))
        .filter(Boolean) || []
      setModelCandidates(prev => ({ ...prev, [providerId]: list }))
      toast.success(`获取到 ${list.length} 个模型`)
    } catch (error: unknown) {
      toast.error('获取模型失败: ' + getErrorMessage(error))
    } finally { setFetchingProvider(null) }
  }

  return {
    aiConfig,
    providerIds,
    selectedId,
    selectProvider,
    candidates: selectedId ? (modelCandidates[selectedId] ?? []) : [],
    loading,
    saving,
    dirty,
    fetchingProvider,
    updateProvider,
    setDefaultImageModel,
    selectedAgentId,
    selectAgent,
    // 提示词列表的选中项住在 PromptProfiles 里，切换时由它回调这里还原草稿
    restorePrompts: () => restoreFromSaved('prompts'),
    updateAgent,
    updatePrompt,
    setSearch,
    setSearchEnabled,
    enablingSearch,
    testSearch,
    testingSearch,
    addAgent,
    removeAgent,
    renameProvider,
    addProvider,
    removeProvider,
    updateModel,
    updateContextWindow,
    updateMaxOutputTokens,
    removeModel,
    toggleCapability,
    addModel,
    addModels,
    save,
    fetchModels,
    // models.dev 官方参数
    commitModelName,
    specs: selectedId ? (specs[selectedId] ?? {}) : {},
    catalogProviders,
    catalogStatus,
    autoFilling,
    refillFromCatalog,
    restoreModelAuto,
    setCatalogProvider,
    refreshCatalog,
  }
}

export type AiConfigController = ReturnType<typeof useAiConfig>
