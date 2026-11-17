/**
 * 个人画像的数据层。
 *
 * 抽成接口的目的与运营日历的 `OpsPlanStore` 相同：离线预览（以及将来可能的单测）
 * 需要在没有 Wails 宿主的环境里把表单跑起来。真实实现就是两条绑定调用。
 */
import { GetPersonalProfile, SavePersonalProfile } from '@/../bindings/mo-gallery-desktop/app'
import type { PersonalProfileDTO, PersonalProfileInput } from '@/types/service-models'

export interface PersonalProfileStore {
  get: () => Promise<PersonalProfileDTO>
  save: (input: PersonalProfileInput) => Promise<PersonalProfileDTO>
}

/** 真实宿主：本地 editor-ai.db 的 PersonalProfile 单行表。 */
export const desktopProfileStore: PersonalProfileStore = {
  get: () => GetPersonalProfile(),
  save: (input) => SavePersonalProfile(input),
}
