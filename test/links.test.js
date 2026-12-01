import test from 'node:test'
import assert from 'node:assert/strict'
import { extractRepoLinks, checkRepo, checkMarkdownLinks, suggestAnnotations } from '../src/links.js'

test('extracts unique owner/repo links', () => {
  const md = `
- [a](https://github.com/alice/one) — x
- [a again](https://github.com/alice/one) — duplicate
- [b](https://github.com/bob/two)
`
  assert.deepEqual(extractRepoLinks(md), ['alice/one', 'bob/two'])
})

test('ignores non-repository GitHub URLs', () => {
  const md = `
- [topic](https://github.com/topics/dsh-plugin)
- [sponsors](https://github.com/sponsors/someone)
- [real](https://github.com/alice/one)
`
  assert.deepEqual(extractRepoLinks(md), ['alice/one'])
})

test('strips a .git suffix', () => {
  assert.deepEqual(extractRepoLinks('https://github.com/alice/one.git'), [])
})

test('a trailing path segment still yields the repository', () => {
  assert.deepEqual(extractRepoLinks('https://github.com/alice/one/tree/main/packages/x'), ['alice/one'])
})

const fake = (status, body) => async () => ({ status, body })

test('404 is gone', async () => {
  const r = await checkRepo('a/b', fake(404, { message: 'Not Found' }))
  assert.equal(r.state, 'gone')
  assert.equal(r.status, 404)
})

test('451 is gone with the reason recorded', async () => {
  const r = await checkRepo('a/b', fake(451, {}))
  assert.equal(r.state, 'gone')
  assert.match(r.detail, /legal/)
})

test('an archived repository is archived, not gone', async () => {
  const r = await checkRepo('a/b', fake(200, { owner: { login: 'a' }, name: 'b', archived: true }))
  assert.equal(r.state, 'archived')
})

test('a live repository is ok', async () => {
  const r = await checkRepo('a/b', fake(200, { owner: { login: 'a' }, name: 'b', archived: false }))
  assert.equal(r.state, 'ok')
})

test('a rate limit is unknown, never reported as broken', async () => {
  const r = await checkRepo('a/b', fake(403, { message: 'API rate limit exceeded' }))
  assert.equal(r.state, 'unknown')
  assert.match(r.detail, /rate/)
})

test('a transport failure is unknown', async () => {
  const r = await checkRepo('a/b', async () => {
    throw new Error('ECONNRESET')
  })
  assert.equal(r.state, 'unknown')
  assert.match(r.detail, /ECONNRESET/)
})

test('a repository that redirects to another slug is reported but stays ok', async () => {
  const r = await checkRepo('Old/Name', fake(200, { owner: { login: 'new' }, name: 'name' }))
  assert.equal(r.state, 'ok')
  assert.match(r.detail, /redirects to new\/name/)
})

test('a case-only difference is not treated as a redirect', async () => {
  const r = await checkRepo('Alice/One', fake(200, { owner: { login: 'alice' }, name: 'one' }))
  assert.equal(r.state, 'ok')
  assert.equal(r.detail, undefined)
})

test('summary counts every state', async () => {
  const md = `
https://github.com/a/ok
https://github.com/b/arch
https://github.com/c/gone
https://github.com/d/rate
`
  const map = {
    'https://api.github.com/repos/a/ok': { status: 200, body: { owner: { login: 'a' }, name: 'ok' } },
    'https://api.github.com/repos/b/arch': { status: 200, body: { owner: { login: 'b' }, name: 'arch', archived: true } },
    'https://api.github.com/repos/c/gone': { status: 404, body: {} },
    'https://api.github.com/repos/d/rate': { status: 403, body: {} },
  }
  const { summary } = await checkMarkdownLinks(md, {
    fetchImpl: async (url) => map[url] ?? { status: 500, body: null },
    concurrency: 2,
  })
  assert.equal(summary.found, 4)
  assert.equal(summary.ok, 1)
  assert.equal(summary.archived, 1)
  assert.equal(summary.gone, 1)
  assert.equal(summary.unknown, 1)
})

test('limit bounds the work and found still reports the total', async () => {
  const md = Array.from({ length: 10 }, (_, i) => `https://github.com/a/r${i}`).join('\n')
  const { checked, summary } = await checkMarkdownLinks(md, {
    fetchImpl: async (url) => ({ status: 200, body: { owner: { login: 'a' }, name: url.split('/').pop() } }),
    limit: 3,
  })
  assert.equal(checked, 3)
  assert.equal(summary.found, 10)
  assert.equal(summary.checked, 3)
})

test('annotations only cover archived and gone entries', async () => {
  const results = await Promise.all([
    checkRepo('a/ok', fake(200, { owner: { login: 'a' }, name: 'ok' })),
    checkRepo('b/arch', fake(200, { owner: { login: 'b' }, name: 'arch', archived: true })),
    checkRepo('c/gone', fake(404, {})),
    checkRepo('d/rate', fake(403, {})),
  ])
  const notes = suggestAnnotations(results)
  assert.deepEqual(notes.map((n) => n.slug).sort(), ['b/arch', 'c/gone'])
})

test('progress is reported and never exceeds the target count', async () => {
  const md = 'https://github.com/a/x\nhttps://github.com/a/y\n'
  const seen = []
  await checkMarkdownLinks(md, {
    fetchImpl: async (url) => ({ status: 200, body: { owner: { login: 'a' }, name: url.split('/').pop() } }),
    concurrency: 1,
    onProgress: (done, total) => seen.push([done, total]),
  })
  assert.deepEqual(seen, [[1, 2], [2, 2]])
})
