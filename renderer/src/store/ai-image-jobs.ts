import { create } from 'zustand'

import {
  deleteAiImageRecord,
  listAiImageRecords,
  putAiImageRecord,
  type AiImageJobKind,
  type AiImageJobRequest,
  type AiImageRecord,
} from '@/lib/ai-image/records'
import { currentAiImageChannel, runAiImageJob } from '@/lib/ai-image/run'
import type { AiImageJobContext, AiImageJobResult } from '@/lib/ai-image/job'

/**
 * AI 生图 / 改图的后台任务台账。
 *
 * 这里是「任务」的唯一宿主：生成请求由 store 发起、也由 store 收尾，页面只是它的视图。
 * 因此切走页面（甚至切到别的路由）不会打断生成 —— 组件卸载只是少了一个观察者，请求与
 * SSE 流仍在 store 的闭包里跑，进度写回 jobs 后由「我的作品 → AI图片」展示。
 *
 * 记录落 IndexedDB（见 lib/ai-image/records.ts），重启应用后仍能看到历史；但重启会丢掉
 * 正在跑的那个 Promise，所以 hydrate 时把没有对应运行实例的 running 记录标成中断。
 */

// AiImageJobContext / AiImageJobResult 的宿主在 lib/ai-image/job.ts（执行侧要用同一份契约，
// 放在这里会让 lib/ai-image/run.ts 反向依赖 store）。对外仍从本模块透出，调用方无需改。
export type { AiImageJobContext, AiImageJobResult } from '@/lib/ai-image/job'

export interface AiImageJobInput {
  kind: AiImageJobKind
  title: string
  prompt: string
  subtitle: string
  /**
   * 生成参数快照，随记录一起落库。
   *
   * 带上它，历史记录才有了「原图可看、可以重试」这两件事的依据；资源库改图面板那条链路
   * 目前不提供（它们的源图本就在资源库里），所以是可选。
   */
  request?: AiImageJobRequest
  run: (context: AiImageJobContext) => Promise<AiImageJobResult>
}

/** 重试的结论：失败时带上原因，由调用方决定怎么提示。 */
export type AiImageRetryResult =
  | { ok: true; id: string }
  | { ok: false; reason: 'no-snapshot' | 'channel-mismatch' }

interface AiImageJobsState {
  jobs: AiImageRecord[]
  /** 从 IndexedDB 读回台账；重复调用只读一次。 */
  hydrate: () => Promise<void>
  /** 发起一次生成任务，立刻返回记录 id（后台继续跑）。 */
  start: (input: AiImageJobInput) => string
  /**
   * 用记录里的参数快照重跑一次，生成一条**新记录**（历史保留，便于对照）。
   *
   * 通道不一致时拒绝而不是照跑：`GenerateAiImage` 按**当前**云服务分派（见
   * `lib/api/desktop-library.ts`），本地通道的参考图 data URL 撞上官网端点只会退化成
   * 文生图、MO云 的 cloudImageId 送去本地服务同理，静默降级比直接拒绝更糟。
   */
  retry: (id: string) => AiImageRetryResult
  /**
   * 只保存参数、不发起生成：落一条 `saved` 草稿记录（见 lib/ai-image/records.ts 的
   * AiImageJobStatus），供「先不生图」的场景回头继续 —— 草稿卡片的「修改」走 `?job=`
   * 回显快照，「重试」则直接照参数生成。与 `start` 同构，但没有 run 闭包。
   */
  save: (input: Omit<AiImageJobInput, 'run'>) => string
  /** 取消：self 通道会真正中断 fetch；MO云 请求已发出，只能停止等待。 */
  cancel: (id: string) => void
  remove: (id: string) => void
}

/** 运行实例：id → AbortController。只活在内存里，不随记录持久化。 */
const controllers = new Map<string, AbortController>()
let hydration: Promise<void> | null = null

function createJobId(): string {
  return crypto.randomUUID?.() ?? `ai_${Date.now()}_${Math.random().toString(36).slice(2)}`
}

function newestFirst(jobs: AiImageRecord[]): AiImageRecord[] {
  return [...jobs].sort((a, b) => b.updatedAt - a.updatedAt)
}

