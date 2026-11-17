# 各模型语法习惯与常见翻车修法

## 一、模型语法差异

### Stable Diffusion（SD 1.5 / SDXL）
- 权重语法：`(word:1.3)` 加强，`(word:0.7)` 减弱，范围建议 0.6–1.6，超过会失稳。
- 支持负面提示词，善加利用：`lowres, bad anatomy, extra fingers, watermark, text`。
- SDXL 对自然语言更友好，关键词堆叠收益下降。
- 常用参数：CFG 6–8，步数 25–35。

### Midjourney（v6 / v7）
- 自然语言描述优先，权重用 `::`（如 `cat::2 dog::1`）。
- 参数：`--ar 3:2`（画幅）、`--style raw`（弱化风格化）、`--s 0–1000`（风格化强度，默认 100）、`--no xxx`（负面）。
- 没有独立负面提示词框，用 `--no`。
- 描述语序影响权重：越靠前的词越重要。

### Flux
- 长自然语言描述效果最好，接近「写一段画面说明」。
- 对具体名词、材质、光线描述敏感，对「艺术家人名」弱化。
- 关键词堆叠反而劣化，简洁完整句子最优。

### 国产模型（即梦、可图、通义万相等）
- 多数对中文友好，可直接中文描述。
- 风格词用中文（「国风」「水墨」「电影感」）。
- 部分模型支持「参考图」与「风格参考」，比纯文字更稳。

## 二、常见翻车与修法

| 问题 | 原因 | 修法 |
|---|---|---|
| 手指多/粘连 | 人物手部出现，模型短板 | 负面加 `extra fingers, fused fingers, mutated hands`；或让手出画/藏起来 |
| 画面出现乱码文字 | 模型试图生成文字 | 负面加 `text, letters, watermark, signature, logo` |
| 构图跑偏（主体跑边） | 缺少构图描述 | 提示词加「centered composition」「rule of thirds」「subject in left third」 |
| 脸崩/多人脸不协调 | 人数多 | 减少人数；或加 `symmetrical faces, consistent faces` |
| 风格不统一（一半写实一半插画） | 风格词冲突 | 删到只剩一个主风格词 |
| 过曝/死白 | 缺光线描述 | 明确「soft overcast light」「golden hour, warm rim light」 |
| 质感假（塑料感） | 缺材质/胶片描述 | 加「Kodak Portra 400 grain」「matte skin texture」等具体材质词 |
| 出现水印/边框 | 训练数据残留 | 负面加 `watermark, border, frame, ui` |

## 三、负面提示词通用底版

```
lowres, blurry, jpeg artifacts, bad anatomy, extra fingers, fused fingers,
mutated hands, extra limbs, disfigured, deformed, watermark, signature, text,
letters, logo, cropped, out of frame, duplicate, cloned face
```

按需增删：不要文字就去掉 `text/letters`；要文字时反而要从负面里删掉，并加「清晰排版、正确拼写」。

## 四、画幅与构图

- 人像竖构图：`--ar 2:3` 或 `3:4`。
- 风光/电影感：`--ar 16:9` 或 `21:9`。
- 方图：`--ar 1:1`。
- 想要大面积留白（用于排版）：提示词写「negative space on the right」「minimal composition」，或画幅选竖长。
