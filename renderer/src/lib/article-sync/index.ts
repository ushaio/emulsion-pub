/**
 * 文章「本地优先」同步引擎（Phase A：数据层）。
 *
 * - types：RemoteRef / remoteRefs 数据契约与纯函数
 * - conflict：三方比对（基线/本地/远端）+ 冲突解决
 * - diff：最小行级 diff
 * - assets：图片字节落本地 / 缺图补传
 * - remote：远端 DTO 归一 + 发布体构造
 * - pull：拉取编排（远端 → 本地）
 * - publish：发布编排（本地 → 远端，显式目标 + 可见性）
 * - delete：删除编排（本地 / 云端 / 两边，见 `ArticleDeleteScope`）
 * - pending-uploads：编辑器注册的「把未上传图片补传掉」入口（发布弹窗据此询问用户）
 */
export * from './types'
export * from './conflict'
export * from './diff'
export * from './assets'
export * from './remote'
export * from './pull'
export * from './publish'
export * from './delete'
export * from './pending-uploads'
