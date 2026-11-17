/**
 * EmbeddingGemma 2 的产物规格与调用约定。
 *
 * 这里是**唯一的规格来源**（与 `faces/src/models.mjs` 同样的定位）：体积、sha256、许可、
 * 来源、任务前缀、维度全部集中在此，宿主不再另抄一份。
 *
 * 事实依据：`.trellis/spec/emulsion-desktop/local-ai/embeddinggemma-2-design.md`。
 * sha256 由 HF `resolve` 端点的 `x-linked-etag`（LFS oid）实测得到，并在 2026-10-08 用
 * 本地 `sha256sum` 对 `model_q4.onnx` / `vision_encoder_q4.onnx` **复算交叉验证**过。
 *
 * ⚠️ 两条不可协商的约定（详见设计文档 §1）：
 *   1. **不得使用 fp16 计算精度**——模型卡的原文警告是「返回 NaN 或静默劣化的向量，不报错」。
 *      当前 `q4` 产物已静态确认是「4bit 权重（MatMulNBits, block_size=32）+ fp32 激活」
 *      （图内 0 个 fp16 initializer，输入/输出均为 FLOAT），因此默认变体安全。
 *   2. 截断到 MRL 维度后**必须重新 L2 归一化**，且 query 与库内向量必须同维度。
 */

/** 权重来源的上游 revision（钉死版本，避免上游重传导致 sha256 漂移）。 */
export const UPSTREAM_REVISION = 'daa72c51243991dfcaf9f9137d2c573d8f7790c0'

const RESOLVE_BASE = `https://huggingface.co/onnx-community/embeddinggemma-2-ONNX/resolve/${UPSTREAM_REVISION}`

/** 原生输出维度。 */
export const EMBEDDING_DIM_NATIVE = 768

/** 默认落库维度（MRL 截断）：256d 质量近无损，10 万张 ≈ 100MB。 */
export const EMBEDDING_DIM_DEFAULT = 256

/** 支持的 MRL 截断维度，从大到小。 */
export const EMBEDDING_DIM_CHOICES = Object.freeze([768, 512, 256, 128])

/**
 * 模态编码器输出的中间特征维度。
 *
 * 文本塔的 `image_features` / `video_features` / `audio_features` 三个输入都是 `[N, 512]`，
 * 由各自的编码器产出后再喂进文本塔——**多模态是两段式的，不是单次前向**。
 */
export const MODALITY_FEATURE_DIM = 512

/** 视觉编码器的 patch 边长（像素）。 */
export const PATCH_SIZE = 16

/** 单个 patch 展平后的元素数：16×16×3(RGB)，即视觉编码器输入的最后一维 768。 */
export const PATCH_ELEMENTS = PATCH_SIZE * PATCH_SIZE * 3

/** 视觉编码器默认的 soft token 预算（对应 `max_soft_tokens`）。 */
export const IMAGE_SOFT_TOKENS = 280

/** 文本塔的输出名：均值池化并投影到 768 维。 */
export const SENTENCE_EMBEDDING_OUTPUT = 'sentence_embedding'

/**
 * 多模态占位符字面量。
 *
 * 来源两处，缺一不可：
 *   1. `tokenizer.json` 同级目录下 `tokenizer_config.json` 的 `boi_token` / `image_token` /
 *      `eoi_token`（另含 `extra_special_tokens` 与 `model_specific_special_tokens.video_token`
 *      里的 `<|video|>`）；
 *   2. HF 参考实现 `processing_embedding_gemma2.py` 的
 *      `replace_image_token()`：`f"{self.boi_token}{self.image_token * num_soft_tokens}{self.eoi_token}"`。
 *
 * 图像序列因此是 `'<|image>' + '<|image|>'.repeat(N) + '<image|>'`，N = 视觉编码器实际 token 数。
 * 实测（真实 tokenizer.json）：整串 `input_ids` = `[2, 255999, 258880×N, 258882, 1]`，
 * 长度 N+4（多出来的 2 和 1 是 `post_processor` 自动加的 `<bos>` / `<eos>`）。
 */
