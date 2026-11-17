// 后端（Go services 层）模型的统一出口。
//
// 服务层按域拆成了 services/<domain> 子包，Wails 生成的类型文件也随之变成
// bindings/mo-gallery-desktop/services/<domain>/models.ts。前端只需要引用
// 「后端模型」这一件事，不应该知道某个 DTO 落在哪个 Go 包里，所以在这里汇总再导出：
// 页面里统一 `import type * as services from './service-models'`。
//
// 新增一个子包时在这里补一行；类型文件本身仍由 `wails3 generate bindings` 生成，
// 不要手改 bindings/ 下的内容。
export * from '@/../bindings/mo-gallery-desktop/services/agent_runtime/models'
export * from '@/../bindings/mo-gallery-desktop/services/aitools/models'
export * from '@/../bindings/mo-gallery-desktop/services/assets/models'
export * from '@/../bindings/mo-gallery-desktop/services/content/models'
export * from '@/../bindings/mo-gallery-desktop/services/core/models'
export * from '@/../bindings/mo-gallery-desktop/services/editorai/models'
export * from '@/../bindings/mo-gallery-desktop/services/media/models'
export * from '@/../bindings/mo-gallery-desktop/services/official/models'
export * from '@/../bindings/mo-gallery-desktop/services/ops/models'
