import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findBundles, checkBundle, explainNoBundle } from '../src/doctor.js'
import { parseYaml } from '../src/yaml.js'

async function withTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dshpk-adv-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function write(root, path, body) {
  const full = join(root, path)
  await mkdir(join(full, '..'), { recursive: true })
  await writeFile(full, body)
}

test('a bundle nested in a monorepo subpackage is found', async () => {
  await withTemp(async (root) => {
    await write(root, 'packages/my-plugin/package.json', JSON.stringify({
      name: 'my-plugin',
      version: '1.0.0',
      type: 'module',
      description: 'x',
      exports: { './locale/*.json': './locale/*.json', './icon': './icon.svg' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await write(root, 'packages/my-plugin/cordis.patch.yml', "- insert:\n    - id: my-plugin\n      name: 'my-plugin'\n")
    await write(root, 'packages/my-plugin/index.js', 'export function apply() {}\n')
    await write(root, 'packages/my-plugin/locale/en.json', JSON.stringify({ meta: { title: 'My', description: 'x' } }))
    await write(root, 'packages/my-plugin/icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>')

    const found = await findBundles(root)
    assert.equal(found.length, 1)
    assert.ok(found[0].dir.endsWith('my-plugin'))
    const r = await checkBundle(found[0].dir, { parseYaml })
    assert.equal(r.ok, true, r.diagnostics.map((d) => d.message).join('; '))
  })
})

test('CJK metadata is not mistaken for missing metadata', async () => {
  await withTemp(async (root) => {
    await write(root, 'package.json', JSON.stringify({
      name: 'cjk',
      version: '1.0.0',
      type: 'module',
      description: '中文描述',
      exports: { './locale/*.json': './locale/*.json', './icon': './icon.svg' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await write(root, 'cordis.patch.yml', "- insert:\n    - id: cjk\n      name: 'cjk'\n")
    await write(root, 'index.js', 'export function apply() {}\n')
    await write(root, 'locale/en.json', JSON.stringify({ meta: { title: '插件', description: '中文描述在这里' } }))
    await write(root, 'icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>')

    const r = await checkBundle(root, { parseYaml })
    assert.equal(r.ok, true)
    assert.deepEqual(r.diagnostics.filter((d) => d.rule === 'meta/title'), [])
  })
})

test('two insert operations in one patch both read', async () => {
  await withTemp(async (root) => {
    await write(root, 'package.json', JSON.stringify({
      name: 'two',
      version: '1.0.0',
      type: 'module',
      description: 'x',
      exports: { './locale/*.json': './locale/*.json', './icon': './icon.svg' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await write(root, 'cordis.patch.yml', "- insert:\n    - id: a\n      name: 'a'\n- insert:\n    - id: b\n      name: 'b'\n")
    await write(root, 'index.js', 'export function apply() {}\n')
    await write(root, 'locale/en.json', JSON.stringify({ meta: { title: 'T', description: 'd' } }))
    await write(root, 'icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>')

    const r = await checkBundle(root, { parseYaml })
    assert.equal(r.ok, true, r.diagnostics.map((d) => d.message).join('; '))
  })
})

test('explainNoBundle names the dsh.client mistake by name', async () => {
  await withTemp(async (root) => {
    await write(root, 'package.json', JSON.stringify({
      name: 'client-only',
      version: '1.0.0',
      type: 'module',
      dsh: { client: { platform: 'web' } },
    }))
    const message = await explainNoBundle(root)
    assert.match(message, /dsh\.client/)
    assert.match(message, /does not make the package installable/)
  })
})

test('explainNoBundle names a missing package.json', async () => {
  await withTemp(async (root) => {
    const message = await explainNoBundle(root)
    assert.match(message, /no package\.json/)
  })
})

test('explainNoBundle names invalid JSON rather than swallowing it', async () => {
  await withTemp(async (root) => {
    await write(root, 'package.json', '{ not json')
    const message = await explainNoBundle(root)
    assert.match(message, /not valid JSON/)
  })
})

test('explainNoBundle says so when dsh exists but dsh.bundle does not', async () => {
  await withTemp(async (root) => {
    await write(root, 'package.json', JSON.stringify({ name: 'x', dsh: { somethingElse: true } }))
    const message = await explainNoBundle(root)
    assert.match(message, /no "dsh\.bundle"/)
  })
})

test('explainNoBundle falls back to a plain statement', async () => {
  await withTemp(async (root) => {
    await write(root, 'package.json', JSON.stringify({ name: 'plain', version: '1.0.0' }))
    const message = await explainNoBundle(root)
    assert.match(message, /no "dsh" field/)
  })
})