export const MULTIMODAL_TOKENS = Object.freeze({
  boi: '<|image>',
  image: '<|image|>',
  eoi: '<image|>',
  video: '<|video|>',
})

/**
 * 任务前缀（仅文本使用；图/视频/音频**不加前缀**）。
 *
 * 卡片原文：「For text tasks, omitting the recommended task prefix may lead to sub-optimal
 * embedding quality.」——缺前缀不报错，只是检索变差，所以必须由代码统一注入，
 * 不允许调用方裸传文本。
 */
export const TASK_PROMPTS = Object.freeze({
  /** 非对称：检索的 query 侧。 */
  searchQuery: (query) => `task: search result | query: ${query}`,
  /** 非对称：检索的文档侧。无标题时必须写 `title: none`。 */
  document: (text, title = null) => `title: ${title === null || title === '' ? 'none' : title} | text: ${text}`,
  /** 非对称：问答。 */
  questionAnswering: (question) => `task: question answering | query: ${question}`,
  /** 非对称：事实核查。 */
  factChecking: (claim) => `task: fact checking | query: ${claim}`,
  /** 非对称：代码检索。 */
  codeRetrieval: (query) => `task: code retrieval | query: ${query}`,
  /** 对称：分类（零样本打标）。 */
  classification: (content) => `task: classification | query: ${content}`,
  /** 对称：聚类（自动相册）。 */
  clustering: (content) => `task: clustering | query: ${content}`,
  /** 对称：相似度。 */
  sentenceSimilarity: (content) => `task: sentence similarity | query: ${content}`,
})

/** 变体：`q4` 是默认档（体积与精度平衡最好，且激活为 fp32）。 */
export const DEFAULT_VARIANT = 'q4'

/**
 * 可选档位表。
 *
 * **只收录激活为 fp32 的三档**：`fp16` 与 `q4f16` 的激活精度是 fp16，被设计文档 §1 约束 1
 * 明确排除（模型卡原文：fp16 会返回 NaN 或静默劣化的向量，而且不报错）。上游仓库里确实存在
 * 这两档（`model_fp16.*` / `model_q4f16.*`），不提供它们是有意的，不是漏掉。
 *
 * `suffix` 是权重文件名里的档位后缀——注意 **fp32 那档没有后缀**（仓库里就叫 `onnx/model.onnx`），
 * 所以不能用「文件名包含 `_<variant>`」来过滤，必须按本表拼名后精确匹配。
 */
export const MODEL_VARIANTS = Object.freeze({
  q4: {
    suffix: '_q4',
    label: 'q4',
    activations: 'fp32',
    note: '4bit 权重 + fp32 激活，体积最小、速度最快（默认）',
  },
  quantized: {
    suffix: '_quantized',
    label: 'int8',
    activations: 'fp32',
    note: 'int8 动态量化 + fp32 激活，保真通常优于 4bit，体积约 1.8 倍、速度约 0.7 倍',
  },
  fp32: {
    suffix: '',
    label: 'fp32',
    activations: 'fp32',
    note: 'fp32 权重与激活，保真基准，体积约 6 倍、速度约 1/3',
  },
})

/**
 * 原始文件清单：`[variant, kind, file, sizeBytes, sha256]`。
 *
 * `kind`：
 *   - `text`    文本塔（含多模态软 token 通路，产出 `sentence_embedding`）
 *   - `vision`  视觉编码器（像素 → 512 维特征）
 *   - `audio`   音频编码器（阶段 C，宿主默认不下载）
 *   - `tokenizer` 分词器（32MB 词表，全档共用，`variant` 记 `all`）
 *
 * 每个条目都是**成对**的（`*.onnx` 图 + `*.onnx_data` 外置权重），外部数据必须与图同目录同名，
 * 否则会话加载失败——下载器必须两个都校验通过才允许就位。
 *
 * 体积与 sha256 实测自 HF 的文件树 API（`lfs.oid` 就是 LFS 对象的 sha256），2026-10-18 复核：
 * q4 那六条与旧版硬编码值**逐字节一致**，说明这条通道取到的确实是真值。
 */
