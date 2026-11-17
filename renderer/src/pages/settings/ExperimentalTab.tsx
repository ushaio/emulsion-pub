// 系统设置 · 实验性功能
//
// 这里只放**还没定型**的能力：能用，但不承诺接口与行为稳定，随时可能调整或撤掉。
// 与此相对，「语义检索」那一栏里是已经定型的部分（本地模型下载、索引构建），
// 所以「向量从哪来」这件事虽然是同一件事的另一半，也被拆到了这里。
//
// 现在的唯一一块内容是「编码后端」——本地模型 / 模型站 API 二选一。

import { FlaskConical } from 'lucide-react'
import { EmbeddingBackendSection } from './EmbeddingBackendSection'

export function ExperimentalTab() {
  return (
    <div className="space-y-6">
      {/* 说明条：解释「为什么这些东西不跟正式功能摆在一起」，避免用户把实验开关
          当成稳定能力来依赖。文案里的「可能变、可能撤」是这一栏的承诺边界。 */}
      <div className="flex gap-2.5 rounded-lg border border-border/60 px-3.5 py-3 text-[12px] leading-5"
        style={{ backgroundColor: 'var(--secondary)', color: 'var(--muted-foreground)' }}>
        <FlaskConical size={15} className="mt-0.5 shrink-0" />
        <p>
          这一栏里的能力仍在打磨，行为与入口都可能变化，也不保证长期保留。
          它们默认不影响正常使用——开关在你手上。
        </p>
      </div>

      <EmbeddingBackendSection />
    </div>
  )
}
