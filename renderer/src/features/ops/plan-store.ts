/**
 * 内容日历的数据层。
 *
 * 抽成接口的理由不是「以后可能换后端」，而是离线预览与未来单测都需要在
 * **没有 Wails 宿主**的环境里把日历跑起来：`OpsPlanStore` 只有三个方法，
 * 真实实现就是三条绑定调用，替换成本为零。
 */
import { DeleteOpsPlan, ListOpsPlans, SaveOpsPlan } from '@/lib/api/ops-bridge'
import type { OpsPlanDTO, OpsPlanInput } from '@/types/service-models'

export interface OpsPlanStore {
  list: () => Promise<OpsPlanDTO[]>
  save: (input: OpsPlanInput) => Promise<OpsPlanDTO>
  remove: (id: string) => Promise<void>
}

/** 真实宿主：本地 editor-ai.db 的 OpsPlan 表。 */
export const desktopPlanStore: OpsPlanStore = {
  list: async () => {
    // 不按月取：排期是几十条量级，一次取全比翻月再请求更稳（也不会在月切换时闪）。
    const rows = await ListOpsPlans('', '')
    return rows ?? []
  },
  save: (input) => SaveOpsPlan(input),
  remove: (id) => DeleteOpsPlan(id),
}
