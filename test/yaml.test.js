import test from 'node:test'
import assert from 'node:assert/strict'
import { parseYaml, YamlError } from '../src/yaml.js'

test('parses a patch sequence of insert operations', () => {
  const value = parseYaml(`- insert:
    - id: my-plugin
      name: '@local/my-plugin'
      config: {}
`)
  assert.deepEqual(value, [{ insert: [{ id: 'my-plugin', name: '@local/my-plugin', config: {} }] }])
})

test('parses boolean, null and numeric scalars', () => {
  const value = parseYaml(`- insert:
    - id: a
      disabled: false
      order: 5
      note: null
`)
  assert.deepEqual(value[0].insert[0], { id: 'a', disabled: false, order: 5, note: null })
})

test('keeps a "#" that is not preceded by whitespace inside a value', () => {
  const value = parseYaml(`- insert:
    - id: a#b
`)
  assert.equal(value[0].insert[0].id, 'a#b')
})

test('strips a trailing comment', () => {
  const value = parseYaml(`- insert: # comment
    - id: a
`)
  assert.equal(value[0].insert[0].id, 'a')
})

test('parses flow sequences and mappings', () => {
  const value = parseYaml(`- insert:
    - id: a
      inject: ['tools', 'slots']
      config: { mode: fast, enabled: true }
`)
  assert.deepEqual(value[0].insert[0].inject, ['tools', 'slots'])
  assert.deepEqual(value[0].insert[0].config, { mode: 'fast', enabled: true })
})

test('rejects tabs used for indentation', () => {
  assert.throws(() => parseYaml('\t- id: a\n'), YamlError)
})

test('rejects an unsupported YAML tag with the line number', () => {
  // `!!js` is supported (the DSH patch language uses it), so this uses a tag
  // that has no meaning in a patch rather than the one the Host itself writes.
  assert.throws(() => parseYaml(`- insert:\n    - id: !!python/object foo\n`), (error) => {
    assert.ok(error instanceof YamlError)
    assert.equal(error.line, 2)
    return true
  })
})

test('!!js keeps its expression instead of throwing', () => {
  // profile.ts: "a top-level YAML array of loader patch entries (...;
  // `!!js` expressions allowed)". Rejecting it failed every real bundle that
  // uses a conditional patch, which is most of the interesting ones.
  assert.deepEqual(parseYaml('a: !!js ctx.x !== undefined'), { a: { __js: 'ctx.x !== undefined' } })
  assert.deepEqual(parseYaml('a: !!js "1 + 1"'), { a: { __js: '1 + 1' } })
})

test('an empty document is null', () => {
  assert.equal(parseYaml('   \n\n'), null)
})

test('parses literal block scalars', () => {
  const value = parseYaml(`- insert:
    - id: a
      description: |
        first line
        second line
`)
  assert.equal(value[0].insert[0].description, 'first line\nsecond line')
})

test('a document that is only a flow collection is valid', () => {
  // `zhqowo/dsh-whale-tray` ships a patch that is a comment block followed by `[]`
  // — how a bundle says "this patch intentionally changes nothing". PyYAML reads it
  // as an empty list; this parser reported the file as broken.
  assert.deepEqual(parseYaml('[]'), [])
  assert.deepEqual(parseYaml('{}'), {})
  assert.deepEqual(parseYaml('# nothing to do here\n[]\n'), [])
})
