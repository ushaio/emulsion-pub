import test from 'node:test'
import assert from 'node:assert/strict'

import { MoEditorCore } from '../src/core/editor-core.ts'
import { Schema, defaultSchema, builtinNodes, builtinMarks } from '../src/model/schema.ts'
import type { SchemaSpec } from '../src/model/schema.ts'
import { parseMarkdown, repairTextStyleDirectives, serializeMarkdown } from '../src/serialize/markdown.ts'
import { renderHTML, renderTextContent } from '../src/serialize/html.ts'
import {
  collectLeafBlocks,
  findTextblockAt,
  nodeSize,
  pathStartPos,
} from '../src/model/document.ts'
import type { MoMark, MoNode } from '../src/model/types.ts'

function core(markdown: string, plugins?: ConstructorParameters<typeof MoEditorCore>[0]['plugins']) {
  const instance = new MoEditorCore({ initialMarkdown: markdown, plugins })
  instance.historyGroupingMs = 0
  return instance
}

function textPos(markdown: string, text: string, occurrence = 0): number {
  const instance = core(markdown)
  const leaf = collectLeafBlocks(instance.doc, instance.schema).filter((entry) => entry.textblock)[occurrence]
  assert.ok(leaf, `找不到第 ${occurrence} 个文本块`)
  const plain = (leaf.node.content ?? []).map((child) => child.text ?? '').join('')
  const offset = plain.indexOf(text)
  assert.ok(offset >= 0, `块内找不到文本 ${text}`)
  return leaf.start + 1 + offset
}

test('默认 Schema 接受空文档并拒绝非法结构', () => {
  const doc = parseMarkdown('# 标题\n\n正文')
  assert.deepEqual(defaultSchema.validate(doc), [])

  const bad: MoNode = { type: 'doc', content: [{ type: 'image', attrs: { src: 'a.png' } }] }
  const errors = defaultSchema.validate(bad)
  assert.ok(errors.length > 0)
  // 自定义节点 / mark 可扩展
  const spec: SchemaSpec = {
    nodes: { ...builtinNodes, callout: { group: 'block', content: 'block+' } },
    marks: { ...builtinMarks, highlight: {} },
  }
  const schema = new Schema(spec)
  const custom: MoNode = {
    type: 'doc',
    content: [
      { type: 'callout', content: [{ type: 'paragraph', content: [{ type: 'text', text: '注意', marks: [{ type: 'highlight' }] }] }] },
    ],
  }
  assert.deepEqual(schema.validate(custom), [])
})

test('Markdown 解析与序列化往返', () => {
  const source = [
    '# 标题',
    '',
    '一段 **粗体**、*斜体*、~~删除线~~、`行内代码` 和 [链接](https://example.com "示例")。',
    '',
    '- 第一项',
    '- 第二项',
    '  - 嵌套项',
    '',
    '1. 步骤一',
    '2. 步骤二',
    '',
    '> 引用第一段',
    '>',
    '> 引用第二段',
    '',
    '```ts',
    'const a = 1',
    '',
    'console.log(a)',
    '```',
    '',
    '---',
    '',
    '![图片](https://example.com/a.png "封面")',
  ].join('\n')

  const doc = parseMarkdown(source)
  assert.deepEqual(defaultSchema.validate(doc), [])
  const markdown = serializeMarkdown(doc)
  const again = parseMarkdown(markdown)
  assert.equal(serializeMarkdown(again), markdown)

  const bodies = doc.content!
  assert.equal(bodies[0].type, 'heading')
  assert.equal(bodies[0].attrs?.level, 1)
  assert.equal(bodies[2].type, 'bulletList')
  assert.equal(bodies[2].content![1].content![1].type, 'bulletList')
  assert.equal(bodies[5].type, 'codeBlock')
  assert.equal(bodies[5].attrs?.language, 'ts')
  assert.equal(bodies[6].type, 'horizontalRule')
  assert.equal(bodies[7].content![0].type, 'image')
})

