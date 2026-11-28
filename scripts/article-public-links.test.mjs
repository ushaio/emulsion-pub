import assert from 'node:assert/strict'
import { test } from 'node:test'
import { publishedArticleLinks } from '../renderer/src/lib/article-sync/public-links.ts'

const ref = (target, kind, resourceId, isPublished = true) => ({ target, kind, resourceId, isPublished })

test('each publication uses its own remote id and the matching public route', () => {
  assert.deepEqual(publishedArticleLinks({
    site: ref('site', 'story', 'site-story'),
    mo: ref('mo', 'story', 'official-story'),
  }, { site: 'https://gallery.example/', mo: 'https://official.example/user/author/' }), [
    { target: 'site', url: 'https://gallery.example/story/site-story' },
    { target: 'mo', url: 'https://official.example/user/author/story/official-story' },
  ])
  assert.deepEqual(publishedArticleLinks({ site: ref('site', 'blog', 'blog/中文') }, { site: 'http://localhost:3000/gallery/' }), [
    { target: 'site', url: 'http://localhost:3000/gallery/blog/blog%2F%E4%B8%AD%E6%96%87' },
  ])
})

test('every recorded publication is linked, including private publications', () => {
  assert.deepEqual(publishedArticleLinks({}, {}), [])
  assert.deepEqual(publishedArticleLinks({ site: ref('site', 'story', 'private', false) }, { site: 'https://gallery.example' }), [{ target: 'site', url: 'https://gallery.example/story/private' }])
})

test('published targets without a usable web address remain unavailable', () => {
  for (const site of [undefined, '', 'not-a-url', 'javascript:alert(1)', 'file:///C:/data', 'https://user:secret@gallery.example']) {
    assert.deepEqual(publishedArticleLinks({ site: ref('site', 'story', 'published') }, { site }), [{ target: 'site', url: null }])
  }
  assert.deepEqual(publishedArticleLinks({ mo: ref('mo', 'story', '') }, { mo: 'https://official.example/user/author' }), [{ target: 'mo', url: null }])
})

test('public links carry no login query or hash', () => {
  assert.deepEqual(publishedArticleLinks({ site: ref('site', 'blog', 'id') }, { site: 'https://gallery.example/?token=private#admin' }), [{ target: 'site', url: 'https://gallery.example/blog/id' }])
})
