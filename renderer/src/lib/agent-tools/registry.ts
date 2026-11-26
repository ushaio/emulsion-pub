/**
 * 工具执行器的注册表。
 *
 * 目标很具体：让「有哪些工具」与「谁能执行它」成为两份可以机械对账的清单。
 * 目录来自 catalog.json（模型看到什么），执行器来自 `executors/*`（渲染层能做什么），
 * 两边都按工具名索引；中间不再有第三个 switch 语句需要人工同步。
 */

import { AGENT_TOOL_CATALOG } from './catalog.generated'
import type { AgentToolExecutor, AgentToolScene } from './types'

/**
 * 这条工具改动用户内容时，用户在哪里看到/拦住它。声明它不是为了运行时分支，而是因为
 * 三个场景的确认语义本来就不同（article 走差异浮窗、zine 走可撤销改动集、editor 直接
 * 落笔无确认），以前这些差别只写在描述文字里，代码里看不出来。
 */
export type AgentToolMutation =
  /** 只读，不改任何东西。 */
  | 'none'
  /** 改动要用户点确认才落盘（差异浮窗 / 预览卡）。 */
  | 'user-confirmed'
  /** 改动以「一个可整批撤销的改动集」提交，事后可撤。 */
  | 'undoable-batch'
  /** 直接落笔，没有二次确认（模型调用即提交）。 */
  | 'commits-directly'

/**
 * 场景在错误文案里的名字。刻意保留各桥原本的称呼（desktop 说「桌面」，zine/editor 用
 * 英文名），因为「未知工具」这句话是模型可见的字符串，换成统一说法等于悄悄改了它。
 */
const SCENE_LABELS: Record<AgentToolScene, string> = {
  desktop: '桌面',
  zine: 'zine',
  editor: 'editor',
}

interface Registration {
  readonly scene: AgentToolScene
  readonly mutation: AgentToolMutation
  readonly run: AgentToolExecutor
}

const registrations = new Map<string, Registration>()

/**
 * 注册一条执行器。重名直接抛错——工具名是模型调用时唯一的凭据，两个执行器抢同一个
 * 名字时，让它应用启动就炸，而不是等模型调错一次才发现。
 */
export function registerAgentTool(
  scene: AgentToolScene,
  name: string,
  run: AgentToolExecutor,
  mutation: AgentToolMutation = 'none',
): void {
  const existing = registrations.get(name)
  if (existing) {
    throw new Error(
      `工具执行器重复注册：${name}（已由 ${existing.scene} 注册，现又由 ${scene} 注册）`,
    )
  }
  registrations.set(name, { scene, mutation, run })
}

/** 批量注册，按工具名 → 执行器；`mutations` 只列出「不是 none」的那几条。 */
export function registerAgentTools(
  scene: AgentToolScene,
  entries: Readonly<Record<string, AgentToolExecutor>>,
  mutations: Readonly<Record<string, AgentToolMutation>> = {},
): void {
  for (const [name, run] of Object.entries(entries)) {
    registerAgentTool(scene, name, run, mutations[name] ?? 'none')
  }
}

export interface ResolvedAgentTool {
  readonly scene: AgentToolScene
  readonly run: AgentToolExecutor
}

export function resolveAgentToolExecutor(name: string): ResolvedAgentTool | undefined {
  return registrations.get(name)
}

/** 这条工具的确认语义（未注册时按只读处理不了调用，所以返回 undefined）。 */
export function agentToolMutationOf(name: string): AgentToolMutation | undefined {
  return registrations.get(name)?.mutation
}

/** 已注册执行器的工具名（调试与自检用）。 */
export function registeredAgentToolNames(): string[] {
  return [...registrations.keys()].sort()
}

/** 某场景的目录里，还没有执行器的工具。 */
export function missingAgentToolExecutors(scene: AgentToolScene): string[] {
  return AGENT_TOOL_CATALOG[scene]
    .filter(spec => !registrations.has(spec.name))
    .map(spec => spec.name)
}

/** 某场景已注册、但目录里没有的工具（拼错了名字 / 目录被删了）。 */
export function strayAgentToolExecutors(scene: AgentToolScene): string[] {
  const catalogNames = new Set(AGENT_TOOL_CATALOG[scene].map(spec => spec.name))
  const strays: string[] = []
  for (const [name, registration] of registrations) {
    if (registration.scene === scene && !catalogNames.has(name)) strays.push(name)
  }
  return strays.sort()
}

/**
 * 只在「已经有执行器的场景」上对账：还没迁移的场景（zine / editor）此刻本来就缺执行器，
 * 不该在开发期刷噪音。迁移完一个场景，它就自动进入核对范围。
 */
export function describeAgentToolRegistryGaps(): string[] {
  const scenes = new Set<AgentToolScene>()
  for (const registration of registrations.values()) scenes.add(registration.scene)
  const gaps: string[] = []
  for (const scene of scenes) {
    const missing = missingAgentToolExecutors(scene)
    if (missing.length > 0) gaps.push(`${scene} 缺执行器：${missing.join('、')}`)
    const strays = strayAgentToolExecutors(scene)
    if (strays.length > 0) gaps.push(`${scene} 有多余执行器（目录里没有）：${strays.join('、')}`)
  }
  return gaps
}

export function agentToolSceneLabel(scene: AgentToolScene): string {
  return SCENE_LABELS[scene]
}
