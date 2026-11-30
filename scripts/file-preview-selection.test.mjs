import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultFilePreviewProvider, matchingFormatSize } from '../renderer/src/features/library/local/file-preview-selection.ts'

const textPreview = { id: 'text-preview', name: 'Text', version: '0.1.0', entry: 'ui/index.html', formats: [{ extensions: ['.md', '.markdown', '.txt', '.log', '.json', '.csv', '.tsv', '.xml'] }] }
const csvPreview = { id: 'csv-preview', name: 'CSV', version: '0.1.0', entry: 'ui/index.html', formats: [{ extensions: ['.csv', '.tsv'] }] }

test('matchingFormatSize reports the declared group size, or null when unsupported', () => {
  assert.equal(matchingFormatSize(textPreview, '.csv'), 8)
  assert.equal(matchingFormatSize(csvPreview, '.csv'), 2)
  assert.equal(matchingFormatSize(csvPreview, '.md'), null)
})

test('a file opens with the plugin whose declared format group is the most specific', () => {
  // 只声明 .csv/.tsv 的查看器排在通用文本查看器前面，用户不需要手动选。
  assert.equal(defaultFilePreviewProvider([textPreview, csvPreview], '.csv'), 'csv-preview')
  // 顺序反过来结果不变：按匹配宽度决定，而不是插件列表顺序。
  assert.equal(defaultFilePreviewProvider([csvPreview, textPreview], '.csv'), 'csv-preview')
  assert.equal(defaultFilePreviewProvider([textPreview, csvPreview], '.md'), 'text-preview')
})

test('a format only one plugin supports resolves to that plugin', () => {
  assert.equal(defaultFilePreviewProvider([csvPreview], '.csv'), 'csv-preview')
  assert.equal(defaultFilePreviewProvider([textPreview], '.log'), 'text-preview')
})

test('the last manual choice wins while it still declares the format', () => {
  assert.equal(defaultFilePreviewProvider([textPreview, csvPreview], '.csv', 'text-preview'), 'text-preview')
  // 手动选择不外溢到它不支持的格式。
  assert.equal(defaultFilePreviewProvider([textPreview, csvPreview], '.md', 'text-preview'), 'text-preview')
})

test('a remembered plugin that is uninstalled, disabled or no longer supporting falls back', () => {
  assert.equal(defaultFilePreviewProvider([textPreview, csvPreview], '.csv', 'removed-plugin'), 'csv-preview')
  assert.equal(defaultFilePreviewProvider([csvPreview], '.csv', 'text-preview'), 'csv-preview')
})

test('equal widths keep the API order, and no supporter yields an empty id', () => {
  const a = { id: 'a', name: 'A', version: '1', entry: 'ui/index.html', formats: [{ extensions: ['.csv'] }] }
  const b = { id: 'b', name: 'B', version: '1', entry: 'ui/index.html', formats: [{ extensions: ['.csv'] }] }
  assert.equal(defaultFilePreviewProvider([a, b], '.csv'), 'a')
  assert.equal(defaultFilePreviewProvider([b, a], '.csv'), 'b')
  assert.equal(defaultFilePreviewProvider([], '.csv'), '')
})
