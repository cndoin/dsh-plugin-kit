import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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

test('defineTool: a property map is accepted', () => {
  const result = inspectParameterShape(`
defineTool({
  name: 'x',
  parameters: { path: { type: 'string', description: 'd' } },
  output: {},
})
`)
  assert.equal(result.looksLikeTool, true)
  assert.equal(result.documentParameters, false)
})

test('defineTool: a JSON Schema document is reported', () => {
  const result = inspectParameterShape(`
defineTool({
  name: 'x',
  parameters: { type: 'object', properties: { path: { type: 'string' } } },
  output: {},
})
`)
  assert.equal(result.looksLikeTool, true)
  assert.equal(result.documentParameters, true)
})

test('register() is not checked, because it wants the opposite shape', () => {
  // Three real plugins were reported in error for this. `defineTool` compiles a
  // property map into a JSON Schema; `ctx.tools.register()` compiles nothing and
  // the request builder forwards `parameters` as `input_schema`. A document in
  // `register()` is correct, so it must not be flagged.
  const result = inspectParameterShape(`
ctx.tools.register({
  name: 'x',
  parameters: { type: 'object', properties: { path: { type: 'string' } } },
  output: {},
})
`)
  assert.equal(result.looksLikeTool, false)
  assert.equal(result.documentParameters, false)
})

test('defineTool: a property NAMED type is not a schema document', () => {
  // `caimc21069065-prog/dsh-my-music` was reported in error for this. A property
  // may be named `type` — `type: { type: 'string', enum: [...] }` — and its value
  // is an object. A document has `type: 'object'`, whose value is a string.
  // Testing the key alone conflates them; the value separates them.
  const result = inspectParameterShape(`
defineTool({
  name: 'x',
  parameters: {
    keywords: { type: 'string', required: true },
    type: { type: 'string', enum: ['song', 'artist'] },
  },
  output: {},
})
`)
  assert.equal(result.looksLikeTool, true)
  assert.equal(result.documentParameters, false)
})

test('defineTool: a document is still caught when type takes a string', () => {
  const result = inspectParameterShape(`
defineTool({ name: 'x', parameters: { type: 'object', properties: {} }, output: {} })
`)
  assert.equal(result.documentParameters, true)
})

