#!/usr/bin/env node
/**
 * Validate the shipped tools with the Host's own normaliser, when it is installed.
 *
 * Every other test mounts the bundle against a stub `{ tools: { register } }`.
 * A stub cannot fail the way the Host does, and it did not: the tools shipped
 * with no `output` declaration and with a `parameters` document instead of the
 * property map the Host reads. Both throw only on a real install.
 *
 * This script imports `defineTool` from the DSH package that is actually
 * installed in the local profile and runs it over every registration. It skips
 * with exit 0 and a clear message when no installation is present, so it is safe
 * in CI on a machine without DSH.
 *
 * @module scripts/verify-against-host
 */
import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Candidate locations of an installed dsh-tools, most specific first. */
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
  tools: { register: (definition) => registrations.push(definition) },
  effect: (fn) => fn(),
}

const bundle = await import(pathToFileURL(join(root, 'index.js')).href)
await bundle.apply(ctx)

let failures = 0
for (const definition of registrations) {
  try {
    defineTool(definition)
    console.log(`ok   ${definition.name}`)
  } catch (error) {
    failures++
    console.log(`FAIL ${definition.name}: ${error.constructor.name}: ${error.message}`)
  }
}

// The two shapes that used to ship. Both must be rejected; if the Host's rules
// ever loosen, this tells us rather than letting the verification go quiet.
const controls = [
  ['no output declaration', { name: 'c1', description: 'x', parameters: {}, execute: async () => ({}) }],
  ['parameters as a schema document', {
    name: 'c2',
    description: 'x',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({}),
    output: { schema: { type: 'object' }, render: () => [] },
  }],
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
