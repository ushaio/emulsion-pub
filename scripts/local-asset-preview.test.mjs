import assert from 'node:assert/strict'
import test from 'node:test'
import { currentLocalAssetPreviewUrl } from '../renderer/src/lib/editor/local-asset-preview.ts'

test('文章素材引用不依赖保存时的缓存版本，保持资源库与资产身份', () => {
  const asset = '04ad5499-12a7-417a-a82b-cb324013fa71'
  const library = '3428d09b-569c-4b72-a071-b34ffc358e16'
  for (const kind of ['thumbnail', 'preview']) {
    const expected = `/__local-library/${kind}-current/${asset}?library=${library}`
    for (const version of ['64d143d0af1afcea99024941ebb654bf', '2677e40d9ee82ae0698204399c0f8514']) {
      assert.equal(currentLocalAssetPreviewUrl(asset, `/__local-library/${kind}/${asset}?library=${library}&v=${version}`), expected)
    }
    assert.equal(currentLocalAssetPreviewUrl(asset, expected), expected)
  }
})

test('缺少资源库、资产不匹配、外部地址明确拒绝，不猜当前资源库', () => {
  for (const value of [
    '/__local-library/thumbnail/photo?v=old',
    '/__local-library/thumbnail/other?library=lib',
    'https://example.com/__local-library/thumbnail/photo?library=lib',
    '/__local-library/original/photo?library=lib',
  ]) {
    assert.throws(() => currentLocalAssetPreviewUrl('photo', value), /资源库或资产标识/)
  }
})
