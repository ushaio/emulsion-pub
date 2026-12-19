import assert from 'node:assert/strict'
import {
  buildFollowUpMessages,
  FOLLOW_UP_MAX_CHARS,
  FOLLOW_UP_MAX_COUNT,
  FOLLOW_UP_MIN_COUNT,
  FOLLOW_UP_SYSTEM_PROMPT,
  parseFollowUpSuggestions,
  readMessageFollowUps,
  resolveFollowUpLimit,
  withMessageFollowUps,
} from '../src/lib/ai-assistant/chat/follow-ups'

// 1. 提示词：system 给规则（含 3 / 4 / 5 条各自触发的对话形态），user 带上最后一轮对话；
//    过长的回复掐头去尾，不整篇灌进去。
assert.match(FOLLOW_UP_SYSTEM_PROMPT, /3 条 —— /)
assert.match(FOLLOW_UP_SYSTEM_PROMPT, /4 条 —— /)
assert.match(FOLLOW_UP_SYSTEM_PROMPT, /5 条 —— /)
assert.match(FOLLOW_UP_SYSTEM_PROMPT, /不要默认给满 5 条/)
const built = buildFollowUpMessages({
  userText: '帮我把这组照片写成一段介绍',
  assistantText: `开头${'很长的正文'.repeat(2000)}结尾`,
})
assert.equal(built.length, 2)
assert.equal(built[0]?.role, 'system')
assert.equal(built[0]?.text, FOLLOW_UP_SYSTEM_PROMPT)
assert.equal(built[1]?.role, 'user')
assert.match(built[1]?.text ?? '', /用户：帮我把这组照片写成一段介绍/)
assert.match(built[1]?.text ?? '', /助手：开头/, '保留回复的开头')
assert.match(built[1]?.text ?? '', /结尾/, '保留回复的结尾')
assert.match(built[1]?.text ?? '', /决定条数（3、4 或 5 条）/)
assert.ok((built[1]?.text ?? '').length < 3400, '过长的回复会被截断')

// 1b. 条数上限：助手以问句收尾（等用户做决定 / 补信息）→ 最多 3 条；其余放开到 5 条，
//     实际给 3 / 4 / 5 条由提示词按对话形态决定。
assert.equal(resolveFollowUpLimit('要我直接帮你改吗？'), FOLLOW_UP_MIN_COUNT)
assert.equal(resolveFollowUpLimit('要我直接帮你改吗?'), FOLLOW_UP_MIN_COUNT)
assert.equal(resolveFollowUpLimit('需要我继续吗？\n'), FOLLOW_UP_MIN_COUNT)
assert.equal(resolveFollowUpLimit('**需要我继续吗？**'), FOLLOW_UP_MIN_COUNT)
assert.equal(resolveFollowUpLimit('“要不要保存？”'), FOLLOW_UP_MIN_COUNT)
assert.equal(resolveFollowUpLimit('已保存到草稿箱。'), FOLLOW_UP_MAX_COUNT)
assert.equal(resolveFollowUpLimit('第一段。\n\n要我继续吗？\n\n另外第二点已经处理好了。'), FOLLOW_UP_MAX_COUNT)
assert.equal(resolveFollowUpLimit(''), FOLLOW_UP_MAX_COUNT)

const five = ['确认执行', '换个方案', '补充说明', '先看看效果', '再说一遍']
// 问句收尾：即便模型给了 5 条，也只保留前 3 条。
assert.deepEqual(
  parseFollowUpSuggestions(JSON.stringify(five)).slice(0, resolveFollowUpLimit('要我直接改吗？')),
  ['确认执行', '换个方案', '补充说明'],
)
// 常规回复：模型按规则自选的 4 条或 3 条原样保留，不强行补到 5 条。
assert.deepEqual(
  parseFollowUpSuggestions(JSON.stringify(five.slice(0, 4))).slice(0, resolveFollowUpLimit('已经处理好了。')),
  five.slice(0, 4),
)
assert.deepEqual(
  parseFollowUpSuggestions(JSON.stringify(five.slice(0, 3))).slice(0, resolveFollowUpLimit('已经处理好了。')),
  five.slice(0, 3),
)