test('HTML 输出与纯文本提取', () => {
  const doc = parseMarkdown('# 标题\n\n**粗体**与[链接](https://a.com)')
  const html = renderHTML(doc)
  assert.ok(html.includes('<h1>标题</h1>'))
  assert.ok(html.includes('<strong>粗体</strong>'))
  assert.ok(html.includes('<a href="https://a.com"'))
  assert.equal(renderTextContent(doc), '标题\n粗体与链接')
})

test('输入文本、撤销与重做', () => {
  const editor = core('正文')
  editor.setSelection(3)
  assert.equal(editor.insertText('内容'), true)
  assert.equal(editor.getMarkdown(), '正文内容')

  editor.setSelection(5)
  editor.toggleMark('bold')
  editor.insertText('加粗')
  assert.equal(editor.getMarkdown(), '正文内容**加粗**')

  assert.equal(editor.undo(), true)
  assert.equal(editor.getMarkdown(), '正文内容')
  assert.equal(editor.undo(), true)
  assert.equal(editor.getMarkdown(), '正文')
  assert.equal(editor.redo(), true)
  assert.equal(editor.getMarkdown(), '正文内容')
  assert.equal(editor.canUndo, true)
  assert.equal(editor.canRedo, true)
})

test('选区加粗 / 取消加粗并维护格式状态', () => {
  const editor = core('你好世界')
  const from = textPos('你好世界', '好世')
  editor.setSelection(from, from + 2)
  assert.equal(editor.toggleMark('bold'), true)
  assert.equal(editor.getMarkdown(), '你**好世**界')
  const state = editor.getFormatState()
  assert.ok(state.marks.includes('bold'))

  editor.setSelection(from, from + 2)
  assert.equal(editor.toggleMark('bold'), true)
  assert.equal(editor.getMarkdown(), '你好世界')
})

test('Enter 分段与 Backspace 合并', () => {
  const editor = core('第一段第二段')
  editor.setSelection(textPos('第一段第二段', '第') + 3)
  assert.equal(editor.splitBlock(), true)
  assert.equal(editor.getMarkdown(), '第一段\n\n第二段')

  // 光标停在第二段开头，Backspace 把两段合并
  const second = collectLeafBlocks(editor.doc, editor.schema)[1]
  editor.setSelection(second.start + 1)
  assert.equal(editor.joinBackward(), true)
  assert.equal(editor.getMarkdown(), '第一段第二段')
})

test('标题与代码块切换、对齐与文字样式', () => {
  const editor = core('标题文字')
  editor.setSelection(1)
  assert.equal(editor.setBlockType('heading', { level: 2 }), true)
  assert.equal(editor.getMarkdown(), '## 标题文字')
  assert.equal(editor.getFormatState().headingLevel, 2)

  assert.equal(editor.executeFormatCommand({ command: 'setAlign', align: 'center' }).ok, true)
  assert.equal(editor.getFormatState().align, 'center')
  assert.ok(editor.getHTML().includes('text-align:center'))

  editor.setSelection(1, 3)
  assert.equal(editor.executeFormatCommand({ command: 'setFontSize', value: '18px' }).ok, true)
  assert.equal(editor.getFormatState().fontSize, '18px')
  assert.ok(editor.getHTML().includes('font-size:18px'))
  assert.equal(editor.executeFormatCommand({ command: 'clearFormatting' }).ok, true)
  assert.equal(editor.getFormatState().blockType, 'paragraph')
  assert.equal(editor.getFormatState().align, 'left')
  assert.equal(editor.getHTML().includes('font-size'), false)

  const codeEditor = core('const a = 1')
  codeEditor.setSelection(1)
  assert.equal(codeEditor.setBlockType('codeBlock', { language: 'ts' }), true)
  assert.equal(codeEditor.getMarkdown(), '```ts\nconst a = 1\n```')
  // 代码块内 Enter 换行而不是分段
  codeEditor.setSelection(7)
  assert.equal(codeEditor.splitBlock(), true)
  assert.equal(codeEditor.getMarkdown(), '```ts\nconst \na = 1\n```')
})

