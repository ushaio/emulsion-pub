/**
 * 把一份生成参数快照真正跑起来。
 *
 * 独立成模块的原因：同一份快照有两个消费者 —— 生图页提交时（`pages/AiImagePage.tsx`），
 * 以及「我的作品 → AI图片」里点「重试」时（`store/ai-image-jobs.ts` 的 `retry`）。两处必须
 * 走同一段拼装逻辑，否则重试出来的东西和当初那次迟早会对不上（两张输入图、蒙版、模型都是按
 * 通道分派的，见 `lib/api/desktop-library.ts` 的 `GenerateAiImage`）。
 */

import { GenerateAiImage } from '@/lib/api/desktop-library'
import type { RepaintChannel } from '@/lib/photo-repaint/client'
import { useCloudService } from '@/store/cloud-service'
import type { AiImageJobContext, AiImageJobResult } from './job'

import type { AiImageJobRequest } from './records'
import { buildRepaintCropPlan, compositeRepaintResult, REPAINT_SUBJECT_PROMPT } from './repaint-crop'

/** 当前生效的生成通道：与生图页读的是同一个设置。 */
export function currentAiImageChannel(): RepaintChannel {
  return useCloudService.getState().service === 'mo' ? 'cloud' : 'local'
}

/**
 * 局部重绘的「裁片 + 位置提示词 + 贴回」链路（见 repaint-crop.ts）：
 * 不再把蒙版发给 provider，而是裁出重绘区域交给任意图生图模型，再把结果只在
 * 蒙版区域内贴回 —— 模型不支持 mask 协议也能局部重绘。
 * MO云 云图只有 id、拿不到本地像素，拿不到 dataUrl 时由调用方回落旧链路。
 */
async function runCropRepaint(
  request: AiImageJobRequest,
  targetDataUrl: string,
  maskDataUrl: string,
  context: AiImageJobContext,
): Promise<AiImageJobResult> {
  context.onStatus?.('正在按涂抹区域裁剪目标图...')
  const plan = await buildRepaintCropPlan(targetDataUrl, maskDataUrl)
  // 提示词 = 用户指令 + 主体约束（涂抹难免越出主体一圈，把编辑压回主体上）
  // + 方位提示（重绘区接近整图时没有「其余部分」，不加）。
  const prompt = [request.prompt, REPAINT_SUBJECT_PROMPT, plan.regionHint].filter(Boolean).join('\n\n')
  const result = await GenerateAiImage({
    prompt,
    conversationTitle: request.conversationTitle,
    imageModel: request.channel === 'local' ? request.model : undefined,
    imageSize: plan.imageSize,
    targetImageUrl: plan.cropDataUrl,
    onStatus: context.onStatus,
    signal: context.signal,
    service: request.channel === 'cloud' ? 'mo' : 'self',
  })
  context.onStatus?.('正在把生成结果贴回原图...')
  const imageUrl = await compositeRepaintResult(targetDataUrl, result.url, maskDataUrl, plan.rect)
  return { imageUrl }
}

export async function runAiImageJob(
  request: AiImageJobRequest,
  context: AiImageJobContext,
): Promise<AiImageJobResult> {
  // 「文生图」的目标图是可选的：没给就是纯文字生图，给了就按提示词改这张图。
  // 「图生图」两张都要给：目标图是被修改的底图，参考图只提供风格 / 构图。
  // 「局部重绘」只发目标图 —— 蒙版与它严格对齐，多一张参考图 provider 会直接拒。
  //
  // 旧快照（这次语义调整之前建的）只有 `reference`，那时它就是被改的底图，所以回落到它 ——
  // 否则「重试」一条老记录会悄悄退化成纯文生图，结果和当初那次完全不是一回事。
  const target = request.target ?? request.reference
  // 参考图（只管风格）只在图生图里发，且必须来自新快照：局部重绘多一张图 provider 直接拒，
  // 而旧快照的那张 `reference` 上面已经当成目标图用掉了，不能重复发第二遍。
  const reference = request.target && request.mode === 'image' ? request.reference : undefined
  // 局部重绘优先走客户端合成（裁片 + 贴回），蒙版协议不再依赖 provider 支持；
  // 只有拿不到目标图像素（MO云 云图只有 id）时才回落到「蒙版直发 provider」。
  if (request.mode === 'repaint' && target?.dataUrl && request.maskDataUrl) {
    return runCropRepaint(request, target.dataUrl, request.maskDataUrl, context)
  }
  const result = await GenerateAiImage({
    prompt: request.prompt,
    conversationTitle: request.conversationTitle,
    // 模型只对本地通道有意义：MO云 那次请求由官网按站点配置选模型，送进去也会被忽略。
    imageModel: request.channel === 'local' ? request.model : undefined,
    imageSize: request.imageSize,
    targetImageUrl: target?.dataUrl,
    referenceImageUrl: reference?.dataUrl,
    targetCloudImageId: target?.cloudImageId,
    referenceCloudImageId: reference?.cloudImageId,
    maskDataUrl: request.mode === 'repaint' ? request.maskDataUrl : undefined,
    onStatus: context.onStatus,
    signal: context.signal,
    service: request.channel === 'cloud' ? 'mo' : 'self',
  })
  return { imageUrl: result.url }
}