test('defineTool: a property map whose property is named type is not a false positive', () => {
  // The keyword test must only read the top level of the literal.
  const result = inspectParameterShape(`
defineTool({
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

test('the compiled parameters reach the registry as a JSON Schema', async () => {
  // The whole point of resolveDefineTool: without it register() stores the
  // property map verbatim and the model is shown {"path":{"type":"string"}}
  // where a JSON Schema belongs.
  //
  // Resolution depends on WHERE the module runs: from this repository the peer is
  // not installed, so the compiler is identity. Both outcomes are correct, and
  // the one that matters — an installed plugin — is covered by
  // scripts/verify-against-host.mjs and by the packaged-copy check below.
  const { createToolCompiler } = await import('../src/define-tool.js')
  const def = await createToolCompiler()
  const compiled = def({
    name: 'x',
    description: 'd',
    parameters: { path: { type: 'string', required: true } },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
      render: () => [],
    },
    execute: async () => ({ text: '' }),
  })
  // Either the Host compiled it, or the identity fallback kept the property map.
  // What must never happen is a half-compiled object.
  const isSchema = compiled.parameters.type === 'object' && compiled.parameters.properties
  const isPropertyMap = compiled.parameters.path?.type === 'string'
  assert.ok(isSchema || isPropertyMap, JSON.stringify(compiled.parameters))
  // output is untouched either way; defineTool normalises it, not discards it.
  assert.equal(compiled.output.schema.type, 'object')
})

test('an installed copy compiles parameters into a JSON Schema', async (t) => {
  // Simulate installation: copy the bundle into the profile so the peer resolves.
  const profileModules = join(process.env.USERPROFILE ?? '', '.dsh', 'profiles', 'node_modules')
  const peer = join(profileModules, '@deepseek-ai', 'dsh-tools')
  if (!existsSync(peer)) {
    t.skip('no DSH installation on this machine')
    return
  }
  const probe = join(profileModules, '_dsc_verify_probe')
  rmSync(probe, { recursive: true, force: true })
  mkdirSync(probe, { recursive: true })
  try {
    cpSync(join(root, 'index.js'), join(probe, 'index.js'))
    cpSync(join(root, 'src'), join(probe, 'src'), { recursive: true })
    writeFileSync(join(probe, 'package.json'), JSON.stringify({ name: 'probe', type: 'module', version: '0.0.0' }))
    const bundle = await import(pathToFileURL(join(probe, 'index.js')).href)
    const regs = []
    await bundle.apply({ tools: { register: (d) => (regs.push(d), () => {}) }, effect: (f) => f() })
    assert.ok(regs.length > 0, 'the bundle must register tools')
    for (const definition of regs) {
      assert.equal(definition.parameters?.type, 'object', `${definition.name} parameters must be a JSON Schema`)
      assert.equal(typeof definition.parameters.properties, 'object', `${definition.name} needs properties`)
    }
  } finally {
    rmSync(probe, { recursive: true, force: true })
  }
})

test('the built-in compiler matches the Host output exactly', async (t) => {
  // src/define-tool.js compiles the property map itself so the plugin works in
  // every install layout. The Host's own compiler is the specification; if they
  // ever diverge, this fails rather than shipping a different schema.
  const probe = join(process.env.USERPROFILE ?? '', '.dsh', 'profiles', 'node_modules', '@deepseek-ai', 'dsh-tools')
  if (!existsSync(probe)) {
    t.skip('no DSH installation to compare against')
    return
  }
  const { compileParameters } = await import('../src/define-tool.js')
  const host = await import(pathToFileURL(join(probe, 'lib', 'index.js')).href)
  const cases = [
    { path: { type: 'string', required: true, description: 'd' } },
    { path: { type: 'string', description: 'd' } },
    {},
    { a: { type: 'number' }, b: { type: 'boolean', required: true } },
    { list: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { n: { type: 'integer', required: true } } } } },
  ]
  for (const input of cases) {
    assert.deepEqual(
      compileParameters(input),
      host.parameterSchemaSpecToJsonSchema(input),
      `compiler diverged for ${JSON.stringify(input)}`,
    )
  }
})

test('a required property is lifted into the schema-wide array', async () => {
  const { compileParameters } = await import('../src/define-tool.js')
  const compiled = compileParameters({ a: { type: 'string', required: true }, b: { type: 'string' } })
  assert.deepEqual(compiled.required, ['a'])
  assert.equal(compiled.properties.a.type, 'string')
  assert.equal(compiled.properties.a.required, undefined, 'required must not survive on the property')
})

test('required: false is rejected, because the key only lifts a name', async () => {
  // Measured against the Host: omitting `required` is how an optional property is
  // written; `required: false` throws. This compiler accepted it until a bug report
  // for an unrelated plugin was checked against the real Host.
  //
  //   required omitted   ok    {"type":"object","properties":{...}}
  //   required: false    FAIL  parameters.page.required must be true when present
  //   required: true     ok    {..., "required":["page"]}
  const { createToolCompiler } = await import('../src/define-tool.js')
  const def = await createToolCompiler()
  const output = { schema: { type: 'object', additionalProperties: true }, render: () => [] }
  const build = (parameters) => def({ name: 'x', parameters, output, execute: async () => ({}) })

  assert.deepEqual(build({ page: { type: 'integer' } }).parameters, {
    type: 'object',
    properties: { page: { type: 'integer' } },
  })
  assert.deepEqual(build({ page: { type: 'integer', required: true } }).parameters, {
    type: 'object',
    properties: { page: { type: 'integer' } },
    required: ['page'],
  })
  assert.throws(() => build({ page: { type: 'integer', required: false } }), /required must be true/)
})

test('a local defineTool wrapper makes the file unreadable, so it is skipped', () => {
  // `yasaxiwind/dsh-branch-studio` defines its own `function defineTool(options)`
  // that forwards `parameters` untouched, then passes both literals and variables
  // through it. What reaches the registry cannot be decided from this file, and
  // reporting the literals was a false positive. Skipping is the rule.
  const result = inspectParameterShape(`
function defineTool(options) {
  return { name: options.name, parameters: options.parameters, output: options.output }
}
ctx.tools.register(defineTool({
  name: 'x',
  parameters: { type: 'object', properties: {} },
  output: {},
}))
`)
  assert.equal(result.looksLikeTool, false)
  assert.equal(result.documentParameters, false)
})
