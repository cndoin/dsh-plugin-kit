import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { inspectParameterShape, inspectToolRegistrations } from '../src/services.js'

/**
 * `parameters` and `output.schema` do not have the same shape, and getting it
 * backwards is a load-time throw:
 *
 *   parameters: { path: { type: 'string', required: true } }     // property map
 *   output: { schema: { type: 'object', properties: {...} } }    // JSON Schema
 *
 * Passing a document as `parameters` throws:
 *   JsonSchemaError: unsupported JSON schema: parameters.type must be a value
 *   schema object
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

test('a property map is accepted', () => {
  const result = inspectParameterShape(`
ctx.tools.register({
  name: 'x',
  parameters: { path: { type: 'string', description: 'd' } },
  output: {},
})
`)
  assert.equal(result.looksLikeTool, true)
  assert.equal(result.documentParameters, false)
})

test('a JSON Schema document is reported', () => {
  const result = inspectParameterShape(`
ctx.tools.register({
  name: 'x',
  parameters: { type: 'object', properties: { path: { type: 'string' } } },
  output: {},
})
`)
  assert.equal(result.looksLikeTool, true)
  assert.equal(result.documentParameters, true)
})

test('a property map whose property is named type is not a false positive', () => {
  // The keyword test must only read the top level of the literal.
  const result = inspectParameterShape(`
ctx.tools.register({
  name: 'x',
  parameters: { config: { type: 'object', properties: { a: { type: 'string' } } } },
  output: {},
})
`)
  assert.equal(result.documentParameters, false)
})

test('no registration is unaffected', () => {
  const result = inspectParameterShape('export function apply(ctx) {}\n')
  assert.equal(result.looksLikeTool, false)
})

test('the shipped entries pass the Host validator when one is installed', (t) => {
  // The whole point of this round: a stub register() cannot fail the way the
  // Host does. Run the real one when it is present.
  const probe = join(process.env.USERPROFILE ?? '', '.dsh', 'profiles', 'node_modules', '@deepseek-ai', 'dsh-tools')
  if (!existsSync(probe)) {
    t.skip('no @deepseek-ai/dsh-tools installation on this machine')
    return
  }
  const result = spawnSync(process.execPath, [join(root, 'scripts', 'verify-against-host.mjs')], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /registrations: 4, failures: 0/)
  // Both shapes that used to ship must be rejected by the Host itself.
  assert.match(result.stdout, /rejects no output declaration/)
  assert.match(result.stdout, /rejects parameters as a schema document/)
})