const RAW_FILES = Object.freeze([
  // ---- q4：4bit 权重 + fp32 激活（默认档） ----
  ['q4', 'text', 'model_q4.onnx', 490742, 'f9eeba97acddf139b8ee2ddf04bc30dceafa88de93fadf74d7644e0d61a477a9'],
  ['q4', 'text', 'model_q4.onnx_data', 174028800, 'c3975f2d1ab7a1878ae31a7d7a9b7804a827aff3800b60dfceafce21cac3df49'],
  ['q4', 'vision', 'vision_encoder_q4.onnx', 159400, '7ea284226d4938f0ad921ab091f1d80a9ca699aa802984ef5cd5eec4f4761d96'],
  ['q4', 'vision', 'vision_encoder_q4.onnx_data', 108957696, '0a9d6c927334f152a33dd90874f65d6ea5228999abe6a450d3f7813677fa704c'],
  ['q4', 'audio', 'audio_encoder_q4.onnx', 245543, 'c4cce3370e72262280d00293cac038896050a03a8e9a27e10b061ca97510296e'],
  ['q4', 'audio', 'audio_encoder_q4.onnx_data', 189075968, 'ba9328e6341360974083085b44b2bba265003bda564740f7c4c23ed9928f17e2'],
  // ---- quantized：int8 动态量化 + fp32 激活 ----
  ['quantized', 'text', 'model_quantized.onnx', 495165, 'd06edd601f851c633a2519304cbeb8dc6170d7ceb61b436625c17fb9b6e74953'],
  ['quantized', 'text', 'model_quantized.onnx_data', 313724928, '278a7ff1248c3618e4bd11a607fc54f7bdc7778854230f3956d3f86bd9db4f3b'],
  ['quantized', 'vision', 'vision_encoder_quantized.onnx', 162495, 'bb0de2df53a2448a32dc7908a187c168c8afd514d4d6f674f7f46024875fa4e3'],
  ['quantized', 'vision', 'vision_encoder_quantized.onnx_data', 195228672, '3dabd69c0a36e9a8771ad82030dde74daa5a0e02b7047a5d3f3382b1137bab89'],
  ['quantized', 'audio', 'audio_encoder_quantized.onnx', 249330, '04a9a9094ba76fb169e4c69be45a4b621580188654d6be59eab860eadcd42d3c'],
  ['quantized', 'audio', 'audio_encoder_quantized.onnx_data', 340058624, 'aa6361d898e1f1d6303f8dd2b5fabf4fd3629e15fd709e9cb06ac5cb9416a030'],
  // ---- fp32：fp32 权重与激活（注意文件名**没有**档位后缀） ----
  ['fp32', 'text', 'model.onnx', 421421, 'bc47de15f81208a5c99e5ab10f746d5e33b51ea228b7dc0bef9c133a94f1c1c3'],
  ['fp32', 'text', 'model.onnx_data', 1084170240, '9fd452bfc6916e5a92f080f8dada35598ca4512b21c65897d4c5974d5f9630a2'],
  ['fp32', 'vision', 'vision_encoder.onnx', 121253, 'a3fb44f8b5b152cfee6afe16e2cd69e774b7e1d3b822d1db1190ddf7b08b575e'],
  ['fp32', 'vision', 'vision_encoder.onnx_data', 671026176, 'ca8d28c99feb8129618f141978a27adae25090e0dadb68a30c235e191c01e37e'],
  ['fp32', 'audio', 'audio_encoder.onnx', 204577, 'e0a62590c49949fe0b1410f5dc52c92a185abb4c4e69e2c50a4e316103fdbc09'],
  ['fp32', 'audio', 'audio_encoder.onnx_data', 1172750848, '6943b910d1d1e9b5dffd4ccad63f61aa308ad10b70ed128bb61886b119da1e3a'],
  // ---- 分词器：全档共用 ----
  ['all', 'tokenizer', 'tokenizer.json', 32170510, '4d777ef5bdc1aa36227abdfb77c3e49e7b9c892d16e1b6bda41c393504828be4'],
])

