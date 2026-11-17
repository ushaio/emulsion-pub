/**
 * 「跑一次生图 / 改图」的调用契约。
 *
 * 单独放一份的原因：执行侧（`lib/ai-image/run.ts`）与台账侧（`store/ai-image-jobs.ts`）
 * 需要共享这两个类型，但执行侧不该反向依赖 store —— 那会形成
 * `store -> run -> store` 的循环。类型挪到这里，两边都只向下依赖。
 */

export interface AiImageJobResult {
  /** 结果地址：MO云 是云图 URL，自部署是 GetAiImageDataURL 给出的 data URL。 */
  imageUrl: string
}

export interface AiImageJobContext {
  /** 上游进度文案（本地 editor-ai 的 status 帧，或提交阶段）。 */
  onStatus: (stage: string) => void
  /** 取消信号：抛出的异常若因它中断，会记为「已取消」而不是失败。 */
  signal: AbortSignal
}