test('列表、列表项分段与引用切换', () => {
  const editor = core('第一项\n\n第二项')
  const firstStart = collectLeafBlocks(editor.doc, editor.schema)[0].start + 1
  editor.setSelection(firstStart)
  assert.equal(editor.toggleList('bulletList'), true)
  assert.equal(editor.getMarkdown(), '- 第一项\n\n第二项')

  // 光标放到列表项末尾回车：新起一个列表项
  const item = collectLeafBlocks(editor.doc, editor.schema)[0]
  editor.setSelection(item.end - 1)
  assert.equal(editor.splitBlock(), true)
  const blocks = editor.doc.content!
  assert.equal(blocks[0].type, 'bulletList')
  assert.equal(blocks[0].content!.length, 2)
  assert.equal(blocks[0].content![0].type, 'listItem')

  // 新列表项再切回列表类型会整体解除
  editor.setSelection(editor.selection.anchor)
  assert.equal(editor.toggleList('bulletList'), true)
  assert.equal(editor.getMarkdown().startsWith('- '), false)

  const quoteEditor = core('第一段\n\n第二段')
  quoteEditor.setSelection(1)
  assert.equal(quoteEditor.toggleBlockquote(), true)
  assert.equal(quoteEditor.getMarkdown(), '> 第一段\n\n第二段')
  quoteEditor.setSelection(3)
  assert.equal(quoteEditor.toggleBlockquote(), true)
  assert.equal(quoteEditor.getMarkdown(), '第一段\n\n第二段')
})

test('整块插入：分割线、粘贴 Markdown、图片占位', () => {
  const editor = core('第一段')
  editor.setSelection(4)
  assert.equal(editor.insertHorizontalRule(), true)
  assert.equal(editor.getMarkdown(), '第一段\n\n---')
  assert.equal(editor.getFormatState().editable, true)

  const paste = core('开头结尾')
  paste.setSelection(3)
  assert.equal(paste.insertMarkdown('## 插入标题\n\n- 列表项'), true)
  const markdown = paste.getMarkdown()
  assert.ok(markdown.includes('## 插入标题'))
  assert.ok(markdown.includes('- 列表项'))
  assert.deepEqual(defaultSchema.validate(paste.doc), [])

  // 把光标放到空文档并替换为空段落
  const empty = core('')
  assert.equal(empty.insertMarkdown('# 新标题'), true)
  assert.equal(empty.getMarkdown(), '# 新标题')
})

test('只读状态拒绝用户编辑但允许 API 写入', () => {
  const editor = new MoEditorCore({ initialMarkdown: '内容', readOnly: true })
  editor.setSelection(1)
  assert.equal(editor.insertText('改'), false)
  assert.equal(editor.getMarkdown(), '内容')
  assert.equal(editor.setMarkdown('新内容'), true)
  assert.equal(editor.getMarkdown(), '新内容')
})

test('插件：扩展 Schema、Markdown 预处理、命令与变更回调', () => {
  const calls: string[] = []
  let schemaSeen = false
  const plugin = {
    id: 'callout',
    extendSchema: (spec: SchemaSpec): SchemaSpec => {
      schemaSeen = true
      return {
        ...spec,
        nodes: { ...spec.nodes, callout: { group: 'block', content: 'block+' } },
      }
    },
    transformMarkdown: (markdown: string) => markdown.replace(/^::callout$/gm, '> 提示'),
    commands: {
      shout: () => {
        calls.push('shout')
        return true
      },
    },
    onLoad: (context: { registerCommand: (id: string, fn: () => boolean) => void }) => {
      context.registerCommand('ping', () => {
        calls.push('ping')
        return true
      })
    },
    onChange: (markdown: string) => {
      calls.push(`change:${markdown.length > 0}`)
    },
  }
  const editor = new MoEditorCore({ initialMarkdown: '::callout\n\n正文', plugins: [plugin] })
  assert.ok(schemaSeen)
  assert.equal(editor.getMarkdown(), '> 提示\n\n正文')
  assert.equal(editor.runPluginCommand('shout'), true)
  assert.equal(editor.runPluginCommand('callout:ping'), true)
  assert.ok(calls.includes('shout'))
  assert.ok(calls.includes('ping'))

  // 自定义节点文档可通过 setDoc 写入并渲染
  const customDoc: MoNode = {
    type: 'doc',
    content: [
      {
        type: 'callout',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '提示内容' }] }],
      },
    ],
  }
  assert.equal(editor.setDoc(customDoc), true)
  assert.deepEqual(editor.schema.validate(editor.doc), [])
  assert.equal(editor.getHTML().includes('data-mo-type="callout"'), true)
  assert.ok(calls.some((entry) => entry.startsWith('change:')))
})

