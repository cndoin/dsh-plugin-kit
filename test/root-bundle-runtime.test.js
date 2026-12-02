import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply } from '../index.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Actually mount the bundle and call every tool.
 *
 * The earlier coverage in test/root-bundle.test.js only matched source text, so
 * it passed while three of the four tools were broken at runtime: findBundles,
 * checkBundle, explainNoBundle and detectDshVersion are all async, and
 * findBundles returns objects rather than path strings.
 *
 * The harness now also checks the registration contract, because the tools used
 * to omit it: ctx.tools.register() throws before anything else when `output` is
 * absent (dsh-tools lib/index.js:2881), so a tool that merely "works" when its
 * execute() is called directly can still fail to load on a Host.
 */
async function mount() {
  const tools = []
  await apply({ tools: { register: (tool) => tools.push(tool) } })
  for (const tool of tools) {
    assert.ok(tool.output, `${tool.name} must declare output`)
    assert.equal(typeof tool.output.render, 'function', `${tool.name} needs output.render`)
    assert.ok(tool.output.schema, `${tool.name} needs output.schema`)
  }
  return tools
}

const call = async (name, args = {}) => {
  const tools = await mount()
  const tool = tools.find((t) => t.name === name)
  assert.ok(tool, `${name} was not registered`)
  const value = await tool.execute(args)
  // execute() returns the canonical value; render projects it, exactly as the
  // executor does. Asserting on the raw return value would test the wrong thing.
  const blocks = tool.output.render(args, value)
  assert.ok(Array.isArray(blocks) && blocks[0]?.type === 'text', `${name} render must produce text content`)
  return blocks[0].text
}

test('the bundle mounts and registers exactly four tools', async () => {
  const tools = await mount()
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'dsh_catalog_status',
    'dsh_inject_suggest',
    'dsh_plugin_check',
    'dsh_service_lookup',
  ])
})

test('dsh_plugin_check works against a real directory', async () => {
  const text = await call('dsh_plugin_check', { path: root })
  assert.match(text, /bundle\(s\):/, `unexpected output: ${text.slice(0, 200)}`)
  // The repository is a valid bundle and must not report an error against itself.
  assert.match(text, /0 error\(s\)/, text.slice(0, 300))
})

test('dsh_plugin_check explains a directory with no bundle instead of throwing', async () => {
  const text = await call('dsh_plugin_check', { path: join(root, 'docs') })
  assert.ok(text.length > 0)
  assert.match(text, /package\.json|bundle/i)
})

test('dsh_service_lookup returns real Services', async () => {
  const text = await call('dsh_service_lookup', { query: 'tools' })
  assert.match(text, /^tools —/m, text.slice(0, 200))
})

test('dsh_service_lookup reports a miss without throwing', async () => {
  const text = await call('dsh_service_lookup', { query: 'zzz-no-such-service-zzz' })
  assert.match(text, /No Service matches/)
})

test('dsh_inject_suggest never prints a raw object', async () => {
  const text = await call('dsh_inject_suggest', {
    manifest: JSON.stringify({ name: 'x', dsh: { client: { inject: ['tools'] } } }),
  })
  assert.ok(!text.includes('[object Object]'), `raw object leaked into output: ${text.slice(0, 400)}`)
})

test('dsh_inject_suggest rejects invalid JSON with a message', async () => {
  const text = await call('dsh_inject_suggest', { manifest: '{ not json' })
  assert.match(text, /Not valid JSON/)
})

test('dsh_catalog_status reports a resolved version, not a Promise', async () => {
  const text = await call('dsh_catalog_status')
  assert.ok(!text.includes('[object Promise]'), `unresolved promise in output: ${text}`)
  assert.match(text, /catalog: \d+ Services/)
  assert.match(text, /installed: \S+/)
})
