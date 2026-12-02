import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { inspectToolRegistrations } from '../src/services.js'
import { scaffold } from '../src/scaffold.js'
import { checkBundle } from '../src/doctor.js'
import { parseYaml } from '../src/yaml.js'

/**
 * Every `--kind tool` scaffold produced a plugin that throws at load.
 *
 * ctx.tools.register() begins with:
 *
 *   throw new TypeError(`tool "${name}" must declare output { schema, render, presentationMeta? }`)
 *   -- packages/core/tools/src/entries.ts, assertToolDefinition
 *
 * The scaffold emitted no `output`, and `execute()` returned `{ content }`
 * instead of the canonical value the executor projects through `output.render`.
 * So the plugin installed, mounted, and threw — the exact failure mode this tool
 * exists to catch, in the tool's own output.
 *
 * Found by walking the user journey end to end and then checking the generated
 * code against the shipped contract, which nothing had done.
 */

test('the tool scaffold declares output and returns a canonical value', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-scaffold-'))
  try {
    await scaffold(join(dir, 'demo'), { name: 'demo', kind: 'tool' })
    const source = await (await import('node:fs/promises')).readFile(join(dir, 'demo', 'index.js'), 'utf8')

    // The mandatory declaration.
    assert.match(source, /output\s*:/, 'the scaffold must declare output')
    assert.match(source, /schema\s*:/, 'output needs a schema')
    assert.match(source, /render\s*:/, 'output needs a render projection')

    // execute() must not return model content; the executor builds it.
    assert.ok(
      !/return\s*\{\s*content\s*:/.test(source),
      'execute() returns the canonical value, not { content }',
    )

    // And the check agrees with the scaffold.
    const report = await checkBundle(join(dir, 'demo'), { parseYaml })
    assert.ok(
      !report.diagnostics.some((d) => d.rule === 'tool/output-missing'),
      `the scaffold must pass its own check: ${JSON.stringify(report.diagnostics)}`,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a registration without output is reported', () => {
  const result = inspectToolRegistrations(`
export function apply(ctx) {
  ctx.tools.register({
    name: 'x',
    description: 'd',
    async execute(args) { return { content: [] } },
  })
}
`)
  assert.equal(result.looksLikeTool, true)
  assert.equal(result.declaresOutput, false)
})

test('a registration with output is not reported', () => {
  const result = inspectToolRegistrations(`
export function apply(ctx) {
  ctx.tools.register({
    name: 'x',
    description: 'd',
    async execute(args) { return { text: 'ok' } },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } } },
      render: (args, value) => [{ type: 'text', text: value.text }],
    },
  })
}
`)
  assert.equal(result.looksLikeTool, true)
  assert.equal(result.declaresOutput, true)
})

test('a file with no tool registration is not affected', () => {
  const result = inspectToolRegistrations('export function apply(ctx) { ctx.on("x", () => {}) }\n')
  assert.equal(result.looksLikeTool, false)
})

test('one good and one bad registration in the same file is reported', () => {
  const result = inspectToolRegistrations(`
ctx.tools.register({ name: 'a', output: { schema: {}, render: () => [] } })
ctx.tools.register({ name: 'b' })
`)
  assert.equal(result.declaresOutput, false)
})

test('a registration that cannot be judged is skipped, not failed', () => {
  // Four false errors came from guessing. Each of these registers a correct
  // tool, and none can be read by this file alone.
  const shapes = {
    'compiler wrapper': `ctx.tools.register(def({\n  name: 'x',\n  output: OUTPUT,\n}))`,
    'factory call': `ctx.tools.register(createTool({ controller, guidance }))`,
    'prebuilt variable': `ctx.tools.register(pluginTool)`,
    'spread': `ctx.tools.register({ ...definition, execute: async () => 1 })`,
  }
  for (const [label, source] of Object.entries(shapes)) {
    const result = inspectToolRegistrations(source)
    assert.equal(result.declaresOutput, true, `must not report ${label}: ${JSON.stringify(result)}`)
  }
})

test('a doc comment mentioning the call is not a registration', () => {
  const result = inspectToolRegistrations(' * @returns {object} `ctx.tools.register` definition.\n')
  assert.equal(result.looksLikeTool, false)
})

test('a direct literal without output is still reported', () => {
  const result = inspectToolRegistrations(`ctx.tools.register({\n  name: 'x',\n  execute: async () => 1,\n})`)
  assert.equal(result.looksLikeTool, true)
  assert.equal(result.declaresOutput, false)
})

test('comment stripping preserves offsets', async () => {
  // The first version shortened the text, so the object walk used stale indices
  // and read the wrong bytes - which turned into a silent internal error.
  const { createToolCompiler } = await import('../src/define-tool.js')
  void createToolCompiler
  const withComment = `// ctx.tools.register({ name: 'ghost' })\nctx.tools.register({\n  name: 'real',\n  output: O,\n})\n`
  const result = inspectToolRegistrations(withComment)
  assert.equal(result.looksLikeTool, true)
  assert.equal(result.declaresOutput, true)
})
