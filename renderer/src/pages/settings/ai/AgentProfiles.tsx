import { useEffect, useRef, useState } from 'react'
import {
  Bot, Cable, CircleAlert, CircleCheck, FileText, FolderOpen, LoaderCircle, MessageSquareText, Network, Pencil, PlugZap, Plus,
  RefreshCw, Save, SlidersHorizontal, Sparkles, SquareTerminal, Trash2,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { DetectExternalAgents, ListExternalModels, SelectFolder } from '@/../bindings/mo-gallery-desktop/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { Slider } from '@/components/ui/slider'
import { inputClass, inputStyle } from '@/pages/settings/shared'
import { AiViewTabs } from './AiViewTabs'
import { Callout, Chip, Choice, Disclosure, IconTile, Panel, Row, RowGrid, Toggle } from './agent-ui'
import type { ChoiceOption } from './agent-ui'
import {
  AI_EXTERNAL_KINDS, AI_EXTERNAL_MODEL_SOURCE_LABELS, AI_EXTERNAL_PERMISSION_LABELS, describeExternalModelList,
  externalKindLabel, externalPermissionModes, normalizeAgentBackend, normalizeExternalKind, normalizeExternalPermissionMode,
} from './config'
import type {
  AiAgentBackend, AiAgentProfile, AiConfig, AiExternalKind, AiExternalModelList, AiExternalPermissionMode, AiSettingsView,
} from './config'

/** 左栏副标题：每种后端用它自己最有辨识度的信息 */
function agentSubtitle(agent: AiAgentProfile, aiConfig: AiConfig): string {
  if (agent.backend === 'dsh') return 'DSH Agent'
  if (agent.backend === 'external') return `${externalKindLabel(agent.external_kind)} · 本地 CLI`
  // 内建 Agent 不再持有自己的模型：模型一律由「模型源」的默认项决定，这里显示它。
  return aiConfig.default_model || '跟随模型源'
}

/** 后端图标 + 徽标短语：左栏、概要区、后端卡片三处共用同一套映射 */
function backendIcon(backend: string): LucideIcon {
  if (backend === 'dsh') return Cable
  if (backend === 'mastra') return Network
  if (backend === 'external') return SquareTerminal
  return Bot
}

function backendLabel(agent: AiAgentProfile): string {
  if (agent.backend === 'dsh') return 'DSH Agent'
  if (agent.backend === 'mastra') return 'Mastra'
  if (agent.backend === 'external') return externalKindLabel(agent.external_kind)
  return 'Built-in Agent'
}

/** 外部预设的非交互子命令，替掉卡片上那句长说明 */
const PRESET_COMMANDS: Record<AiExternalKind, string> = {
  'claude-code': 'claude -p',
  codex: 'codex exec',
  opencode: 'opencode run',
}

const PERMISSION_HINTS: Record<AiExternalPermissionMode, string> = {
  'read-only': '不能修改工作目录',
  'workspace-write': '只能改工作目录',
  'danger-full-access': '跳过沙箱与审批',
}

export function AgentProfiles({
  aiConfig,
  selectedAgentId,
  onSelect,
  onAdd,
  onRemove,
  onUpdate,
  onWorkspaceChange,
  onProfileBundlesChange,
  dirty,
  saving,
  onSave,
  view,
  onViewChange,
}: {
  aiConfig: AiConfig
  selectedAgentId: string | null
  onSelect: (id: string) => void
  onAdd: () => void
  onRemove: (id: string) => void
  onUpdate: (id: string, patch: Partial<AiAgentProfile>) => void
  onWorkspaceChange: (path: string) => void
  /** 每轮生成的 DSH profile 追加的插件 bundle（设置页按行编辑，保存时清理） */
  onProfileBundlesChange: (bundles: string[]) => void
  dirty: boolean
  saving: boolean
  onSave: () => void
  /** 左栏面板头：模型源 / Agent 视图切换（与 Agent 扩展页同款，只占左侧区域） */
  view: AiSettingsView
  onViewChange: (view: AiSettingsView) => void
}) {
  const agent = aiConfig.agents.find(item => item.id === selectedAgentId) ?? null
  const [detecting, setDetecting] = useState(false)
  const [detectNote, setDetectNote] = useState('')
  const [detectFailed, setDetectFailed] = useState(false)
  // 模型清单只用于填充下拉框：不落库、不缓存，preset 或可执行文件一变就重新取。
  const [modelList, setModelList] = useState<AiExternalModelList | null>(null)
  const [modelNote, setModelNote] = useState('')
  const [listing, setListing] = useState(false)
  const [customModel, setCustomModel] = useState(false)
  // 名称改在头部就地编辑（与模型源详情头部同一套交互），表单里不再单列一行。
  const [renaming, setRenaming] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const renameDoneRef = useRef<string | null>(null)
  const cancelRenameRef = useRef(false)

  // 切到另一个 Agent 时收起重命名；新建出来的（默认名「新 Agent」）直接打开，省一次点击。
  useEffect(() => {
    if (!agent || renameDoneRef.current === agent.id) return
    renameDoneRef.current = agent.id
    cancelRenameRef.current = false
    setNameDraft(agent.name)
    setRenaming(agent.name === '新 Agent')
  }, [agent])

  /** 名字为空就保持原名：Agent 必须有可读的名字，左栏、对话标题都靠它。 */
  const commitRename = () => {
    setRenaming(false)
    if (cancelRenameRef.current) {
      cancelRenameRef.current = false
      return
    }
    const next = nameDraft.trim()
    if (agent && next && next !== agent.name) onUpdate(agent.id, { name: next })
  }

  const externalKind = agent?.backend === 'external' ? agent.external_kind : null
  const externalExecutable = agent?.backend === 'external' ? agent.external_executable : ''
  const externalArgs = agent?.backend === 'external' ? agent.external_executable_args : null
  const externalArgsKey = externalArgs ? externalArgs.join('\u0000') : ''

  // 清单拉不全不是错误：Go 侧会把降级原因放进 detail，这里只展示，仍然允许手动输入。
  const loadModelList = async (kind: string, executable: string, args: string[]) => {
    try {
      const list = await ListExternalModels(kind, executable, args)
      return { list, note: describeExternalModelList(list) }
    } catch (error) {
      return { list: null, note: error instanceof Error ? error.message : String(error) }
    }
  }

  // 已经有可执行文件时自动读一次清单，用户打开设置页就能直接选模型。
  useEffect(() => {
    if (!externalKind || !externalExecutable) {
      setModelList(null)
      setModelNote('')
      setCustomModel(false)
      return
    }
    let cancelled = false
    setListing(true)
    setModelNote('')
    void loadModelList(externalKind, externalExecutable, externalArgs ?? []).then(result => {
      if (cancelled) return
      setModelList(result.list)
      setModelNote(result.note)
      setListing(false)
    })
    return () => { cancelled = true }
  }, [agent?.id, externalKind, externalExecutable, externalArgsKey])

  const refreshModels = () => {
    if (!externalKind || !externalExecutable) return
    setListing(true)
    setModelNote('')
    void loadModelList(externalKind, externalExecutable, externalArgs ?? []).then(result => {
      setModelList(result.list)
      setModelNote(result.note)
      setListing(false)
    })
  }

  // 清单里没有当前值时不能用下拉框（触发器只会显示 placeholder，看起来像被清空了），改回文本框。
  const modelChoices = externalKind ? (modelList?.models ?? []) : []
  const modelSourceCount = new Set(modelChoices.map(item => item.source ?? '')).size
  const modelSelectOptions = modelChoices.map(item => {
    const text = item.label && item.label !== item.id ? `${item.label} · ${item.id}` : item.id
    const sourceLabel = AI_EXTERNAL_MODEL_SOURCE_LABELS[item.source ?? ''] ?? item.source ?? ''
    return { value: item.id, label: modelSourceCount > 1 && sourceLabel ? `${text} · ${sourceLabel}` : text }
  })
  const currentModelInList = modelChoices.some(item => item.id === agent?.external_model)
  const showModelSelect = !customModel && modelChoices.length > 0 && (currentModelInList || !agent?.external_model)

  // 检测按当前预设匹配，所以这里始终只回填当前选中的那一个预设：
  // 否则点「检测」会把 codex 的路径写进 claude 的 Agent。
  const detectExternal = async () => {
    if (!agent) return
    setDetecting(true)
    setDetectNote('')
    setDetectFailed(false)
    try {
      const candidates = await DetectExternalAgents()
      const match = candidates.find(item => item.kind === agent.external_kind)
      if (!match?.available || !match.executable) {
        setDetectNote(match?.detail || `未在本机找到可用的 ${match?.label ?? agent.external_kind}；请确认它已安装并在 PATH 中`)
        setDetectFailed(true)
        return
      }
      onUpdate(agent.id, {
        external_executable: match.executable,
        external_executable_args: match.executableArgs ?? [],
      })
      setDetectNote(`已找到 ${match.label}${match.version ? `（${match.version}）` : ''}`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setDetecting(false)
    }
  }

  const presetChoices: ChoiceOption<AiExternalKind>[] = AI_EXTERNAL_KINDS.map(item => ({
    value: item.kind,
    label: item.label,
    description: PRESET_COMMANDS[item.kind],
  }))
  const permissionChoices: ChoiceOption<AiExternalPermissionMode>[] = agent?.backend === 'external'
    ? externalPermissionModes(agent.external_kind).map(mode => ({
      value: mode,
      label: AI_EXTERNAL_PERMISSION_LABELS[mode],
      description: PERMISSION_HINTS[mode],
    }))
    : []

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-64 shrink-0 flex-col overflow-hidden border-r bg-card" style={{ borderColor: 'var(--border)' }}>
        <div className="shrink-0 border-b p-3" style={{ borderColor: 'var(--border)' }}>
          <AiViewTabs view={view} onViewChange={onViewChange} />
        </div>
        <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-2">
          {aiConfig.agents.length === 0 ? (
            <div className="flex flex-col items-center gap-3 p-6 text-center">
              <IconTile icon={Bot} size="lg" active />
              <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>暂无 Agent，点击下方添加</p>
            </div>
          ) : (
            <div className="space-y-0.5">
              {aiConfig.agents.map(item => {
                const selected = selectedAgentId === item.id
                return (
                  <Button
                    key={item.id}
                    type="button"
                    variant="ghost"
                    size="default"
                    onClick={() => onSelect(item.id)}
                    className="h-auto w-full justify-start gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-secondary"
                    style={{ backgroundColor: selected ? 'var(--accent)' : 'transparent' }}
                  >
                    <IconTile icon={backendIcon(item.backend)} size="sm" tone={selected ? 'primary' : 'neutral'} active={selected} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium" style={{ color: selected ? 'var(--accent-foreground)' : 'var(--foreground)' }}>{item.name}</span>
                      </span>
                      <span className="mt-0.5 block truncate text-[10px]" style={{ color: selected ? 'color-mix(in srgb, var(--accent-foreground) 72%, transparent)' : 'var(--muted-foreground)' }}>
                        {agentSubtitle(item, aiConfig)}
                      </span>
                    </span>
                    <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: item.enabled ? '#4f9d69' : 'var(--muted-foreground)' }} />
                  </Button>
                )
              })}
            </div>
          )}
        </div>
        <div className="shrink-0 border-t p-3" style={{ borderColor: 'var(--border)' }}>
          <Button type="button" variant="outline" size="sm" onClick={onAdd} className="w-full justify-center px-3 text-xs">
            <Plus size={14} /> 添加 Agent
          </Button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {!agent ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6">
            <IconTile icon={Bot} size="lg" active />
            <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>创建 Agent 后配置模型角色</p>
            <Button type="button" variant="outline" size="sm" onClick={onAdd} className="px-3 text-xs">
              <Plus size={13} /> 添加 Agent
            </Button>
          </div>
        ) : (
          <>
            <div className="relative shrink-0 overflow-hidden border-b" style={{ borderColor: 'var(--border)' }}>
              <div
                className="pointer-events-none absolute inset-0"
                style={{ backgroundImage: 'linear-gradient(180deg, color-mix(in srgb, var(--primary) 7%, transparent), transparent 82%)' }}
              />
              {/* 56 = `AI_DETAIL_HEADER` 的 57 减掉外层这 1px 下边框：两层加起来与左栏头部同高。 */}
              <div className="relative flex h-[56px] items-center gap-3.5 px-6">
                <IconTile icon={backendIcon(agent.backend)} size="lg" tone="primary" active />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {renaming ? (
                      <Input
                        autoFocus
                        value={nameDraft}
                        onChange={event => setNameDraft(event.target.value)}
                        onBlur={commitRename}
                        onKeyDown={event => {
                          if (event.key === 'Enter') commitRename()
                          if (event.key === 'Escape') {
                            cancelRenameRef.current = true
                            setRenaming(false)
                          }
                        }}
                        className={`${inputClass} h-7 w-52 font-medium`}
                        style={inputStyle}
                        aria-label="Agent 名称"
                      />
                    ) : (
                      <>
                        {/* 内部 id 不占版面：它是配置键（对话绑定、上次使用记录都指向它），
                            用户看不到也改不了，只留作悬浮提示，排查配置时仍能读到。 */}
                        <h2 className="max-w-[22rem] truncate text-[15px] font-medium" title={agent.id} style={{ color: 'var(--foreground)' }}>
                          {agent.name || '未命名 Agent'}
                        </h2>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => {
                            cancelRenameRef.current = false
                            setNameDraft(agent.name)
                            setRenaming(true)
                          }}
                          className="shrink-0 rounded p-1"
                          style={{ color: 'var(--muted-foreground)' }}
                          aria-label="重命名 Agent"
                        >
                          <Pencil size={13} />
                        </Button>
                      </>
                    )}
                    <Chip tone="primary">{backendLabel(agent)}</Chip>
                    {agent.enabled ? null : <Chip>已停用</Chip>}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2.5">
                  <Toggle
                    checked={agent.enabled}
                    onChange={next => onUpdate(agent.id, { enabled: next })}
                    label="启用"
                  />
                  {dirty ? <span className="shrink-0 text-[10px]" style={{ color: '#b45309' }}>未保存</span> : null}
                  <span className="h-5 w-px" style={{ backgroundColor: 'var(--border)' }} />
                  <Button type="button" variant="outline" size="icon-sm" onClick={() => onRemove(agent.id)} title="删除 Agent" aria-label="删除 Agent" style={{ color: 'var(--destructive)' }}>
                    <Trash2 size={14} />
                  </Button>
                  <Button type="button" variant="default" size="sm" onClick={onSave} disabled={!dirty || saving} className="px-3.5 text-xs bg-primary text-primary-foreground">
                    {saving ? <LoaderCircle size={13} className="animate-spin" /> : <Save size={13} />}
                    保存
                  </Button>
                </div>
              </div>
            </div>

            <div className="custom-scrollbar min-h-0 flex-1 overflow-auto">
              <div className="space-y-4 px-6 py-6">
                <Panel icon={backendIcon(agent.backend)} title="身份与后端">
                  <Row
                    label="Agent 后端"
                    hint="Built-in 走桌面自带的模型循环；Mastra 由随包的 Node sidecar 执行，模型仍取桌面模型源；DSH 用随包的 DeepSeek Harness；本地 CLI 直接调用本机已安装的 Agent 程序。"
                  >
                    <Choice<AiAgentBackend>
                      ariaLabel="Agent 后端"
                      value={agent.backend}
                      onChange={value => onUpdate(agent.id, { backend: normalizeAgentBackend(value) } satisfies Partial<AiAgentProfile>)}
                      options={[
                        { value: 'builtin', label: 'Built-in Agent', description: '桌面自带的模型循环', icon: Bot },
                        { value: 'mastra', label: 'Mastra', description: 'Node sidecar · 桌面模型源', icon: Network },
                        { value: 'dsh', label: 'DSH Agent', description: '随包的 DeepSeek Harness', icon: Cable },
                        { value: 'external', label: '本地 CLI Agent', description: 'Claude Code · Codex · opencode', icon: SquareTerminal },
                      ]}
                    />
                  </Row>
                </Panel>

                {agent.backend === 'dsh' && (
                  <Panel icon={Cable} title="DSH Agent" subtitle="随包的 DeepSeek Harness">
                    <Row
                      label="工作目录"
                      align="inline"
                      hint="DSH 的沙箱边界就是这一个目录，它只能读写这里。优先级：对话在左栏选的落点 > 资源库工作区（用当前库根） > 这里 > 设置 · 「本地文章存放位置」。资源库目录不在沙箱内，DSH 读写不到——要越出这个目录得有一条授权通道，当前版本还没有。这一轮实际使用的目录会显示在回答上方。"
                    >
                      <Input value={aiConfig.dsh_workspace_root} onChange={event => onWorkspaceChange(event.target.value)} className={`${inputClass} min-w-0 flex-1`} style={inputStyle} placeholder="默认：本地文章存放位置" aria-label="DSH 工作目录" />
                      <Button type="button" variant="outline" size="icon-sm" title="选择工作目录" aria-label="选择工作目录" onClick={() => { void SelectFolder().then(path => { if (path) onWorkspaceChange(path) }).catch(error => toast.error(String(error))) }}><FolderOpen size={14} /></Button>
                    </Row>
                    <Row
                      label="附加插件包"
                      hint="每行一个 npm 包名，追加在随包 base + headless 两层之后；未安装的包会被 DSH 跳过、不影响该轮启动（当前版本不在界面上列出被跳过的包）。"
                    >
                      <Textarea
                        value={aiConfig.dsh_profile_bundles.join('\n')}
                        onChange={event => onProfileBundlesChange(event.target.value.split('\n'))}
                        rows={3}
                        className={inputClass.replace('h-8', 'min-h-16 py-2') + ' resize-y'}
                        style={inputStyle}
                        placeholder="dsh-free-search"
                        aria-label="DSH 附加插件包"
                      />
                    </Row>
                  </Panel>
                )}

                {agent.backend === 'external' && (
                  <>
                    <Panel
                      icon={PlugZap}
                      title="连接"
                      subtitle="先检测本机已安装的 CLI"
                      hint="直接调用本机已安装的 Agent 程序；登录状态与凭据沿用该 CLI 自己的配置，桌面端不保存它们的密钥。"
                    >
                      <Row label="预设" hint="切换预设会清掉已检测的路径，请重新点「检测」。">
                        <Choice<AiExternalKind>
                          ariaLabel="外部 Agent 预设"
                          value={agent.external_kind}
                          onChange={kind => {
                            onUpdate(agent.id, {
                              external_kind: normalizeExternalKind(kind),
                              external_executable: '',
                              external_executable_args: [],
                              external_permission_mode: normalizeExternalPermissionMode(kind, agent.external_permission_mode),
                            })
                          }}
                          options={presetChoices}
                        />
                      </Row>

                      <Row label="可执行文件">
                        {agent.external_executable ? (
                          detectNote && !detectFailed ? (
                            <Callout
                              tone="success"
                              icon={CircleCheck}
                              title={detectNote}
                              description={agent.external_executable}
                            />
                          ) : (
                            <Callout
                              tone="success"
                              icon={CircleCheck}
                              title={`${externalKindLabel(agent.external_kind)} 已配置`}
                              description={agent.external_executable}
                              action={(
                                <Button type="button" variant="outline" size="sm" onClick={() => { void detectExternal() }} disabled={detecting} className="px-3 text-xs">
                                  {detecting ? <LoaderCircle size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                                  重新检测
                                </Button>
                              )}
                            />
                          )
                        ) : detectNote && detectFailed ? (
                          <Callout
                            tone="warning"
                            icon={CircleAlert}
                            title={detectNote}
                            action={(
                              <Button type="button" variant="outline" size="sm" onClick={() => { void detectExternal() }} disabled={detecting} className="px-3 text-xs">
                                {detecting ? <LoaderCircle size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                                重试
                              </Button>
                            )}
                          />
                        ) : (
                          <Callout
                            tone="neutral"
                            icon={PlugZap}
                            title="尚未检测到本机的 CLI"
                            description="检测会扫描 PATH 与常见安装位置（npm/pnpm 全局、nvm、~/.local/bin、Homebrew）。"
                            action={(
                              <Button type="button" variant="outline" size="sm" onClick={() => { void detectExternal() }} disabled={detecting} className="px-3 text-xs">
                                {detecting ? <LoaderCircle size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                                检测
                              </Button>
                            )}
                          />
                        )}
                        <Disclosure label="手动指定路径与启动参数" defaultOpen={!agent.external_executable}>
                          <div className="space-y-3">
                            <Row
                              label="可执行文件"
                              hint="「检测」会扫描 PATH 与常见安装位置。Codex 这类 JS CLI 会同时填入解释器与入口脚本，两项都不为空才算配置完成。"
                            >
                              <Input
                                value={agent.external_executable}
                                onChange={event => onUpdate(agent.id, { external_executable: event.target.value })}
                                className={inputClass}
                                style={inputStyle}
                                placeholder="尚未检测"
                                aria-label="外部 Agent 可执行文件"
                              />
                            </Row>
                            <Row label="启动参数" hint="检测时由桌面端按预设填入；留空表示只有可执行文件本身。">
                              <p className="break-all font-mono text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                                {agent.external_executable_args.length > 0 ? agent.external_executable_args.join(' ') : '（无）'}
                              </p>
                            </Row>
                          </div>
                        </Disclosure>
                      </Row>
                    </Panel>

                    <Panel icon={SlidersHorizontal} title="运行" subtitle="模型与权限">
                      <Row
                        label="模型"
                        meta={modelChoices.length > 0 ? `${modelChoices.length} 个可选` : undefined}
                        hint="从该 CLI 自己的清单里选；清单拉不到、或要填清单外的别名时切到手动输入。留空使用它自己的默认模型。"
                        align="inline"
                      >
                        {showModelSelect ? (
                          <SelectDropdown
                            className="min-w-0 flex-1"
                            value={agent.external_model}
                            options={modelSelectOptions}
                            onChange={value => onUpdate(agent.id, { external_model: String(value) })}
                            placeholder="使用 CLI 默认模型"
                            clearLabel="使用 CLI 默认模型"
                            ariaLabel="外部 Agent 模型"
                          />
                        ) : (
                          <Input
                            value={agent.external_model}
                            onChange={event => onUpdate(agent.id, { external_model: event.target.value })}
                            className={`${inputClass} min-w-0 flex-1`}
                            style={inputStyle}
                            placeholder="使用 CLI 默认模型"
                            aria-label="外部 Agent 模型"
                          />
                        )}
                        <Button type="button" variant="outline" size="icon-sm" title="重新读取模型清单" aria-label="重新读取模型清单" disabled={listing || !externalExecutable} onClick={refreshModels}>
                          {listing ? <LoaderCircle size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                        </Button>
                      </Row>
                      {modelNote || modelChoices.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-2">
                          {modelNote ? <span className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>{modelNote}</span> : null}
                          {modelChoices.length > 0 ? (
                            <Button type="button" variant="link" size="xs" className="h-auto px-0 text-[11px] font-normal underline" style={{ color: 'var(--muted-foreground)' }} onClick={() => setCustomModel(value => !value)}>
                              {customModel ? `改用清单（${modelChoices.length} 个）` : '找不到想要的模型？手动输入'}
                            </Button>
                          ) : null}
                        </div>
                      ) : null}

                      <Row
                        label="权限模式"
                        hint={agent.external_kind === 'opencode'
                          ? 'opencode 只有 --auto 一档，没有分级沙箱，因此只提供两档。'
                          : '映射到该 CLI 自己的沙箱/审批开关；只读档下 CLI 不能修改工作目录。'}
                      >
                        <Choice<AiExternalPermissionMode>
                          ariaLabel="外部 Agent 权限模式"
                          value={agent.external_permission_mode}
                          onChange={value => onUpdate(agent.id, { external_permission_mode: normalizeExternalPermissionMode(agent.external_kind, value) })}
                          options={permissionChoices}
                        />
                      </Row>

                      {/* 工作目录不再是配置项：内建 Agent 本来就没有这个概念，外部 CLI
                          的目录按每一轮的使用场景解析（见 services/agent_runtime_service.go）。
                          这里只留一句说明，避免用户找不到原来那个输入框。 */}
                      <Row
                        label="工作目录"
                        hint="外部 CLI 的子进程工作目录按使用场景自动决定，不再在这里配置：资源库操作（AI 助手）用当前本地资源库目录，文章创作（叙事 / 博客编辑器）用文章工作区；两者都拿不到时用文章工作区。这一轮实际使用的目录会显示在回答上方。"
                      >
                        {/* 这段解释只留在 ⓘ 浮窗里。原先同一句话既写进 hint 又铺在页面上，
                            浮窗等于白做，还把下面几行整体往下推。页面上只留状态值。 */}
                        <span className="text-[12px]" style={{ color: 'var(--muted-foreground)' }}>
                          跟随使用场景自动切换
                        </span>
                      </Row>
                    </Panel>
                  </>
                )}

                <Panel icon={MessageSquareText} title="行为与限制">
                  <Row label="系统提示词" hint="用于定义 Agent 的长期角色和输出约束。">
                    <Textarea value={agent.system_prompt} onChange={event => onUpdate(agent.id, { system_prompt: event.target.value })} rows={7} className={inputClass.replace('h-8', 'min-h-32 py-2') + ' resize-y'} style={inputStyle} placeholder="例如：你是一个严谨的摄影编辑助手……" aria-label="系统提示词" />
                  </Row>
                  {(agent.backend === 'builtin' || agent.backend === 'mastra') && (
                    // 两个标量并排：铺满整行时滑杆会拉到 1400px 宽，
                    // 和同一面板里的大段文本混在一起读不出层级（模型源页「连接」也是两列）。
                    // 两者都是「在一个区间里挑一个值」，所以用滑杆而不是数字输入框：
                    // 当前值钉在右端，拖动时即时可见，不用先选中再敲键。
                    <RowGrid>
                      <Row flush label="最大步骤数" hint="限制一次任务中的工具循环次数，范围 1–32。">
                        <div className="flex items-center gap-3">
                          <Slider
                            min={1} max={32} step={1}
                            value={[agent.max_steps]}
                            onValueChange={([value]) => onUpdate(agent.id, { max_steps: value })}
                            aria-label="最大步骤数"
                            className="min-w-0 flex-1" />
                          <span className="w-6 shrink-0 text-right text-[12px] tabular-nums" style={{ color: 'var(--foreground)' }}>{agent.max_steps}</span>
                        </div>
                      </Row>
                      <Row flush label="温度" hint="范围 0–2，数值越高输出越有变化。">
                        <div className="flex items-center gap-3">
                          <Slider
                            min={0} max={2} step={0.1}
                            value={[agent.temperature]}
                            // Radix 的 0.1 步长会给出 0.30000000000000004 这类值，落库前先圆到一位小数。
                            onValueChange={([value]) => onUpdate(agent.id, { temperature: Math.round(value * 10) / 10 })}
                            aria-label="温度"
                            className="min-w-0 flex-1" />
                          <span className="w-6 shrink-0 text-right text-[12px] tabular-nums" style={{ color: 'var(--foreground)' }}>{agent.temperature.toFixed(1)}</span>
                        </div>
                      </Row>
                    </RowGrid>
                  )}
                </Panel>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
