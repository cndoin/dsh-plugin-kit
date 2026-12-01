import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyFixes, FIXABLE } from '../src/fix.js'
import { checkBundle } from '../src/doctor.js'
import { parseYaml } from '../src/yaml.js'

const io = { parseYaml }

async function withTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dshpk-fix-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function writeBundle(root, overrides = {}) {
  await mkdir(join(root, 'locale'), { recursive: true })
  const manifest = {
    name: 'demo',
    version: '1.0.0',
    description: 'A demo.',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    ...overrides,
  }
  await writeFile(join(root, 'package.json'), JSON.stringify(manifest, null, 2))
  await writeFile(join(root, 'cordis.patch.yml'), '- insert:\n    - id: demo\n      name: demo\n')
  await writeFile(join(root, 'index.js'), 'export function apply() {}\n')
  return manifest
}

async function fixUntilStable(dir) {
  const changed = []
  for (let pass = 0; pass < 5; pass += 1) {
    const before = await checkBundle(dir, io)
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    const result = await applyFixes(dir, manifest, before.diagnostics)
    if (result.changed.length === 0) break
    changed.push(...result.changed)
  }
  return changed
}

test('every fixable rule is a rule doctor can actually report', async () => {
  const { readFile: read } = await import('node:fs/promises')
  const { fileURLToPath } = await import('node:url')
  const { dirname } = await import('node:path')
  const here = dirname(fileURLToPath(import.meta.url))
  const doctorSource = await read(join(here, '..', 'src', 'doctor.js'), 'utf8')
  for (const rule of Object.keys(FIXABLE)) {
    assert.equal(typeof FIXABLE[rule], 'string')
    assert.ok(FIXABLE[rule].length > 5)
    assert.ok(
      doctorSource.includes(`'${rule}'`),
      `FIXABLE lists "${rule}" but doctor.js never emits it — the help text would lie`,
    )
  }
})

test('fixes add type module, locale export, icon and metadata', async () => {
  await withTemp(async (root) => {
    const dir = join(root, 'b')
    await writeBundle(dir)
    await writeFile(join(dir, 'locale', 'en.json'), JSON.stringify({ meta: {} }))
    const changed = await fixUntilStable(dir)
    assert.ok(changed.some((c) => /type.*module/.test(c)), changed.join('|'))
    assert.ok(changed.some((c) => /locale\/\*\.json/.test(c)))
    assert.ok(changed.some((c) => /icon\.svg/.test(c)))

    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    assert.equal(manifest.type, 'module')
    assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
    assert.equal(manifest.exports['./icon'], './icon.svg')

    const locale = JSON.parse(await readFile(join(dir, 'locale', 'en.json'), 'utf8'))
    assert.equal(locale.meta.title, 'Demo')
    assert.equal(locale.meta.description, 'A demo.')
  })
})

test('a bundle with no locale file gets one created', async () => {
  await withTemp(async (root) => {
    const dir = join(root, 'b')
    await writeBundle(dir)
    await rm(join(dir, 'locale'), { recursive: true, force: true })
    const changed = await fixUntilStable(dir)
    assert.ok(changed.some((c) => /locale\/en\.json: created/.test(c)), changed.join('|'))
    const locale = JSON.parse(await readFile(join(dir, 'locale', 'en.json'), 'utf8'))
    assert.equal(locale.meta.title, 'Demo')
  })
})

test('a meta.detail pointing at a missing file is removed', async () => {
  await withTemp(async (root) => {
    const dir = join(root, 'b')
    await writeBundle(dir)
    await writeFile(
      join(dir, 'locale', 'en.json'),
      JSON.stringify({ meta: { title: 'T', description: 'D', detail: 'docs/GONE.md' } }),
    )
    const changed = await fixUntilStable(dir)
    assert.ok(changed.some((c) => /removed meta.detail/.test(c)), changed.join('|'))
    const locale = JSON.parse(await readFile(join(dir, 'locale', 'en.json'), 'utf8'))
    assert.equal(locale.meta.detail, undefined)
  })
})

test('a meta.detail escaping the package is removed', async () => {
  await withTemp(async (root) => {
    const dir = join(root, 'b')
    await writeBundle(dir)
    await writeFile(
      join(dir, 'locale', 'en.json'),
      JSON.stringify({ meta: { title: 'T', description: 'D', detail: '../../outside.md' } }),
    )
    const changed = await fixUntilStable(dir)
    assert.ok(changed.some((c) => /outside the package/.test(c)), changed.join('|'))
  })
})

test('fixing never edits the plugin entry source', async () => {
  await withTemp(async (root) => {
    const dir = join(root, 'b')
    await writeBundle(dir)
    const before = 'export function apply(ctx) {\n  ctx.tools.register({})\n}\n'
    await writeFile(join(dir, 'index.js'), before)
    await fixUntilStable(dir)
    const after = await readFile(join(dir, 'index.js'), 'utf8')
    assert.equal(after, before, 'the linter must not rewrite plugin logic')
  })
})

test('a broken patch is reported as manual, never rewritten', async () => {
  await withTemp(async (root) => {
    const dir = join(root, 'b')
    await writeBundle(dir)
    await writeFile(join(dir, 'cordis.patch.yml'), '- insert:\n\t- id: demo\n')
    const before = await checkBundle(dir, io)
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    const result = await applyFixes(dir, manifest, before.diagnostics)
    assert.ok(result.skipped.some((s) => /cordis\.patch\.yml/.test(s)), result.skipped.join('|'))
    const after = await readFile(join(dir, 'cordis.patch.yml'), 'utf8')
    assert.ok(after.includes('\t'), 'the patch must be left exactly as it was')
  })
})

test('a second fix pass changes nothing', async () => {
  await withTemp(async (root) => {
    const dir = join(root, 'b')
    await writeBundle(dir)
    await fixUntilStable(dir)
    const before = await checkBundle(dir, io)
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    const again = await applyFixes(dir, manifest, before.diagnostics)
    assert.deepEqual(again.changed, [])
  })
})

test('a fixed bundle passes doctor with no problems', async () => {
  await withTemp(async (root) => {
    const dir = join(root, 'b')
    await writeBundle(dir)
    await writeFile(join(dir, 'locale', 'en.json'), JSON.stringify({ meta: {} }))
    await fixUntilStable(dir)
    const result = await checkBundle(dir, io)
    assert.equal(result.ok, true)
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics))
  })
})
