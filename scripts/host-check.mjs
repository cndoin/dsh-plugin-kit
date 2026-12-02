#!/usr/bin/env node
/**
 * Check a bundle the way the Host does, without starting a profile.
 *
 * `doctor` reads the bundle statically. This runs it: import the module, call
 * apply() with a ctx that captures what register() receives, then validate each
 * captured definition against the Host's own schema validator.
 *
 * The distinction matters. doctor passed a scaffolded bundle that registered a
 * property map where the request builder needs a schema document — the manifest,
 * patch and locale were all correct, and the defect was inside the definition the
 * module builds at runtime. Nothing static can see that.
 *
 *   node scripts/host-check.mjs <bundle-dir>
 *
 * Requires a DSH profile to borrow @deepseek-ai/dsh-tools from. Set
 * DSH_PROFILE_NODE_MODULES, or it uses the default profile location on this host.
 */

import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const bundleDir = process.argv[2]
if (!bundleDir) {
  process.stderr.write('usage: host-check.mjs <bundle-dir>\n')
  process.exit(2)
}
const root = resolve(bundleDir)
if (!existsSync(join(root, 'package.json'))) {
  process.stderr.write(`${root}: no package.json\n`)
  process.exit(2)
}

const profileModules =
  process.env.DSH_PROFILE_NODE_MODULES ??
  join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh', 'profiles', 'node_modules')
const toolsEntry = join(profileModules, '@deepseek-ai', 'dsh-tools', 'lib', 'index.js')
if (!existsSync(toolsEntry)) {
  process.stderr.write(
    `cannot find @deepseek-ai/dsh-tools under ${profileModules}\n` +
      'Set DSH_PROFILE_NODE_MODULES to a profile node_modules directory.\n',
  )
  process.exit(2)
}

const host = await import(pathToFileURL(toolsEntry).href)
const module = await import(pathToFileURL(join(root, 'index.js')).href)

const captured = []
const ctx = {
  tools: {
    register(definition) {
      captured.push(definition)
      return () => {}
    },
  },
  effect: (fn) => fn(),
  on: () => () => {},
  emit: () => {},
}

try {
  module.apply(ctx, {})
} catch (error) {
  process.stderr.write(`apply() threw: ${error.constructor.name}: ${error.message}\n`)
  process.exit(1)
}

let failures = 0
const fail = (message) => {
  process.stdout.write(`FAIL ${message}\n`)
  failures += 1
}

if (captured.length === 0) {
  // Not a failure on its own: a bundle may only add a Service or listen for
  // events. Say so rather than pass silently.
  process.stdout.write('note: the plugin registered no tools\n')
}

for (const definition of captured) {
  const name = definition.name ?? '(unnamed)'
  if (typeof definition.name !== 'string' || definition.name === '') fail(`${name}: no name`)
  if (typeof definition.description !== 'string') fail(`${name}: no description`)
  if (typeof definition.execute !== 'function') fail(`${name}: no execute`)

  if (!definition.output || typeof definition.output !== 'object') {
    fail(`${name}: no output`)
  } else {
    if (typeof definition.output.render !== 'function') fail(`${name}: output.render is not a function`)
    try {
      host.assertSupportedJsonSchema(definition.output.schema)
      process.stdout.write(`ok   ${name}: output.schema\n`)
    } catch (error) {
      fail(`${name}: output.schema ${error.message}`)
    }
  }

  // parameters is forwarded verbatim as the tool's input_schema.
  try {
    host.assertSupportedJsonSchema(definition.parameters)
    if (definition.parameters?.type !== 'object') {
      fail(`${name}: parameters.type is ${JSON.stringify(definition.parameters?.type)}, not "object"`)
    } else {
      process.stdout.write(`ok   ${name}: parameters\n`)
    }
  } catch (error) {
    fail(`${name}: parameters is not a JSON Schema document — ${error.message}`)
  }
}

process.stdout.write(failures === 0 ? '\nhost accepts the bundle\n' : `\n${failures} problem(s)\n`)
process.exit(failures === 0 ? 0 : 1)