/**
 * 文件规格（由 {@link RAW_FILES} 派生）。
 *
 * `file` 是**本地落盘名**，`remote` 是**仓库内路径**：两者并不相同——除 `tokenizer.json` 在仓库
 * 根目录外，其余都在 `onnx/` 下。早期版本把两者混为一谈，结果所有 `onnx/` 下的文件都 404
 * （JSON 形态的失败很安静，下载器报错时才发现），所以这里显式分开并单测钉住。
 *
 * `id` 沿用旧命名（`embeddinggemma2-<kind>-<variant>[-data]`），已装好的 q4 文件因此不会被
 * 认成新文件而重下；分词器不带档位（`embeddinggemma2-tokenizer`）。
 */
export const MODEL_FILES = Object.freeze(RAW_FILES.map(([variant, kind, file, sizeBytes, sha256]) => ({
  id: kind === 'tokenizer'
    ? 'embeddinggemma2-tokenizer'
    : `embeddinggemma2-${kind}-${variant}${file.endsWith('.onnx_data') ? '-data' : ''}`,
  variant,
  kind,
  file,
  remote: kind === 'tokenizer' ? file : `onnx/${file}`,
  sizeBytes,
  sha256,
})))

/**
 * 各档的权重体积（字节）。
 *
 * 口径与旧版一致：只累加 `.onnx_data`（外置权重），图文件单个不到 0.5 MB 所以不单列。
 * 按键名 `text` / `vision` / `audio` 给出，另带该档的激活精度。
 */
export const VARIANT_SIZES = Object.freeze(Object.fromEntries(
  Object.keys(MODEL_VARIANTS).map((id) => [
    id,
    Object.freeze({
      ...['text', 'vision', 'audio'].reduce((totals, kind) => {
        totals[kind] = MODEL_FILES
          .filter((spec) => spec.variant === id && spec.kind === kind && spec.file.endsWith('.onnx_data'))
          .reduce((sum, spec) => sum + spec.sizeBytes, 0)
        return totals
      }, {}),
      activations: MODEL_VARIANTS[id].activations,
    }),
  ]),
))

/** 分词器体积（全档共用，单独一份）。 */
const TOKENIZER_BYTES = MODEL_FILES
  .filter((spec) => spec.kind === 'tokenizer')
  .reduce((sum, spec) => sum + spec.sizeBytes, 0)

/**
 * 给设置页用的档位目录：标签、体积、激活精度与一句人话说明。
 *
 * `totalBytes` / `fileCount` 只算宿主真的会下载的东西（text + vision + 分词器），
 * 音频编码器虽在清单里但默认不下，算进去会让用户以为切档要多下 190～340 MB。
 *
 * @returns {Array<{ id: string, label: string, note: string, activations: string,
 *   recommended: boolean, bytes: { text: number, vision: number, audio: number },
 *   tokenizerBytes: number, totalBytes: number, fileCount: number }>}
 */
export function variantCatalog() {
  return Object.keys(MODEL_VARIANTS).map((id) => {
    const downloadable = MODEL_FILES.filter((spec) => spec.kind === 'tokenizer'
      || (spec.variant === id && spec.kind !== 'audio'))
    return {
      id,
      label: MODEL_VARIANTS[id].label,
      note: MODEL_VARIANTS[id].note,
      activations: MODEL_VARIANTS[id].activations,
      recommended: id === DEFAULT_VARIANT,
      bytes: {
        text: VARIANT_SIZES[id].text,
        vision: VARIANT_SIZES[id].vision,
        audio: VARIANT_SIZES[id].audio,
      },
      tokenizerBytes: TOKENIZER_BYTES,
      totalBytes: downloadable.reduce((sum, spec) => sum + spec.sizeBytes, 0),
      fileCount: downloadable.length,
    }
  })
}

