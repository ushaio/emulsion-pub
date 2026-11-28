import assert from 'node:assert/strict'
import test from 'node:test'
import {
  hasMount, mountKey, platformMountsOf, upsertMount, withoutMount, updateDraftMounts,
  markMountManuallyPublished, undoMountManuallyPublished,
} from '../renderer/src/lib/article-sync/platform-mounts.ts'

const original = {
  platform: 'xiaohongshu', accountHandle: 'red-account', accountName: '原名称',
  status: 'awaiting_confirm', remoteId: 'remote-note', coverUrl: 'https://example.test/cover',
  mountedAt: 10, updatedAt: 20,
}

test('删除本地会话后重新登录同一平台账号仍可找到挂载', () => {
  const oldSession = { platform: 'xiaohongshu', accountId: 'old-local-id', accountHandle: 'red-account' }
  const newSession = { ...oldSession, accountId: 'new-local-id', name: '新的本地名称' }
  const record = JSON.parse(JSON.stringify({ platformMounts: [original] }))
  const mounts = platformMountsOf(record)
  assert.equal(mountKey(newSession), mountKey(oldSession))
  assert.equal(hasMount(mounts, newSession.platform, newSession.accountHandle), true)
  assert.equal(mounts[0].remoteId, 'remote-note')
  assert.equal('accountId' in mounts[0], false)
  assert.notEqual(newSession.accountId, oldSession.accountId)
})

test('同名不同账号及跨平台相同账号号不串挂载', () => {
  assert.equal(hasMount([original], 'xiaohongshu', 'other-account'), false)
  assert.equal(hasMount([original], 'wechat_mp', original.accountHandle), false)
  assert.equal(mountKey({ ...original, accountName: '另一个昵称' }), mountKey(original))
})

test('同身份多会话共享状态和取消结果，保留其他挂载', async () => {
  const other = { ...original, platform: 'wechat_mp', accountHandle: 'gh_test' }
  let record = { title: '原文章', platformMounts: [original, other] }
  const load = async () => structuredClone(record)
  const save = async (_key, next) => { record = next }
  const updated = await updateDraftMounts('article', load, save, mounts => {
    const mounted = mounts.find(item => mountKey(item) === mountKey(original))
    return upsertMount(mounts, markMountManuallyPublished(mounted, 30))
  })
  assert.equal(updated.length, 2)
  assert.equal(updated[0].status, 'published')
  assert.equal(updated[0].remoteId, original.remoteId)
  assert.equal(updated[0].coverUrl, original.coverUrl)
  assert.deepEqual(undoMountManuallyPublished(updated[0], 40).status, original.status)
  const remaining = await updateDraftMounts('article', load, save, mounts => withoutMount(mounts, 'xiaohongshu', 'red-account'))
  assert.deepEqual(remaining, [other])
  assert.equal(record.title, '原文章')
})

test('缺少平台身份的记录明确报错，不用本地 ID 或名称匹配', () => {
  assert.throws(() => upsertMount([], { ...original, accountHandle: ' ' }), /未获取到平台账号/)
  assert.throws(() => platformMountsOf({ platformMounts: [{ platform: 'xiaohongshu', accountId: 'old-local-id', accountName: '原名称' }] }), /缺少平台账号信息/)
})

test('重登后的状态写入失败不返回未保存结果', async () => {
  await assert.rejects(updateDraftMounts('article', async () => ({ platformMounts: [original] }),
    async () => { throw Error('写盘失败') }, mounts => withoutMount(mounts, original.platform, original.accountHandle)), /写盘失败/)
})
