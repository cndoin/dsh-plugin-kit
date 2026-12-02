#!/usr/bin/env node
/**
 * Validate the shipped tools against the Host that is actually installed.
 *
 * Every other test mounts the bundle against a stub `{ tools: { register } }`.
 * A stub cannot fail the way the Host does, and it did not: this project shipped
 * tools with no `output` declaration, with `parameters` written as a JSON Schema
 * document, and registered without `defineTool`, which left the model-facing
 * parameter schema as a property map. All three throw or misbehave only on a real
 * install.
 *
 * Two things are checked:
 *
 *   1. `defineTool(definition)` normalises without throwing, exactly as
 *      `ctx.tools.register(defineTool({...}))` requires.
 *   2. The compiled `parameters` is a real JSON Schema — `type: 'object'` with a
 *      `properties` map — because that value is what reaches the model.
 *
 * Skips with exit 0 when no DSH installation is present, so CI stays portable.
 *
 * @module scripts/verify-against-host
 */
import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const candidates = [
  join(homedir(), '.dsh', 'profiles', 'node_modules', '@deepseek-ai', 'dsh-tools', 'lib', 'index.js'),
]
const found = candidates.find((p) => existsSync(p))
if (!found) {
  console.log('skip: no @deepseek-ai/dsh-tools installation found; cannot verify against the Host')
  process.exit(0)
}

const { defineTool } = await import(pathToFileURL(found).href)
if (typeof defineTool !== 'function') {
  console.log(`skip: ${found} does not export defineTool`)
  process.exit(0)
}

const registrations = []
const ctx = {
  tools: { register: (definition) => (registrations.push(definition), () => {}) },
  effect: (fn) => fn(),
}

const bundle = await import(pathToFileURL(join(root, 'index.js')).href)
await bundle.apply(ctx)

let failures = 0
for (const definition of registrations) {
  // The plugin compiles its own schemas, so `parameters` here is already a JSON
  // Schema document. Verify that, and separately prove the Host's registry would
  // accept the definition by running its own assertion path over a rebuilt one.
  try {
    const p = definition.parameters
    if (!p || p.type !== 'object' || typeof p.properties !== 'object') {
      failures++
      console.log(`FAIL ${definition.name}: parameters is not a JSON Schema: ${JSON.stringify(p).slice(0, 80)}`)
      continue
    }
    const o = definition.output
    if (!o || typeof o.render !== 'function' || !o.schema || o.schema.type !== 'object') {
      failures++
      console.log(`FAIL ${definition.name}: output is incomplete`)
      continue
    }
    // The Host's own normaliser, fed the DSL equivalent of this definition. If
    // it accepts and produces the same schema, the definition is one the Host
    // would have produced itself.
    const hostCompiled = defineTool({
      name: definition.name,
      description: definition.description,
      parameters: toPropertyMap(p),
      output: { schema: toValueSpec(o.schema), render: o.render },
      execute: async () => ({}),
    })
    if (JSON.stringify(hostCompiled.parameters) !== JSON.stringify(p)) {
      failures++
      console.log(`FAIL ${definition.name}: differs from the Host's own compilation`)
      console.log(`   ours: ${JSON.stringify(p)}`)
      console.log(`   host: ${JSON.stringify(hostCompiled.parameters)}`)
      continue
    }
    console.log(`ok   ${definition.name}  parameters=${JSON.stringify(p).slice(0, 60)}`)
  } catch (error) {
    failures++
    console.log(`FAIL ${definition.name}: ${error.constructor.name}: ${error.message}`)
  }
}

/**
 * Turn a compiled JSON Schema back into a property map so defineTool can be run
 * over the definition as a second opinion.
 *
 * `required` is schema-wide in JSON Schema but per-property in the DSL, and the
 * DSL's `required` must be exactly `true`. Anything else on the property is
 * already a valid value node and passes through.
 * @param {object} schema - a compiled parameters document.
 * @returns {object} the equivalent property map.
 */
function toPropertyMap(schema) {
  const required = new Set(schema.required ?? [])
  const map = {}
  for (const [key, value] of Object.entries(schema.properties ?? {})) {
    const { required: _drop, ...rest } = value
    map[key] = required.has(key) ? { ...rest, required: true } : rest
  }
  return map
}

/**
 * Turn an `output.schema` document into the value-schema DSL defineTool expects.
 * The DSL forbids `required` arrays, so a required property is marked on itself.
 * @param {object} schema - a JSON Schema document.
 * @returns {object} the DSL equivalent.
 */
function toValueSpec(schema) {
  const required = new Set(schema.required ?? [])
  const build = (node) => {
    if (!node || typeof node !== 'object') return node
    const out = {}
    for (const [key, value] of Object.entries(node)) {
      if (key === 'required') continue
      if (key === 'properties' && value && typeof value === 'object') {
        out.properties = {}
        for (const [name, child] of Object.entries(value)) {
          const built = build(child)
          out.properties[name] = required.has(name) ? { ...built, required: true } : built
        }
        continue
      }
      if (key === 'items' && value && typeof value === 'object') {
        out.items = build(value)
        continue
      }
      out[key] = value
    }
    return out
  }
  return build(schema)
}

// The exact shapes that shipped broken. Each must be rejected.
const controls = [
  ['no output declaration', { name: 'c1', description: 'x', parameters: {}, execute: async () => ({}) }],
  [
    'parameters as a schema document',
    {
      name: 'c2',
      description: 'x',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({}),
      output: { schema: { type: 'object' }, render: () => [] },
    },
  ],
  // Found while writing a bug report for someone else: `required: false` is not
  // "optional", it is an error. The key only exists to lift the name into the
  // schema-wide `required` array, so `false` says nothing and the Host refuses it.
  // This compiler accepted it until the report was checked against the real Host.
  [
    'a property with required: false',
    {
      name: 'c3',
      description: 'x',
      parameters: { page: { type: 'integer', required: false } },
      execute: async () => ({}),
      output: { schema: { type: 'object' }, render: () => [] },
    },
  ],
]
for (const [label, definition] of controls) {
  try {
    defineTool(definition)
    failures++
    console.log(`FAIL negative control not rejected: ${label}`)
  } catch {
    console.log(`ok   rejects ${label}`)
  }
}

console.log(`\nregistrations: ${registrations.length}, failures: ${failures}`)
process.exit(failures === 0 ? 0 : 1)