test('位置模型：路径起点与节点尺寸', () => {
  const doc = parseMarkdown('# 标题\n\n段落')
  const heading = doc.content![0]
  const paragraph = doc.content![1]
  assert.equal(nodeSize(heading), 2 + 2)
  assert.equal(pathStartPos(doc, [0]), 0)
  assert.equal(pathStartPos(doc, [1]), nodeSize(heading))
  assert.equal(findTextblockAt(doc, defaultSchema, 2)?.node, heading)
  const blocks = collectLeafBlocks(doc, defaultSchema)
  assert.equal(blocks.length, 2)
  assert.equal(blocks[1].start, nodeSize(heading))
  assert.equal(blocks[1].start + 1 + nodeSize(paragraph) - 2, blocks[1].end - 1)
})

test('区块指令（媒体卡 / 样式容器）原文往返保留', () => {
  const source = [
    '前言',
    '',
    '::media{kind="image" src="https://a.com/1.jpg" title="封面" photoId="p1"}',
    '',
    ':::text-style{font="hei" size="32"}',
    '',
    '带样式的空行',
    '',
    ':::',
    '',
    '结尾',
  ].join('\n')
  const doc = parseMarkdown(source)
  assert.deepEqual(defaultSchema.validate(doc), [])
  assert.equal(doc.content![0].type, 'paragraph')
  assert.equal(doc.content![1].type, 'directiveBlock')
  assert.equal(doc.content![1].attrs?.raw, '::media{kind="image" src="https://a.com/1.jpg" title="封面" photoId="p1"}')
  assert.equal(doc.content![2].type, 'directiveBlock')
  assert.ok(String(doc.content![2].attrs?.raw).startsWith(':::text-style{font="hei" size="32"}'))
  assert.equal(serializeMarkdown(doc), source)
})

test('插入指令块并按原文定位更新（上传占位解析）', () => {
  const editor = core('正文')
  editor.setSelection(3)
  assert.equal(editor.insertDirectiveBlock('::media{kind="upload" uploadId="u1" title="a.jpg" status="uploading"}'), true)
  const markdown = editor.getMarkdown()
  assert.ok(markdown.includes('::media{kind="upload" uploadId="u1" title="a.jpg" status="uploading"}'))
  assert.deepEqual(defaultSchema.validate(editor.doc), [])

  const updated = editor.updateDirectiveBlock(
    (raw) => raw.includes('uploadId="u1"'),
    () => '::media{kind="image" src="https://a.com/a.jpg" title="a.jpg" photoId="p1"}',
  )
  assert.equal(updated, true)
  assert.ok(editor.getMarkdown().includes('::media{kind="image" src="https://a.com/a.jpg" title="a.jpg" photoId="p1"}'))
  assert.equal(editor.getMarkdown().includes('kind="upload"'), false)

  // 匹配不到时不改动
  assert.equal(
    editor.updateDirectiveBlock((raw) => raw.includes('missing'), () => '::media{kind="image"}'),
    false,
  )
})

