/**
 * 「把正文里还没上传的占位图补传掉」的注册表 —— 发布弹窗与编辑器之间的桥。
 *
 * 发布弹窗挂在文章页上（与编辑器同级），但它既没有编辑器句柄，也没有素材库的待传项：
 * 占位卡对应的字节、待传项状态、正文原位替换全在编辑器的上传编排里（useStoryEditorActions）。
 * 于是由编辑器在打开文章时注册一个「把待传项传完并落盘」的函数，发布弹窗遇到
 * `PendingUploadsError` 时按草稿键调用它 —— 与 `ai-assistant/page-context.ts` 同一套做法。
 *
 * 返回值语义：`true` = 正文里已经没有占位卡（可以接着发布）；`false` = 还有没传完的
 * （上传失败、或没有可上传的项），由调用方决定怎么提示。
 *
 * 上传进度不由这里回报：编辑器自己的素材库面板就在显示逐项进度，弹窗只负责把这一步
 * 起起来再接着发布，多一条进度通道只会多一个会失配的状态。
 */

/** 按需执行的「补传未上传图片」入口。 */
export type PendingUploadsRunner = () => Promise<boolean>

const runners = new Map<string, PendingUploadsRunner>()

/**
 * 注册某篇本地文章的补传入口（键与草稿键同口径：`story_editor_<id>` / 草稿 id）。
 * 返回注销函数 —— 编辑器卸载或切换文章时必须调用，否则会留下指向旧闭包的 runner。
 */
export function registerPendingUploadsRunner(key: string, runner: PendingUploadsRunner): () => void {
  runners.set(key, runner)
  return () => {
    // 只有自己还是当前注册者时才删：换文章时新的注册可能已经发生。
    if (runners.get(key) === runner) runners.delete(key)
  }
}

/** 这篇文章此刻有没有可用的补传入口（没有就别假装能用：博客、草稿列表发布都属此列）。 */
export function hasPendingUploadsRunner(key: string): boolean {
  return runners.has(key)
}

/** 执行补传；没有注册入口时返回 false（调用方退回纯错误提示）。 */
export async function runPendingUploads(key: string): Promise<boolean> {
  const runner = runners.get(key)
  if (!runner) return false
  return await runner()
}
