# emulsion-inference（旧版推理 sidecar：保留作对照与 staging 来源）

这里是人脸检测 / 特征提取算法**搬到官方 `faces` 插件之前**的实现。算法本体现在在
`mo-gallery-plugin/plugins/faces`（`src/face.mjs` + `src/onnx.mjs`），桌面端不再启动本目录的
`main.js`。

留着它有两个理由：

1. 插件仓的 `tests/sidecar-parity.test.mjs` 拿它跟新实现逐字段对照（旧实现一删，那两条测试
   就永久跳过，迁移保真的证据再也拿不回来）。
2. 发布时 `build/fetch-inference-runtime.mjs` 仍从这里 staging 出 `backend/inference/<平台>`（
   Electron 安装包里对应 `resources/backend/inference/<平台>`，与 sidecar 同目录；Wails 布局下
   用 `--out build/bin/resources/inference/<平台>` 落到 `Contents/Resources/inference`）。
   宿主实际只需要其中的 `node_modules/onnxruntime-node`（原生 addon）、`node_modules/onnxruntime-common`、几枚纯 JS
   依赖与 `node_modules/@huggingface/tokenizers`（纯 JS 分词器解析库，桌面端的 `embedding@1` 靠它解析 262k 词表的 `tokenizer.json`）：`MO_GALLERY_FACE_RUNTIME` / `MO_GALLERY_EMBEDDING_RUNTIME`
   指到那个目录，插件按路径加载它；`main.js` 与 `lib/` 也在 staging 清单里，因为桌面端内置编码器
   仍从 `lib/embedding-worker.mjs` 起来（`storage_plugins/embedding.go` 的 `embeddingWorkerRelPath`）。

下面这份文档描述的是这套 NDJSON 协议（今天只有对照测试与手工调试还在用它）：

Emulsion Desktop 的人脸检测 / 特征提取 sidecar。**主进程保持零 CGO**，所有 ONNX 推理都放在这里，
用应用自带的 bundled Node 运行，通过 **NDJSON over stdio** 与 Go 主进程通信。

```
runtime/inference/
├── main.js              入口：参数解析 + stdin/stdout 循环（无判断逻辑）
├── lib/protocol.js      NDJSON 编解码、请求校验、超长行丢弃
├── lib/models.js        模型规格常量、体积+sha256 校验、清单读取
├── lib/face.js          纯几何/张量数学：OpenCV 移植（检测解码、NMS、对齐、相似度）
├── lib/face-engine.js   ONNX 会话：YuNet + SFace 两个 session 的建立与推理
├── lib/runtime.js       方法分发（health / model.specs / model.ensure / face.*）
└── test/                node --test 单测（含真起进程的 CLI 端到端）
```

## 运行

```powershell
# 常驻（Go 侧用法）：按行读请求，直到 stdin 关闭
node main.js --models-dir <配置目录>\models\face --serve

# 单次：处理第一条请求后退出，便于手工调试
'{"id":"1","method":"health"}' | node main.js --models-dir <dir>

node main.js --version
node --test test/*.test.mjs
```

## 协议

* 一行一个 UTF-8 JSON 对象，`\n` 结尾，不做 pretty-print。
* **stdout 只有协议行**；日志、栈、usage 一律走 stderr —— 混一行人类可读文本进协议流，
  Go 侧就会把它当成畸形响应。
* 请求：`{"id":"<非空字符串>","method":"<非空字符串>","params":{…}}`（`params` 可省略）。
* 响应：`{"id":"…","ok":true,"result":{…}}` 或 `{"id":"…","ok":false,"error":{"code":"…","message":"…"}}`。
* 单行请求上限 8 MiB、单条响应上限 4 MiB。超长行**丢弃到下一个换行**（不然后续请求会错位）；
  响应超限回 `INTERNAL` 错误而**不截断**（半截 JSON 比错误更难查）。
* 错误码：领域 5 个 `MODEL_MISSING` / `MODEL_HASH_MISMATCH` / `DECODE_FAILED` / `INFER_FAILED` / `UNSUPPORTED`，
  协议层 2 个 `BAD_REQUEST`（畸形输入）/ `INTERNAL`（含响应超限、不可序列化）。
* 坐标与关键点一律为**接收缓冲区的像素坐标、左上原点**（不是归一化的）：Go 侧送进来的
  像素已经缩到长边 ≤ 1024，拿到结果后按同一个缩放系数映射回原图。

### 方法

| 方法 | 状态 | 说明 |
|---|---|---|
| `health` | 已实现 | 服务身份、协议版本、Node/平台/架构、模型目录与各模型是否就位（**不做哈希**，可被频繁探活） |
| `model.specs` | 已实现 | 该有哪些模型：`{models:[{id,kind,version,file,sizeBytes,sha256,license,licenseUrl,source}]}`；**不碰文件系统**，供主进程下载器决定拉什么；`sha256` 是唯一权威口径，主进程不再另抄一份 |
| `model.ensure` | 已实现 | 体积 + sha256 全量校验；缺失→`MODEL_MISSING`，不符→`MODEL_HASH_MISMATCH`；返回许可与来源供落库 |
| `face.detect` | 已实现 | `params:{image:{width,height,data},scoreThreshold?,nmsThreshold?,topK?}` → `{faces:[{score,x,y,width,height,landmarks:[[x,y]×5]}]}` |
| `face.embed` | 已实现 | `params:{image,landmarks:[[x,y]×5],includeAligned?}` → `{embedding:[128],norm}`；`embedding` 是**未归一化**的原始 128 维，调用方按需 L2 归一化（`norm` 即其模长）；`includeAligned:true` 时额外回传 `aligned:uint8[112×112×3]`（RGB 行优先，仅供对齐目视核对/调试，默认不回传） |
| `face.analyze` | 已实现 | 检测 + 对每张脸取特征，一次往返给全（索引器用）→ `{faces:[…detect 字段…,embedding,norm]}` |

