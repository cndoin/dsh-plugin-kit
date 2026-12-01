import test from 'node:test'
import assert from 'node:assert/strict'
import { loadCatalog, suggestServices, sketchFor } from '../src/services.js'

let catalog

test('catalog loads for the suggestion tests', async () => {
  catalog = await loadCatalog()
  assert.ok(catalog.services.length > 50)
})

test('a direct mention of a Service name is suggested', async () => {
  const found = suggestServices({ name: 'my-web-server-plugin', description: 'wraps the webServer' }, catalog)
  const keys = found.map((s) => s.key)
  assert.ok(keys.includes('webServer'), keys.join(','))
})

test('a camelCase head noun match is suggested', async () => {
  // "tools" head-matches "tools"; the description also mentions it.
  const found = suggestServices({ name: 'tool-helper', description: 'adds tools to the agent' }, catalog)
  const keys = found.map((s) => s.key)
  assert.ok(keys.includes('tools'), keys.join(','))
})

test('an unrelated package gets no suggestions rather than noise', async () => {
  const found = suggestServices({ name: 'zzz', description: 'qqq' }, catalog)
  assert.deepEqual(found, [])
})

test('every suggestion carries a reason', async () => {
  const found = suggestServices({ name: 'web-server', description: 'serves the page' }, catalog)
  for (const item of found) {
    assert.equal(typeof item.reason, 'string')
    assert.ok(item.reason.length > 5, item.reason)
    assert.ok(catalog.keys.has(item.key))
  }
})

test('suggestions are sorted so the output is stable', async () => {
  const found = suggestServices({ name: 'web-server-tool', description: 'tools and webServer' }, catalog)
  const keys = found.map((s) => s.key)
  assert.deepEqual(keys, [...keys].sort())
})

test('a sketch uses a real method name from the catalog', async () => {
  const sketches = sketchFor(['tools'], catalog)
  assert.equal(sketches.length, 1)
  const recorded = catalog.services.find((s) => s.key === 'tools').methods
  assert.ok(
    recorded.some((m) => sketches[0].snippet.includes(m)),
    `sketch "${sketches[0].snippet}" uses no recorded method`,
  )
})

test('a sketch for an unknown Service is skipped, not invented', () => {
  const sketches = sketchFor(['notARealService'], catalog)
  assert.deepEqual(sketches, [])
})

test('a sketch never emits an empty call for a Service with no recorded methods', async () => {
  const bare = { services: [{ key: 'bare', description: 'nothing recorded', methods: [] }] }
  const sketches = sketchFor(['bare'], bare)
  assert.equal(sketches.length, 1)
  assert.ok(!sketches[0].snippet.includes('()'), sketches[0].snippet)
})

test('a Service key that is not an identifier is quoted in the sketch', async () => {
  const odd = { services: [{ key: 'odd-key', description: 'unusual', methods: ['run'] }] }
  const sketches = sketchFor(['odd-key'], odd)
  assert.match(sketches[0].snippet, /ctx\["odd-key"\]\.run/)
})
