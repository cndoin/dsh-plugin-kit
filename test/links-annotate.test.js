import test from 'node:test'
import assert from 'node:assert/strict'
import { applyLinkAnnotations } from '../src/links.js'

const r = (state, owner = 'a', repo = 'b') => ({ owner, repo, state, status: 200 })

test('appends the archived note to the line that holds the link', () => {
  const md = '- [x](https://github.com/a/b) — does a thing.\n'
  const { text, changed } = applyLinkAnnotations(md, [r('archived')])
  assert.equal(text, '- [x](https://github.com/a/b) — does a thing （已归档）.\n')
  assert.deepEqual(changed, [{ slug: 'a/b', action: 'added' }])
})

test('a dead link gets the deleted note', () => {
  const md = '- [x](https://github.com/a/b)\n'
  const { text } = applyLinkAnnotations(md, [r('gone')])
  assert.match(text, /（仓库已删除，链接失效）/)
})

test('idempotent: a second run changes nothing', () => {
  const md = '- [x](https://github.com/a/b) — does a thing.\n'
  const once = applyLinkAnnotations(md, [r('archived')])
  const twice = applyLinkAnnotations(once.text, [r('archived')])
  assert.equal(twice.text, once.text)
  assert.deepEqual(twice.changed, [])
})

test('a reachable repository loses a stale archived note', () => {
  const md = '- [x](https://github.com/a/b) — does a thing （已归档）.\n'
  const { text, changed } = applyLinkAnnotations(md, [r('ok')])
  assert.equal(text, '- [x](https://github.com/a/b) — does a thing.\n')
  assert.deepEqual(changed, [{ slug: 'a/b', action: 'removed' }])
})

test('a dead note is never removed by a later reachable result', () => {
  const md = '- [x](https://github.com/a/b) — does a thing （仓库已删除，链接失效）.\n'
  const { text, changed } = applyLinkAnnotations(md, [r('ok')])
  assert.equal(text, md)
  assert.deepEqual(changed, [])
})

test('only the matching line is touched', () => {
  const md = [
    '# List',
    '',
    '- [a](https://github.com/a/b) — one.',
    '- [c](https://github.com/c/d) — two.',
    '',
    'Footer prose that mentions nothing.',
  ].join('\n')
  const { text } = applyLinkAnnotations(md, [r('archived')])
  const lines = text.split('\n')
  assert.equal(lines[2], '- [a](https://github.com/a/b) — one （已归档）.')
  assert.equal(lines[3], '- [c](https://github.com/c/d) — two.')
  assert.equal(lines.length, 6)
})

test('list indentation and bullet style survive', () => {
  const md = '  * [x](https://github.com/a/b)\n'
  const { text } = applyLinkAnnotations(md, [r('archived')])
  assert.ok(text.startsWith('  * '))
})

test('a line that merely mentions a longer path is not rewritten', () => {
  const md = '- [x](https://github.com/a/bextra) — a different repository.\n'
  const { text, changed } = applyLinkAnnotations(md, [r('archived')])
  assert.equal(text, md)
  assert.deepEqual(changed, [])
})

test('slug matching is case-insensitive but preserves the original text', () => {
  const md = '- [x](https://github.com/A/B) — keeps its casing.\n'
  const { text } = applyLinkAnnotations(md, [r('archived', 'a', 'b')])
  assert.match(text, /github\.com\/A\/B/)
  assert.match(text, /（已归档）/)
})

test('custom notes are honoured', () => {
  const md = '- [x](https://github.com/a/b)\n'
  const { text } = applyLinkAnnotations(md, [r('archived')], { archived: ' (archived)' })
  assert.match(text, /\(archived\)/)
})

test('switching between notes replaces rather than stacks', () => {
  const md = '- [x](https://github.com/a/b) （已归档）.\n'
  const { text } = applyLinkAnnotations(md, [r('gone')])
  assert.equal(text, '- [x](https://github.com/a/b) （仓库已删除，链接失效）.\n')
})

test('a CJK period is treated like a sentence period', () => {
  const md = '- [x](https://github.com/a/b) 一个说明。\n'
  const { text } = applyLinkAnnotations(md, [r('archived')])
  assert.equal(text, '- [x](https://github.com/a/b) 一个说明 （已归档）。\n')
})

test('several entries in one document are all annotated', () => {
  const md = [
    '- [a](https://github.com/a/b)',
    '- [c](https://github.com/c/d)',
    '- [e](https://github.com/e/f)',
  ].join('\n')
  const { text, changed } = applyLinkAnnotations(md, [r('archived'), r('gone', 'c', 'd'), r('ok', 'e', 'f')])
  assert.equal(changed.length, 2)
  assert.match(text.split('\n')[0], /（已归档）/)
  assert.match(text.split('\n')[1], /（仓库已删除，链接失效）/)
  assert.equal(text.split('\n')[2], '- [e](https://github.com/e/f)')
})

test('a trailing newline is preserved', () => {
  const md = '- [x](https://github.com/a/b)\n'
  const { text } = applyLinkAnnotations(md, [r('archived')])
  assert.ok(text.endsWith('\n'))
  assert.equal(text.split('\n').length, 2)
})
