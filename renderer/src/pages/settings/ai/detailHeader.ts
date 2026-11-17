// 系统设置 · AI：四个分页（模型 / Agent / 提示词 / 搜索）详情头部共用的高度。
//
// 为什么写死 57px：左栏那块头是 `p-3`（上下各 12）+ `SegmentedTabs size="sm"`（h-8 = 32）
// + 1px 下边框 = 57。右栏头部若用 `min-h-14`（56）会差 1px，两条分隔线看着就是没对齐，
// 而 Agent 那页因为塞了 `IconTile size="lg"`（42）长到 64，差得更明显。
// 收成一个常量后，改左栏那个头只需改这里一处。
//
// 高度按 border-box 算，所以 `h-[57px]` 已经包含自身的下边框。
export const AI_DETAIL_HEADER = 'flex h-[57px] shrink-0 items-center border-b px-6'