`image.data` 是 **RGB8（交错、无 alpha）的 base64**，字节数必须恰好 `width*height*3`，
每边 ≤ 1024 px；不满足直接回 `DECODE_FAILED`。**解码在 Go 侧做**（仓库已有覆盖
JPEG/PNG/WebP/AVIF/HEIC 的纯 Go/WASM 解码器），sidecar 不引入任何图像解码依赖。

## 模型

规格常量在 `lib/models.js`，哈希来自
[.trellis/spec/emulsion-desktop/local-ai/face-model-selection.md](../../../.trellis/spec/emulsion-desktop/local-ai/face-model-selection.md)：

| id | 文件 | 体积 | sha256（前 8 位） | 许可 |
|---|---|---|---|---|
| `yunet` | `face_detection_yunet_2026may.onnx` | 229,738 B | `ebafce4e` | MIT |
| `sface` | `face_recognition_sface_2021dec.onnx` | 38,696,353 B | `0ba9fbfa` | Apache-2.0 |

选 **2026may** 而不是 2023mar 是硬约束：2023mar 把输入声明成固定 `[1,3,640,640]`，
onnxruntime 会严格校验（OpenCV 自己的推理器忽略声明形状，所以只在 ORT 上炸），
`Got invalid dimensions for input: input / index: 2 Got: 1152 Expected: 640`。
2026may 是同一份权重的重新导出（112 个 initializer 的 sha256 全等、106 个节点、12 个同名同序输出），
输入改成 `[1,3,"height","width"]` 动态形状，OpenCV 侧 7 张样图的检测结果完全一致。

两个权重都存在 **git-LFS**：`raw.githubusercontent.com` 返回的是 131 B 指针文本，
必须走 `media.githubusercontent.com/media/...`，且下载后强制校验 sha256（Step 3 的下载器负责）。
打包时必须随包附三份许可全文（YuNet MIT、SFace Apache-2.0、onnxruntime MIT）。

## 与 OpenCV 的一致性

`lib/face.js` 是 `opencv_zoo`（YuNet 的 `face_detect.cpp` + SFace 的 `face_recognize.cpp`）的逐行移植。
结论由 fixture 比对得出（生成器与报告在 `D:\tmp\face-probe`，非入库产物）：

| 检查 | 结果 |
|---|---|
| YuNet 输入 blob（BGR 平面 + 右下补零） | 与 `cv::dnn::blobFromImage` **逐字节相等**（0 处不符） |
| 检测解码（框/五官点/分数） | 与 OpenCV 差 ≤ 3.4e-5（float32 噪声） |
| 相似变换矩阵（Umeyama） | 差 ≤ 5.7e-14 |
| `alignCrop` 栅格化 | 最大差 1（定点插值舍入） |
| SFace 特征（同一对齐图喂 ORT） | cos = 1.00000000 |
| 端到端 `face.embed`（自己对齐自己算 blob） | cos ≥ 0.99999983 |

移植时踩过、且**必须原样保留**的三处约定：

1. YuNet 吃 **BGR 平面**（`blobFromImage` 默认不换通道），而进来的 buffer 是 RGB，所以要换一次；
   SFace 吃 **RGB 平面**（C++ 里源是 BGR 且 `swapRB=true`，与我们的 RGB 对齐图正好抵消，不要再换）。
   通道错位的表现极其隐蔽：人脸照样找得到，只是分数系统性偏低 ~1e-2。
2. `alignCrop` 的边界是 **BORDER_CONSTANT**：落在画面外的邻居像素按 0 参与加权，权重不缩减、
   也不复制边缘像素（"整像素判黑"会让贴边的脸多黑一圈，`two_people` 左脸就是这样被抓出来的）。
3. 模板均值用的是 C++ 里四舍五入后的 `56.0262 / 71.9008`，不是五点的真实均值，
   因此拟合残差本身就有 ~4e-5 —— 与 cv2 的输出一致，不要"顺手修正"。

## 依赖与打包

* 原生依赖只有 `onnxruntime-node@1.30.0`（N-API v6，无需按 Electron ABI 重建）；另有一个纯 JS 依赖 `@huggingface/tokenizers@0.2.0`（零运行时依赖、约 353 KB，`embedding@1` 用它把文本/图像序列编成 token）。两者都由 `build/fetch-inference-runtime.mjs` 整树 staging 到 `resources/inference/<平台>`，插件按 `MO_GALLERY_*_RUNTIME` 指到的目录加载——纯 JS 包不需要按平台裁剪，所以 staging 脚本里没有包白名单。
* `node_modules/` 不入库（`.gitignore` 的 `node_modules/`）；`pnpm-lock.yaml` 入库。
* `pnpm-workspace.yaml` 里 `allowBuilds: onnxruntime-node: true` 是**必需**的：pnpm 11 默认拦截
  依赖的构建脚本，不放行会在运行期才报"找不到 .node"。
* **linux/x64 上普通 `pnpm install` 会联网拉 CUDA/TensorRT EP**，需 `ONNXRUNTIME_NODE_INSTALL=skip`
  或 `--ignore-scripts`（Step 9 的安装目标会带上）。
* npm 包内含全部 5 个平台的二进制（解包约 287 MiB），打包时必须裁剪到目标平台；
  `darwin-x64` 在 1.30.0 里**已不存在**（官方文档仍声称支持，与实物矛盾）。
