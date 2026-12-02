import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkBundle } from '../src/doctor.js'
import { scaffold } from '../src/scaffold.js'
import { parseYaml } from '../src/yaml.js'

const io = { parseYaml }

async function withTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('a freshly scaffolded host bundle passes with no problems', async () => {
  await withTemp(async (root) => {
    const target = join(root, 'demo')
    await scaffold(target, { name: 'demo', kind: 'host' })
    const result = await checkBundle(target, io)
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics))
    assert.equal(result.diagnostics.length, 0)
  })
})

test('a freshly scaffolded ui bundle passes with no problems', async () => {
  await withTemp(async (root) => {
    const target = join(root, 'demo-ui')
    await scaffold(target, { name: 'demo-ui', kind: 'ui' })
    const result = await checkBundle(target, io)
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics))
  })
})

test('reports a missing type: module as an error', async () => {
  await withTemp(async (root) => {
    await mkdir(join(root, 'locale'), { recursive: true })
    await writeFile(join(root, 'package.json'), JSON.stringify({
      name: 'x', version: '1.0.0',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(root, 'cordis.patch.yml'), '- insert:\n    - id: x\n      name: x\n')
    const result = await checkBundle(root, io)
    assert.equal(result.ok, false)
    assert.ok(result.diagnostics.some((d) => d.rule === 'manifest/type'))
  })
})

test('reports a patch syntax error without throwing', async () => {
  await withTemp(async (root) => {
    await writeFile(join(root, 'package.json'), JSON.stringify({
      name: 'x', version: '1.0.0', type: 'module',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(root, 'cordis.patch.yml'), '- insert:\n\t- id: x\n')
    const result = await checkBundle(root, io)
    assert.equal(result.ok, false)
    assert.ok(result.diagnostics.some((d) => d.rule === 'bundle/patch-syntax'))
  })
})

test('reports duplicate row ids', async () => {
  await withTemp(async (root) => {
    await writeFile(join(root, 'package.json'), JSON.stringify({
      name: 'x', version: '1.0.0', type: 'module',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(root, 'cordis.patch.yml'), "- insert:\n    - id: dup\n      name: a\n    - id: dup\n      name: b\n")
    const result = await checkBundle(root, io)
    assert.ok(result.diagnostics.some((d) => d.rule === 'row/id-duplicate'))
  })
})

test('rejects a row name that is a filesystem path', async () => {
  // Absolute paths are never valid: the Loader only special-cases a leading ".",
  // importing everything else as a specifier.
  await withTemp(async (root) => {
    await writeFile(join(root, 'package.json'), JSON.stringify({
      name: 'x', version: '1.0.0', type: 'module',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(root, 'cordis.patch.yml'), "- insert:\n    - id: a\n      name: '/abs/somewhere'\n")
    const result = await checkBundle(root, io)
    assert.ok(result.diagnostics.some((d) => d.rule === 'row/name-shape'))
  })
})

test('rejects a relative row name that resolves to nothing', async () => {
  // A relative name is legitimate — the Loader does `new URL(name, baseUrl)` —
  // so what makes it wrong is the missing file, not the shape.
  await withTemp(async (root) => {
    await writeFile(join(root, 'package.json'), JSON.stringify({
      name: 'x', version: '1.0.0', type: 'module',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(root, 'cordis.patch.yml'), "- insert:\n    - id: a\n      name: './somewhere'\n")
    const result = await checkBundle(root, io)
    assert.ok(result.diagnostics.some((d) => d.rule === 'row/name-relative'))
  })
})

test('reports a meta.detail path that escapes the package', async () => {
  await withTemp(async (root) => {
    await mkdir(join(root, 'locale'), { recursive: true })
    await writeFile(join(root, 'package.json'), JSON.stringify({
      name: 'x', version: '1.0.0', type: 'module',
      exports: { '.': './index.js', './locale/*.json': './locale/*.json', './icon': './icon.svg' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(root, 'index.js'), 'export function apply() {}\n')
    await writeFile(join(root, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    await writeFile(join(root, 'cordis.patch.yml'), '- insert:\n    - id: x\n      name: x\n')
    await writeFile(join(root, 'locale', 'en.json'), JSON.stringify({
      meta: { title: 'X', description: 'd', detail: '../../outside.md' },
    }))
    const result = await checkBundle(root, io)
    assert.ok(result.diagnostics.some((d) => d.rule === 'meta/detail-escape'))
  })
})

test('scaffold refuses to overwrite an existing directory', async () => {
  await withTemp(async (root) => {
    const target = join(root, 'demo')
    await scaffold(target, { name: 'demo' })
    await assert.rejects(() => scaffold(target, { name: 'demo' }), /already exists/)
    await scaffold(target, { name: 'demo', force: true })
  })
})
