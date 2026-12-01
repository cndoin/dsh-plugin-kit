import test from 'node:test'
import assert from 'node:assert/strict'
import { buildBaseline, parseBaseline, diffBaseline } from '../src/baseline.js'

const r = (state, owner = 'a', repo = 'b') => ({ owner, repo, state, status: 200 })

test('builds a baseline from the broken entries only', () => {
  const text = buildBaseline([r('ok'), r('archived', 'c', 'd'), r('gone', 'e', 'f')], '2026-01-01T00:00:00.000Z')
  const parsed = JSON.parse(text)
  assert.equal(parsed.version, 1)
  assert.deepEqual(parsed.entries.map((e) => e.slug), ['c/d', 'e/f'])
  assert.equal(parsed.entries[0].checkedAt, '2026-01-01T00:00:00.000Z')
})

test('entries are sorted so the file diffs cleanly', () => {
  const text = buildBaseline([r('gone', 'z', 'z'), r('gone', 'a', 'a'), r('gone', 'm', 'm')], 'now')
  assert.deepEqual(JSON.parse(text).entries.map((e) => e.slug), ['a/a', 'm/m', 'z/z'])
})

test('owner casing is preserved', () => {
  const text = buildBaseline([r('gone', 'CamelOwner', 'RepoName')], 'now')
  assert.equal(JSON.parse(text).entries[0].slug, 'CamelOwner/RepoName')
})

test('round-trips through parse', () => {
  const text = buildBaseline([r('gone', 'a', 'b'), r('archived', 'c', 'd')], 'now')
  const entries = parseBaseline(text)
  assert.equal(entries['a/b'].state, 'gone')
  assert.equal(entries['c/d'].state, 'archived')
})

test('lookup is case-insensitive', () => {
  const entries = parseBaseline(buildBaseline([r('gone', 'Camel', 'Repo')], 'now'))
  assert.ok(entries['camel/repo'])
})

test('a malformed baseline throws instead of becoming empty', () => {
  // Treating unparsable input as empty would report every known link as new.
  assert.throws(() => parseBaseline('{'), /not valid JSON/)
  assert.throws(() => parseBaseline('[]'), /must be a JSON object/)
  assert.throws(() => parseBaseline('null'), /must be a JSON object/)
})

test('an unsupported version is rejected', () => {
  assert.throws(() => parseBaseline('{"version":99,"entries":[]}'), /not supported/)
})

test('an unknown state is rejected', () => {
  assert.throws(
    () => parseBaseline('{"version":1,"entries":[{"slug":"a/b","state":"weird"}]}'),
    /unknown state/,
  )
})

test('an entry without a slug is rejected', () => {
  assert.throws(() => parseBaseline('{"version":1,"entries":[{"state":"gone"}]}'), /missing a slug/)
})

test('entries missing entirely is rejected', () => {
  assert.throws(() => parseBaseline('{"version":1}'), /missing an entries array/)
})

test('a first run with no baseline reports everything as new', () => {
  const { added, stillBroken, fixed } = diffBaseline([r('gone', 'a', 'b')], null)
  assert.equal(added.length, 1)
  assert.equal(stillBroken.length, 0)
  assert.equal(fixed.length, 0)
})

test('a known entry is not reported as new', () => {
  const baseline = parseBaseline(buildBaseline([r('gone', 'a', 'b')], 'now'))
  const { added, stillBroken } = diffBaseline([r('gone', 'a', 'b')], baseline)
  assert.equal(added.length, 0)
  assert.equal(stillBroken.length, 1)
})

test('a newly broken entry is added', () => {
  const baseline = parseBaseline(buildBaseline([r('gone', 'a', 'b')], 'now'))
  const { added } = diffBaseline([r('gone', 'a', 'b'), r('gone', 'x', 'y')], baseline)
  assert.deepEqual(added.map((e) => `${e.owner}/${e.repo}`), ['x/y'])
})

test('an entry that resolves again is reported as fixed', () => {
  const baseline = parseBaseline(buildBaseline([r('gone', 'a', 'b')], 'now'))
  const { fixed } = diffBaseline([r('ok', 'a', 'b')], baseline)
  assert.deepEqual(fixed.map((e) => e.slug), ['a/b'])
})

test('a baseline entry absent from the document counts as fixed', () => {
  const baseline = parseBaseline(buildBaseline([r('gone', 'a', 'b'), r('gone', 'c', 'd')], 'now'))
  const { fixed } = diffBaseline([r('gone', 'a', 'b')], baseline)
  assert.deepEqual(fixed.map((e) => e.slug), ['c/d'])
})

test('archived to gone is a regression, not a new entry', () => {
  const baseline = parseBaseline(buildBaseline([r('archived', 'a', 'b')], 'now'))
  const { added, stillBroken } = diffBaseline([r('gone', 'a', 'b')], baseline)
  assert.equal(added.length, 1)
  assert.equal(added[0].escalatedFrom, 'archived')
  assert.equal(stillBroken.length, 0)
})

test('gone to archived is also a change worth reporting', () => {
  const baseline = parseBaseline(buildBaseline([r('gone', 'a', 'b')], 'now'))
  const { added } = diffBaseline([r('archived', 'a', 'b')], baseline)
  assert.equal(added.length, 1)
  assert.equal(added[0].escalatedFrom, 'gone')
})

test('unknown is never added or diffed', () => {
  const baseline = parseBaseline(buildBaseline([r('gone', 'a', 'b')], 'now'))
  const { added } = diffBaseline([r('unknown', 'x', 'y'), r('gone', 'a', 'b')], baseline)
  assert.equal(added.length, 0)
})

test('an empty baseline object behaves like a first run', () => {
  const { added } = diffBaseline([r('gone', 'a', 'b')], {})
  assert.equal(added.length, 1)
})
