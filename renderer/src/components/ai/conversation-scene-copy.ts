import { BookMarked, Images, LayoutTemplate, Sparkles, TrendingUp, Users } from 'lucide-react'
import type { AiSceneId } from '@/lib/ai-assistant/scene'

interface PromptItem {
  tag: string
  text: string
}

export type EmptyStateScene = AiSceneId

export interface EmptyStateCopy {
  eyebrow: string
  title: string
  promptsLabel: string
  prompts: PromptItem[]
}

/** 浮窗空态的标记图标：跟着场景换，用户一眼就知道助手此刻在看哪一屏。 */
export const SCENE_MARK_ICON: Record<EmptyStateScene, typeof Sparkles> = {
  article: BookMarked,
  library: Images,
  zine: LayoutTemplate,
  ops: TrendingUp,
  accounts: Users,
}

/**
 * 浮窗在各场景下的开场：说的是「眼前这一屏能问什么」。
 *
 * 为什么不用「随手一问」那套通用文案：用户点开球是因为看见了具体的东西 ——
 * 一张照片、一个跨页、一篇写了一半的稿子。开场直接把那一屏的可能性摆出来，
 * 比「想聊点什么？」有用得多。四组提示都与该场景真正可用的工具对得上
 * （见 `lib/ai-assistant/scene.ts` 的 `primaryTools`），不承诺做不到的事。
 */
export const SCENE_EMPTY_STATE_COPY: Record<EmptyStateScene, Record<'zh' | 'en', EmptyStateCopy>> = {
  article: {
    zh: {
      eyebrow: '文章编辑',
      title: '一起完善这篇文章',
      promptsLabel: '就着当前正文',
      prompts: [
        { tag: '通读全文', text: '读一遍当前这篇正文，指出三处最该改的地方' },
        { tag: '润色开头', text: '把开头一段改得更具体，别加形容词' },
        { tag: '检查配图', text: '看看正文里的配图位置，建议哪几处该补图' },
        { tag: '发布前校验', text: '做一遍发布前的内容校验：检查当前正文的用词、错别字、标点符号和多余的空格，先列出问题和修改建议，再用 page_apply_edit（scope 设为 document）提交修正后的整篇正文，让我在编辑器里接受或拒绝' },
      ],
    },
    en: {
      eyebrow: 'Article editor',
      title: 'Work on this article',
      promptsLabel: 'Against the open draft',
      prompts: [
        { tag: 'Review the draft', text: 'Read the open draft and point out the three weakest passages' },
        { tag: 'Refine the opening', text: 'Rewrite the opening paragraph to be more concrete, no adjectives' },
        { tag: 'Review images', text: 'Look at where images sit in the draft and suggest gaps' },
        { tag: 'Pre-publish check', text: 'Run a pre-publish content check on the open draft: review wording, typos, punctuation and stray spaces. List the issues and fixes, then submit the corrected full article with page_apply_edit (scope "document") so I can accept or reject the diff in the editor' },
      ],
    },
  },
  library: {
    zh: {
      eyebrow: '本地资源库',
      title: '一起整理这些素材',
      promptsLabel: '当前文件夹与筛选',
      prompts: [
        { tag: '挑选封面', text: '这一屏里哪些照片适合当封面？说说理由' },
        { tag: '按地点分组', text: '按拍摄地点把这一屏的照片分个组' },
        { tag: '挑选九宫格', text: '从这一屏里挑九张，凑一组有节奏的九宫格' },
      ],
    },
    en: {
      eyebrow: 'Resource library',
      title: 'Work with these assets',
      promptsLabel: 'Current folder and filters',
      prompts: [
        { tag: 'Pick', text: 'Which photos in this view would carry a cover? Say why' },
        { tag: 'Group', text: 'Group the photos in this view by where they were shot' },
        { tag: 'Grid', text: 'Choose nine from this view for a paced nine-grid set' },
      ],
    },
  },
  zine: {
    zh: {
      eyebrow: '影集编辑',
      title: '这一跨页，怎么排更好？',
      promptsLabel: '当前跨页',
      prompts: [
        { tag: '诊断', text: '看看当前这一跨页的排版，指出最明显的问题' },
        { tag: '文案', text: '给这一跨页写一段图注，克制一点' },
        { tag: '快速成刊', text: '/快速成刊 ' },
      ],
    },
    en: {
      eyebrow: 'Zine editor',
      title: 'How should this spread read?',
      promptsLabel: 'The open spread',
      prompts: [
        { tag: 'Critique', text: 'Look at the open spread and name the most obvious layout problem' },
        { tag: 'Caption', text: 'Write a restrained caption for this spread' },
        { tag: 'Quick compose', text: '/quick-compose ' },
      ],
    },
  },
  ops: {
    zh: {
      eyebrow: '运营雷达',
      title: '这批素材，怎么用？',
      promptsLabel: '当前批次',
      prompts: [
        { tag: '提炼', text: '把这批素材里最有价值的三个点提炼出来' },
        { tag: '选题', text: '就这批素材，给五个能落地的选题' },
        { tag: '补充', text: '这批素材还缺什么角度？我可以补链接' },
      ],
    },
    en: {
      eyebrow: 'Ops radar',
      title: 'What is in this batch?',
      promptsLabel: 'Current batch',
      prompts: [
        { tag: 'Extract', text: 'Pull the three most valuable points out of this batch' },
        { tag: 'Angles', text: 'Give me five workable story angles from this batch' },
        { tag: 'Gaps', text: 'What angle is missing here? I can add links' },
      ],
    },
  },
  accounts: {
    zh: {
      eyebrow: '社媒平台',
      title: '这些账号，怎么管？',
      promptsLabel: '当前账号清单',
      prompts: [
        { tag: '盘点', text: '看下我现在登记了哪些社媒账号，按平台列一下' },
        { tag: '查登录态', text: '检查一下现在哪些账号的登录态已经掉线了' },
        { tag: '登录接入', text: '帮我扫码登录接入一个新账号，平台是小红书' },
      ],
    },
    en: {
      eyebrow: 'Social accounts',
      title: 'Manage these accounts',
      promptsLabel: 'Current account list',
      prompts: [
        { tag: 'Inventory', text: 'List the social accounts I have registered, grouped by platform' },
        { tag: 'Login state', text: 'Check which accounts are signed out right now' },
        { tag: 'Sign in', text: 'Let me scan a QR code to sign in and add a Xiaohongshu account' },
      ],
    },
  },
}