test('Milkdown 行内文字样式指令（:text-style[...]）往返保留', () => {
  const source = '这是一段 :text-style[带样式的文字]{font="hei" size="32" color="#ff0000"} 和 :text-style[下划线]{underline="true"} 正常文字'
  const doc = parseMarkdown(source)
  assert.deepEqual(defaultSchema.validate(doc), [])
  const serialized = serializeMarkdown(doc)
  assert.ok(serialized.includes(':text-style[带样式的文字]{font="hei" size="32" color="#ff0000"}'))
  assert.ok(serialized.includes(':text-style[下划线]{underline="true"}'))
  assert.equal(serializeMarkdown(parseMarkdown(serialized)), serialized)

  const editor = core(source)
  const html = editor.getHTML()
  assert.ok(html.includes('Microsoft YaHei'))
  assert.ok(html.includes('font-size:32px'))
  assert.ok(html.includes('color:#ff0000'))
  assert.ok(html.includes('<u>下划线</u>'))

  // 加粗里的文字样式：切回 Milkdown 后仍是合法的指令 + 强调组合
  const nested = parseMarkdown('**粗体 :text-style[嵌套]{size="20"}**')
  const nestedMarkdown = serializeMarkdown(nested)
  assert.ok(nestedMarkdown.includes(':text-style[**嵌套**]{size="20"}'))
  assert.equal(serializeMarkdown(parseMarkdown(nestedMarkdown)), nestedMarkdown)
})

test('修复被旧版写坏的 text-style 指令（\\[文字]{font=…}）并在解析时还原样式', () => {
  const corrupted = [
    '\\[前几天没赶上快闪店活动，不免有些遗憾。]{font="pingfang" size="14"}',
    '',
    '\\[文字]{underline="true"}',
  ].join('\n')
  const repaired = repairTextStyleDirectives(corrupted)
  assert.equal(
    repaired,
    [
      ':text-style[前几天没赶上快闪店活动，不免有些遗憾。]{font="pingfang" size="14"}',
      '',
      ':text-style[文字]{underline="true"}',
    ].join('\n'),
  )
  // 幂等：标准指令再跑一遍不变
  assert.equal(repairTextStyleDirectives(repaired), repaired)

  // MoEditor 直接解析残留写法：样式还原，序列化回标准指令
  const doc = parseMarkdown(corrupted)
  assert.deepEqual(defaultSchema.validate(doc), [])
  const markdown = serializeMarkdown(doc)
  assert.ok(markdown.includes(':text-style[前几天没赶上快闪店活动，不免有些遗憾。]{font="pingfang" size="14"}'))
  assert.ok(markdown.includes(':text-style[文字]{underline="true"}'))

  // 旧版 mo-editor 把两边括号都转义、但指令名还在的写法
  assert.equal(
    repairTextStyleDirectives(':text-style\\[文字\\]{font="hei" size="20"}'),
    ':text-style[文字]{font="hei" size="20"}',
  )

  // 代码块里的内容不受影响
  const code = '```\n\\[文字]{font="pingfang" size="14"}\n```'
  assert.equal(repairTextStyleDirectives(code), code)
})

test('选区与 marks 在跨段范围上的应用', () => {
  const editor = core('第一段\n\n第二段')
  const blocks = collectLeafBlocks(editor.doc, editor.schema)
  const from = blocks[0].start + 1
  const to = blocks[1].start + 1 + 2
  editor.setSelection(from, to)
  assert.equal(editor.toggleMark('italic'), true)
  assert.equal(editor.getMarkdown(), '*第一段*\n\n*第二*段')

  const marks: MoMark[] = [{ type: 'textStyle', attrs: { color: '#ff0000' } }]
  editor.setSelection(from, to)
  assert.equal(editor.setMark('textStyle', marks[0].attrs), true)
  assert.ok(editor.getHTML().includes('color:#ff0000'))
  assert.equal(editor.removeMark('textStyle', { color: null }), true)
  assert.equal(editor.getHTML().includes('color:#ff0000'), false)
})