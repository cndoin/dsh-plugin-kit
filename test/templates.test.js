import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scaffold } from '../src/scaffold.js'
import { TEMPLATES, templateNames } from '../src/templates/index.js'
import { checkBundle } from '../src/doctor.js'
import { parseYaml } from '../src/yaml.js'

const io = { parseYaml }

async function withTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dshpk-tpl-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('every template produces a bundle that passes doctor', async () => {
  for (const name of templateNames()) {
    await withTemp(async (root) => {
      const target = join(root, name)
      await scaffold(target, { name: `${name}-demo`, template: name })
      const result = await checkBundle(target, io)
      assert.equal(result.ok, true, `${name}: ${JSON.stringify(result.diagnostics)}`)
    })
  }
})

test('the theme template overrides the generic host entry', async () => {
  await withTemp(async (root) => {
    const target = join(root, 'theme-demo')
    const result = await scaffold(target, { name: 'theme-demo', template: 'theme' })
    assert.equal(result.kind, 'host')
    const source = await readFile(join(target, 'index.js'), 'utf8')
    assert.match(source, /--dsh-accent/)
    assert.doesNotMatch(source, /Register Services or Event listeners here/)
  })
})

test('the mcp template requires a command in its Config schema', async () => {
  await withTemp(async (root) => {
    const target = join(root, 'mcp-demo')
    await scaffold(target, { name: 'mcp-demo', template: 'mcp' })
    const source = await readFile(join(target, 'index.js'), 'utf8')
    assert.match(source, /required: \['command'\]/)
    assert.match(source, /transport/)
  })
})

test('an unknown template is rejected with the available names', async () => {
  await withTemp(async (root) => {
    await assert.rejects(
      () => scaffold(join(root, 'x'), { name: 'x', template: 'nope' }),
      /unknown template "nope"/,
    )
  })
})

test('a template name is independent of the directory name', async () => {
  await withTemp(async (root) => {
    const target = join(root, 'whatever-dir')
    await scaffold(target, { name: 'my-theme', template: 'theme', force: true })
    const manifest = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))
    assert.equal(manifest.name, 'my-theme')
    const patch = await readFile(join(target, 'cordis.patch.yml'), 'utf8')
    assert.match(patch, /id: my-theme/)
  })
})

test('each template declares a kind that exists', () => {
  for (const [name, template] of Object.entries(TEMPLATES)) {
    assert.ok(['host', 'tool', 'ui'].includes(template.kind), `${name} has kind ${template.kind}`)
    assert.ok(typeof template.description === 'string' && template.description.length > 10)
  }
})
