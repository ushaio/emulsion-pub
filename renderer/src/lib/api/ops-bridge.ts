/**
 * 「运营」页用到的 Wails 绑定。集中一处导出，页面只依赖这个文件。
 *
 * 存储方法都是本地 editor-ai.db 的读写，不联网：`OpsRun` / `OpsItem` 是任务存档，
 * `OpsDraft` 是「还没归档的那批现场」（存在同一张 OpsRun 表里，用 draft 列区分），
 * `OpsPlan` 是内容日历的排期。出网的两个：`CollectSignal` 走官网 → 内容情报服务，
 * `FetchURLContent` 直接抓用户粘贴的那条链接（手动添加素材时用）。
 */
export {
  ClearOpsDraft,
  CollectSignal,
  DeleteOpsPlan,
  DeleteOpsRun,
  FetchURLContent,
  GetOpsRun,
  ListOpsPlans,
  ListOpsRuns,
  LoadOpsDraft,
  SaveOpsBrief,
  SaveOpsDraft,
  SaveOpsPlan,
  SaveOpsRun,
} from '@/../bindings/mo-gallery-desktop/app'
