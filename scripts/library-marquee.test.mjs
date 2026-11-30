import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(new URL('../renderer/package.json', import.meta.url))
const { build } = createRequire(require.resolve('vite'))('esbuild')
const bundle = await build({ entryPoints: [fileURLToPath(new URL('../renderer/src/lib/library/marquee.ts', import.meta.url))], bundle: true, format: 'esm', platform: 'node', write: false })
const { createMarqueeHitTest, librarySelectionRects, combineMarqueeSelection } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`)

test('indexed hits preserve file order, exclude locked files and handle tall overlapping rows', () => {
  const ids = ['tall', 'lower', 'upper', 'locked']
  const rects = [
    { left: 0, top: 0, width: 40, height: 500 },
    { left: 50, top: 200, width: 40, height: 40 },
    { left: 50, top: 20, width: 40, height: 40 },
    { left: 100, top: 200, width: 40, height: 40 },
  ]
  const hit = createMarqueeHitTest(ids, rects, ids.slice(0, 3))
  assert.deepEqual(hit({ left: 0, top: 210, width: 140, height: 20 }), ['tall', 'lower'])
  assert.deepEqual(hit({ left: 0, top: 10, width: 140, height: 250 }), ['tall', 'lower', 'upper'])
  assert.deepEqual(hit({ left: 40, top: 500, width: 10, height: 20 }), [])
})

test('all virtual layouts return the same hits as rectangle intersection, including deep scroll ranges', () => {
  const ids = Array.from({ length: 2360 }, (_, index) => `asset-${index}`)
  const ratios = ids.map((_, index) => [1.6, 0.7, 2, 1][index % 4])
  for (const mode of ['crop', 'fit', 'masonry']) {
    const rects = librarySelectionRects(ratios, mode, 861, 120)
    const hit = createMarqueeHitTest(ids, rects)
    for (let index = 0; index < 100; index++) {
      const selection = { left: (index * 31) % 850, top: (index * 337) % 30000, width: 60 + index % 600, height: 90 + (index * 29) % 1200 }
      const expected = ids.filter((_, i) => rects[i].left < selection.left + selection.width && rects[i].left + rects[i].width > selection.left && rects[i].top < selection.top + selection.height && rects[i].top + rects[i].height > selection.top)
      assert.deepEqual(hit(selection), expected, `${mode} rectangle ${index}`)
    }
  }
})

test('shrinking Ctrl and Shift ranges are always relative to the gesture starting selection', () => {
  const base = ['a', 'd']
  assert.deepEqual(combineMarqueeSelection(base, ['a', 'b', 'c'], 'toggle'), ['d', 'b', 'c'])
  assert.deepEqual(combineMarqueeSelection(base, ['a'], 'toggle'), ['d'])
  assert.deepEqual(combineMarqueeSelection(base, [], 'toggle'), base)
  assert.deepEqual(combineMarqueeSelection(base, ['a', 'b'], 'add'), ['a', 'd', 'b'])
  assert.deepEqual(combineMarqueeSelection(base, ['a'], 'add'), base)
  assert.deepEqual(combineMarqueeSelection(base, [], 'replace'), [])
})
