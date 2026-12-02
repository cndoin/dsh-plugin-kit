import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { checkBundle, exportsApplyForTest } from '../src/doctor.js'
import { parseYaml } from '../src/yaml.js'

/**
 * Four more shapes real plugins use, found by running the check against ten of
 * them. Each was reported as an error or crashed the run before.
 *
 *   caoyiwei850/dsh-client-ui-skins     exports["./client"] as a conditions object
 *   frederico-kluser/dsh-orquestrator   a relative row name
 *   WenhongPan/dsh-projects             export { apply, inject, name }
 */

async function fixture(manifest, files = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-real2-'))
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest, null, 2))
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name)
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, content)
  }
  return dir
}

const base = {
  name: 'fixture',
  version: '1.0.0',
  type: 'module',
  exports: { '.': './index.js' },
  files: ['index.js', 'cordis.patch.yml'],
  dsh: { bundle: { patch: './cordis.patch.yml' } },
}
const entry = { 'index.js': 'export const inject = []\nexport function apply() {}\n' }
const patch = { 'cordis.patch.yml': "- insert:\n    - id: fixture\n      name: 'fixture'\n" }
const rules = (report) => report.diagnostics.map((d) => d.rule)

test('exports["./client"] as a conditions object does not crash the run', async () => {
  const dir = await fixture(
    {
      ...base,
      exports: { '.': { default: './index.js' }, './client': { default: './lib/client.js' } },
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
    },
    { ...entry, ...patch },
  )
  try {
    const report = await checkBundle(dir, { parseYaml })
    // The client file is build output, so the outcome is info, not a throw.
    assert.ok(!rules(report).includes('client/file'), 'a conditions object is not a missing file')
    assert.ok(rules(report).includes('client/file-built'), `expected client/file-built, got ${rules(report)}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a conditions object with types listed first resolves to the runtime file', async () => {
  const dir = await fixture(
    {
      ...base,
      exports: { '.': { default: './index.js' }, './client': { types: './lib/client.d.ts', default: './lib/client.js' } },
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
    },
    { ...entry, ...patch },
  )
  try {
    const report = await checkBundle(dir, { parseYaml })
    const note = report.diagnostics.find((d) => d.rule === 'client/file-built')
    assert.match(note.message, /lib\/client\.js/)
    assert.ok(!/\.d\.ts/.test(note.message), `should name the runtime file: ${note.message}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('export { apply, inject, name } counts as exporting apply', async () => {
  const dir = await fixture(base, {
    'index.js': 'function apply() {}\nconst inject = []\nconst name = "fixture"\nexport { apply, inject, name }\n',
    ...patch,
  })
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(!rules(report).includes('row/entry-esm'), `export list must be recognised, got ${rules(report)}`)
    assert.equal(report.ok, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('other export forms are still recognised', async () => {
  const sources = [
    'export function apply(ctx) {}',
    'export async function apply(ctx) {}',
    'export default class Plugin {}',
    'export default function apply(ctx) {}',
  ]
  for (const source of sources) {
    const dir = await fixture(base, { 'index.js': source + '\n', ...patch })
    try {
      const report = await checkBundle(dir, { parseYaml })
      assert.ok(!rules(report).includes('row/entry-esm'), `should accept: ${source}`)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

test('a module that exports nothing still fails', async () => {
  const dir = await fixture(base, {
    'index.js': 'export const inject = []\nexport const name = "x"\n',
    ...patch,
  })
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(rules(report).includes('row/entry-esm'), `expected row/entry-esm, got ${rules(report)}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a relative row name is valid when the file ships', async () => {
  // The Loader resolves "." against the composition baseUrl:
  //   else if (name.startsWith(".")) return await import(new URL(name, baseUrl).href)
  const dir = await fixture(base, {
    'index.js': 'export function apply() {}\n',
    'lib/plugin.js': 'export function apply() {}\n',
    'cordis.patch.yml': "- insert:\n    - id: fixture\n      name: './lib/plugin.js'\n",
  })
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(!rules(report).includes('row/name-shape'), 'a relative name is not a malformed specifier')
    assert.ok(!rules(report).includes('row/name-relative'), `the file ships, so it resolves: ${rules(report)}`)
    assert.equal(report.ok, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a relative row name that points at nothing is an error', async () => {
  // Not under lib/dist/build: those are build output, so a missing file there is
  // info (row/name-generated), not an error. This must point somewhere ordinary.
  const dir = await fixture(base, {
    'index.js': 'export function apply() {}\n',
    'cordis.patch.yml': "- insert:\n    - id: fixture\n      name: './src/missing.js'\n",
  })
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(rules(report).includes('row/name-relative'), `expected row/name-relative, got ${rules(report)}`)
    assert.equal(report.ok, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a multi-line export list counts', () => {
  // Bundled output writes the list across lines:
  //   export {
  //     CostMeter,
  //     index_default as default
  //   }
  const source = 'const apply = () => {}\nexport {\n  apply,\n  other\n};\n'
  assert.ok(exportsApplyForTest(source), 'a multi-line export list is still an export list')
})

test('export default an identifier counts', () => {
  assert.ok(exportsApplyForTest('const plugin = {}\nexport default plugin\n'))
})

test('X as default inside a list counts', () => {
  assert.ok(exportsApplyForTest('const index_default = {}\nexport { index_default as default }\n'))
})

test('export * from counts', () => {
  assert.ok(exportsApplyForTest("export * from './impl.js'\n"))
})

test('a module exporting neither apply nor a default still fails', () => {
  assert.equal(exportsApplyForTest('export const inject = []\nexport const name = "x"\n'), false)
})

test('a client entry that is misspelled is an error, not build output', async () => {
  // This was a real hole: every absent client file was reported as info
  // ("build output"), so a typo in exports["./client"] passed silently.
  const dir = await fixture(
    {
      ...base,
      exports: { '.': './index.js', './client': './client-mispelled.js' },
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
    },
    { ...entry, ...patch },
  )
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(rules(report).includes('client/file'), `expected client/file, got ${rules(report)}`)
    assert.equal(report.ok, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a client entry under a build directory stays info', async () => {
  const dir = await fixture(
    {
      ...base,
      exports: { '.': './index.js', './client': './dist/client.js' },
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
    },
    { ...entry, ...patch },
  )
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(rules(report).includes('client/file-built'), `expected client/file-built, got ${rules(report)}`)
    assert.ok(!rules(report).includes('client/file'))
    assert.equal(report.ok, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