// 2. 整段 JSON 数组。
assert.deepEqual(
  parseFollowUpSuggestions('["改成更口语的语气", "再精简一些", "保留原来的标题"]'),
  ['改成更口语的语气', '再精简一些', '保留原来的标题'],
)

// 3. 带 ```json 围栏。
assert.deepEqual(
  parseFollowUpSuggestions('```json\n["帮我起三个标题", "把开头再收紧一点", "直接发布"]\n```'),
  ['帮我起三个标题', '把开头再收紧一点', '直接发布'],
)

// 4. 前后夹着说明文字，从里面抠出数组。
assert.deepEqual(
  parseFollowUpSuggestions('好的，以下是用户可能的回复：\n["继续补充细节", "换成英文版本", "先保存草稿"]\n希望有帮助。'),
  ['继续补充细节', '换成英文版本', '先保存草稿'],
)

// 5. 对象包着数组。
assert.deepEqual(
  parseFollowUpSuggestions('{"followUps": ["再试试胶片风格", "放大这一张", "导出原图"]}'),
  ['再试试胶片风格', '放大这一张', '导出原图'],
)

// 6. JSON 不成立时逐行兜底：剥掉列表前缀与包裹引号，跳过说明行与残片。
assert.deepEqual(
  parseFollowUpSuggestions([
    '以下是你可能想说的：',
    '- “继续处理下一张”',
    '1. 帮我换个思路',
    '2、把结果保存下来',
    '• 再详细说说第二步',
  ].join('\n')),
  ['继续处理下一张', '帮我换个思路', '把结果保存下来', '再详细说说第二步'],
)

// 7. 去重、截断到 5 条、过滤超长句与空串。
const many = parseFollowUpSuggestions(JSON.stringify([
  '继续', '继续', '', '   ', '改成横版构图', '把颜色调暖一点', '加上摄影师署名', '帮我写一段发布文案', '最后一条不会出现',
]))
assert.equal(many.length, FOLLOW_UP_MAX_COUNT)
assert.deepEqual(many, ['继续', '改成横版构图', '把颜色调暖一点', '加上摄影师署名', '帮我写一段发布文案'])
assert.deepEqual(parseFollowUpSuggestions(JSON.stringify(['好'.repeat(FOLLOW_UP_MAX_CHARS + 1), '可以', '继续'])), ['可以', '继续'])
assert.deepEqual(parseFollowUpSuggestions('[]'), [])
assert.deepEqual(parseFollowUpSuggestions('   '), [])
assert.deepEqual(parseFollowUpSuggestions('{"error": "no"}'), [])
assert.deepEqual(parseFollowUpSuggestions('[{broken json'), [])

// 8. metadata 读写：只认字符串数组，原 metadata 字段原样保留。
assert.deepEqual(
  readMessageFollowUps({ type: 'assistant_trace', blocks: [], followUps: ['继续', 7, '继续', ' 换个说法 ', ''] }),
  ['继续', '换个说法'],
)
assert.deepEqual(readMessageFollowUps(null), [])
assert.deepEqual(readMessageFollowUps('followUps'), [])
assert.deepEqual(readMessageFollowUps({ followUps: '继续' }), [])
assert.deepEqual(readMessageFollowUps({ type: 'assistant_trace', blocks: [] }), [])

const merged = withMessageFollowUps({ type: 'assistant_trace', blocks: [{ type: 'text', id: 'a', text: 'hi' }] }, ['继续', '换个说法'])
assert.equal(merged.type, 'assistant_trace')
assert.deepEqual(merged.blocks, [{ type: 'text', id: 'a', text: 'hi' }])
assert.deepEqual(merged.followUps, ['继续', '换个说法'])
assert.deepEqual(withMessageFollowUps(undefined, ['继续']), { followUps: ['继续'] })
assert.deepEqual(withMessageFollowUps(['not', 'a', 'record'], ['继续']), { followUps: ['继续'] })
assert.deepEqual(readMessageFollowUps(merged), ['继续', '换个说法'])

console.log('follow-ups tests passed')