/** 许可与来源：随包必须附许可全文（与 YuNet/SFace/onnxruntime 三份同一处理）。 */
export const MODEL_LICENSE = Object.freeze({
  license: 'Apache-2.0（卡片 frontmatter 口径；Gemma 4 license 与 Prohibited Use Policy 待法务确认）',
  licenseUrl: 'https://ai.google.dev/gemma/docs/gemma_4_license',
  source: `https://huggingface.co/onnx-community/embeddinggemma-2-ONNX/tree/${UPSTREAM_REVISION}`,
  // 社区导出，非 Google 官方发布：宿主与设置页文案应如实标注。
  publisher: 'onnx-community（Hugging Face 侧 transformers.js 兼容导出，非 Google 官方）',
})

/**
 * 某档位下必须就位的文件（按 kind 过滤）。
 *
 * 档位是**精确匹配**而不是「文件名里含 `_<variant>`」：fp32 那档的文件名没有后缀
 * （`model.onnx`），靠后缀猜会在切到 fp32 时静默退回 q4 的清单。分词器不参与过滤（全档共用）。
 *
 * @param {{ variant?: string, kinds?: string[] }} [options]
 * @returns {ReadonlyArray<typeof MODEL_FILES[number] & { source: string }>}
 */
export function modelSpecs({ variant = DEFAULT_VARIANT, kinds = ['text', 'vision', 'tokenizer'] } = {}) {
  if (!Object.hasOwn(MODEL_VARIANTS, variant)) {
    throw new Error(`unknown variant: ${variant}`)
  }
  return MODEL_FILES.filter((spec) => {
    if (!kinds.includes(spec.kind)) return false
    if (spec.kind === 'tokenizer') return true
    return spec.variant === variant
  }).map((spec) => ({ ...spec, source: `${RESOLVE_BASE}/${spec.remote}` }))
}

/**
 * MRL 截断 + L2 归一化。
 *
 * 卡片原文：「slicing a unit-length vector does not preserve unit length. The shortened vector
 * must be L2-normalized before it is used for cosine similarity.」——所以截断与归一化必须是
 * 同一个不可分割的操作，不允许调用方只做其中一步。
 *
 * @param {ArrayLike<number>} vector 原生 768 维（未归一化或已归一化都可）
 * @param {number} dim 目标维度，必须是 {@link EMBEDDING_DIM_CHOICES} 之一
 * @returns {Float32Array} 长度为 dim 的单位向量
 */
export function truncateAndNormalize(vector, dim = EMBEDDING_DIM_DEFAULT) {
  if (!EMBEDDING_DIM_CHOICES.includes(dim)) {
    throw new Error(`unsupported embedding dim: ${dim}`)
  }
  if (vector.length < dim) {
    throw new Error(`vector has ${vector.length} values, cannot truncate to ${dim}`)
  }
  // 先扫**整个**原生向量再截断。fp16 溢出会让整条向量变成 NaN，而坏值未必落在保留的前 dim 维里
  // ——只看前 dim 维就会把它当成一条正常向量写进库（模型卡说的「静默劣化」正是这个形态）。
  for (let i = 0; i < vector.length; i += 1) {
    if (!Number.isFinite(vector[i])) {
      throw new Error(`embedding contains a non-finite value at ${i}`)
    }
  }
  const out = new Float32Array(dim)
  let sum = 0
  for (let i = 0; i < dim; i += 1) {
    const value = vector[i]
    out[i] = value
    sum += value * value
  }
  const norm = Math.sqrt(sum)
  if (norm === 0) throw new Error('embedding has zero norm')
  for (let i = 0; i < dim; i += 1) out[i] /= norm
  return out
}
