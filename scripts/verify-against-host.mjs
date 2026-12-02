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
  try {
    const compiled = defineTool(definition)
    const p = compiled.parameters
    if (!p || p.type !== 'object' || typeof p.properties !== 'object') {
      failures++
      console.log(`FAIL ${definition.name}: parameters is not a JSON Schema: ${JSON.stringify(p).slice(0, 80)}`)
      continue
    }
    console.log(`ok   ${definition.name}  parameters=${JSON.stringify(p).slice(0, 60)}`)
  } catch (error) {
    failures++
    console.log(`FAIL ${definition.name}: ${error.constructor.name}: ${error.message}`)
  }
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