export const useAiImageJobs = create<AiImageJobsState>((set, get) => {
  /** 单条记录原地更新并落库；落库失败只影响下次启动的历史，不影响本次界面。 */
  const patch = (id: string, changes: Partial<AiImageRecord>) => {
    const updatedAt = Date.now()
    let next: AiImageRecord | undefined
    set((state) => ({
      jobs: state.jobs.map((job) => {
        if (job.id !== id) return job
        next = { ...job, ...changes, updatedAt }
        return next
      }),
    }))
    if (next) void putAiImageRecord(next).catch(() => undefined)
  }

  return {
    jobs: [],

    hydrate: async () => {
      if (!hydration) {
        hydration = listAiImageRecords()
          .then((records) => {
            const live = new Map(get().jobs.map((job) => [job.id, job]))
            for (const record of records) {
              if (!live.has(record.id)) live.set(record.id, record)
            }
            set({
              jobs: newestFirst(
                [...live.values()].map((job) =>
                  job.status === 'running' && !controllers.has(job.id)
                    // 重启后没有对应的运行实例了，别让它永远转圈。
                    ? { ...job, status: 'cancelled' as const, stage: '', error: '任务已中断（应用已重启）' }
                    : job,
                ),
              ),
            })
          })
          .catch(() => undefined)
      }
      await hydration
    },

    start: (input) => {
      const id = createJobId()
      const createdAt = Date.now()
      const controller = new AbortController()
      controllers.set(id, controller)
      const record: AiImageRecord = {
        id,
        kind: input.kind,
        title: input.title,
        prompt: input.prompt,
        subtitle: input.subtitle,
        status: 'running',
        stage: '正在准备…',
        error: '',
        imageUrl: '',
        request: input.request,
        createdAt,
        updatedAt: createdAt,
      }
      set((state) => ({ jobs: newestFirst([record, ...state.jobs]) }))
      void putAiImageRecord(record).catch(() => undefined)

      // 关键：不 await。调用方拿到 id 就能走，页面卸载也不影响这条链。
      void input
        .run({
          onStatus: (stage) => patch(id, { stage }),
          signal: controller.signal,
        })
        .then((result) => patch(id, { status: 'done', stage: '', error: '', imageUrl: result.imageUrl }))
        .catch((error: unknown) => {
          // 取消有两种来源：台账自己的 controller（cancel/remove），或调用方自带的
          // AbortController（改图面板上的取消按钮）。两者都算「已取消」而不是失败。
          const aborted =
            controller.signal.aborted || (error as { name?: string } | null)?.name === 'AbortError'
          patch(id, {
            status: aborted ? 'cancelled' : 'failed',
            stage: '',
            error: aborted ? '已取消' : error instanceof Error ? error.message : '生成失败',
          })
        })
        .finally(() => { controllers.delete(id) })

      return id
    },

    save: (input) => {
      const id = createJobId()
      const createdAt = Date.now()
      const record: AiImageRecord = {
        id,
        kind: input.kind,
        title: input.title,
        prompt: input.prompt,
        subtitle: input.subtitle,
        status: 'saved',
        stage: '',
        error: '',
        imageUrl: '',
        request: input.request,
        createdAt,
        updatedAt: createdAt,
      }
      set((state) => ({ jobs: newestFirst([record, ...state.jobs]) }))
      void putAiImageRecord(record).catch(() => undefined)
      return id
    },

    retry: (id) => {
      const job = get().jobs.find((item) => item.id === id)
      const request = job?.request
      if (!job || !request) return { ok: false, reason: 'no-snapshot' }
      if (request.channel !== currentAiImageChannel()) return { ok: false, reason: 'channel-mismatch' }
      return {
        ok: true,
        id: get().start({
          kind: job.kind,
          title: job.title,
          prompt: job.prompt,
          subtitle: job.subtitle,
          request,
          run: (context) => runAiImageJob(request, context),
        }),
      }
    },

    cancel: (id) => {
      controllers.get(id)?.abort()
    },

    remove: (id) => {
      controllers.get(id)?.abort()
      controllers.delete(id)
      set((state) => ({ jobs: state.jobs.filter((job) => job.id !== id) }))
      void deleteAiImageRecord(id).catch(() => undefined)
    },
  }
})
