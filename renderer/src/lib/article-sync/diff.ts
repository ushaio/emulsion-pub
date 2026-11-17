/**
 * 最小序列 diff（自写 LCS），用于冲突面板的「云端 vs 本地」对比。
 *
 * 刻意不引入 diff 库：仓库无测试基建、也没有现成 diff 依赖，这里只需展示差异，
 * 用一段经典的动态规划 LCS 即可（见 ponytail 的最小方案原则）。
 *
 * 两个消费者：
 *  - `diffLines`：按源码行比较（纯文本兜底，渲染不出区块时用）；
 *  - `diffSequence`：按任意序列比较（渲染式 diff 用它对齐正文顶层区块，见 render-diff.ts）。
 */

export type DiffType = 'same' | 'add' | 'del'

/**
 * 对齐后的行类型：在 `same` / `add` / `del` 之外多一个 `modify` ——
 * 左右两侧都有一块、但它们被判定为不同，并排显示成一行（GitHub split view 的口径）。
 */
export type DiffRowType = DiffType | 'modify'

export interface DiffLine {
  type: DiffType
  text: string
}

/** 一条对齐结果：`left` 来自本地、`right` 来自远端，至少一侧存在。 */
export interface DiffRow<T> {
  type: DiffRowType
  left?: T
  right?: T
}

/**
 * 行级 diff。返回按顺序排列的行序列：`same` 两侧一致，`del` 仅本地有（左侧），
 * `add` 仅远端有（右侧）。
 */
export function diffLines(local: string, remote: string): DiffLine[] {
  const rows = diffSequence(splitLines(local), splitLines(remote), (line) => line)
  const lines: DiffLine[] = []
  for (const row of rows) {
    if (row.type === 'same') {
      lines.push({ type: 'same', text: row.left ?? '' })
      continue
    }
    // 行级语义里没有「同一行被改过」：成对出现的差异展开成一删一增，与源码视角一致。
    if (row.left !== undefined) lines.push({ type: 'del', text: row.left })
    if (row.right !== undefined) lines.push({ type: 'add', text: row.right })
  }
  return lines
}

/**
 * 泛型序列对齐：以 `keyOf` 作为比较键做 LCS，再把每两段「只有左侧」与「只有右侧」
 * 的差异按顺序两两配成一行 `modify`，让左右两侧在同一个表格行里相邻显示。
 *
 * 配对顺序是「同位置的算一行」：左边第 1 块换成了右边第 1 块，而不是删 1 增 1 各占一行。
 */
export function diffSequence<T>(
  left: readonly T[],
  right: readonly T[],
  keyOf: (item: T) => string,
): DiffRow<T>[] {
  const leftKeys = left.map(keyOf)
  const rightKeys = right.map(keyOf)
  const lcs = longestCommonSubsequence(leftKeys, rightKeys)

  const rows: DiffRow<T>[] = []
  let i = 0
  let j = 0
  let pendingLeft: T[] = []
  let pendingRight: T[] = []
  const flush = () => {
    const count = Math.max(pendingLeft.length, pendingRight.length)
    for (let k = 0; k < count; k += 1) {
      const l = pendingLeft[k]
      const r = pendingRight[k]
      rows.push({ type: l !== undefined && r !== undefined ? 'modify' : r !== undefined ? 'add' : 'del', left: l, right: r })
    }
    pendingLeft = []
    pendingRight = []
  }

  for (const common of lcs) {
    while (i < left.length && leftKeys[i] !== common) pendingLeft.push(left[i++])
    while (j < right.length && rightKeys[j] !== common) pendingRight.push(right[j++])
    flush()
    rows.push({ type: 'same', left: left[i], right: right[j] })
    i += 1
    j += 1
  }
  while (i < left.length) pendingLeft.push(left[i++])
  while (j < right.length) pendingRight.push(right[j++])
  flush()
  return rows
}

function splitLines(value: string): string[] {
  if (value === '') return []
  return value.replace(/\r\n?/g, '\n').split('\n')
}

/** 经典 LCS；为控制内存，逐行只保留上一行。返回一个公共子序列（不唯一）。 */
function longestCommonSubsequence(left: string[], right: string[]): string[] {
  const rows = left.length
  const cols = right.length
  if (rows === 0 || cols === 0) return []
  // dp[r][c] = left[r..] 与 right[c..] 的最长公共子序列长度。
  const dp: Uint32Array[] = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1))
  for (let r = rows - 1; r >= 0; r -= 1) {
    for (let c = cols - 1; c >= 0; c -= 1) {
      dp[r][c] = left[r] === right[c] ? dp[r + 1][c + 1] + 1 : Math.max(dp[r + 1][c], dp[r][c + 1])
    }
  }
  const result: string[] = []
  let r = 0
  let c = 0
  while (r < rows && c < cols) {
    if (left[r] === right[c]) {
      result.push(left[r])
      r += 1
      c += 1
    } else if (dp[r + 1][c] >= dp[r][c + 1]) {
      r += 1
    } else {
      c += 1
    }
  }
  return result
}
