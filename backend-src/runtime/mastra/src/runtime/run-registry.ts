// 运行中的 run 登记表：/cancel 靠它找到 AbortController，并发上限也在这里卡。
// 一个 run 一条记录，结束即删——常驻进程最容易出的问题就是这张表只增不减。
export interface RunHandle {
  runId: string
  controller: AbortController
}

export class RunRegistry {
  private readonly runs = new Map<string, AbortController>()

  constructor(private readonly limit: number) {}

  /** 登记一轮；已达并发上限时返回 null，由调用方回 429。 */
  open(runId: string): RunHandle | null {
    if (this.runs.size >= this.limit) return null
    const controller = new AbortController()
    this.runs.set(runId, controller)
    return { runId, controller }
  }

  /** 取消指定 run；返回 false 表示它已经结束或不存在（幂等）。 */
  cancel(runId: string): boolean {
    const controller = this.runs.get(runId)
    if (!controller) return false
    controller.abort()
    return true
  }

  close(runId: string): void {
    this.runs.delete(runId)
  }

  /** 进程退出时把所有在跑的轮次标记为取消。 */
  abortAll(): void {
    for (const controller of this.runs.values()) controller.abort()
    this.runs.clear()
  }

  get size(): number {
    return this.runs.size
  }
}
