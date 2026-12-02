import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { checkBundle } from '../src/doctor.js'
import { parseYaml } from '../src/yaml.js'

/**
 * A plugin whose entry is build output is not broken.
 *
 * Found by running `doctor` against `dsh-market` (13.8k stars, a real production
 * plugin). It has `main: "lib/index.js"` and `lib/` in .gitignore, because `lib`
 * is what `tsc` produces. The check reported the most severe error it has —
 * "no entry module resolves" — on a plugin that ships and installs correctly.
 *
 * The rule never distinguished "declares no entry" from "declares an entry the
 * checkout does not contain". Only the first is a defect.
 */

async function fixture(manifest, files = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-built-'))
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest, null, 2))
  const defaults = {
    'cordis.patch.yml': "- insert:\n    - id: fixture\n      name: 'fixture'\n",
    'locale/en.json': JSON.stringify({ meta: { title: 'Fixture', description: 'A fixture.' } }),
  }
  for (const [name, content] of Object.entries({ ...defaults, ...files })) {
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
  exports: { '.': { types: './lib/types/index.d.ts', default: './lib/index.js' } },
  main: 'lib/index.js',
  files: ['lib', 'cordis.patch.yml', 'locale'],
  dsh: { bundle: { patch: './cordis.patch.yml' } },
}

const rules = (report) => report.diagnostics.map((d) => d.rule)

test('an entry that is build output is info, not an error', async () => {
  const dir = await fixture(base)
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(!rules(report).includes('row/entry'), 'build output must not be reported as a missing entry')
    assert.ok(rules(report).includes('row/entry-built'), `expected row/entry-built, got ${rules(report)}`)
    const issue = report.diagnostics.find((d) => d.rule === 'row/entry-built')
    assert.equal(issue.severity, 'info')
    // A plugin that only has informational findings must not fail the run.
    assert.equal(report.ok, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the built entry is named by its runtime path, not its type declaration', async () => {
  // `{ types: "./lib/types/index.d.ts", default: "./lib/index.js" }` lists the
  // .d.ts first. Reporting that as "the entry" tells the reader nothing useful.
  const dir = await fixture(base)
  try {
    const report = await checkBundle(dir, { parseYaml })
    const issue = report.diagnostics.find((d) => d.rule === 'row/entry-built')
    assert.match(issue.message, /lib\/index\.js/)
    assert.ok(!/\.d\.ts/.test(issue.message), `should not name the type declaration: ${issue.message}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a package that declares no entry at all is still an error', async () => {
  const manifest = { ...base }
  delete manifest.exports
  delete manifest.main
  const dir = await fixture(manifest)
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(rules(report).includes('row/entry'), `expected row/entry, got ${rules(report)}`)
    assert.equal(report.ok, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an entry that is present is checked normally, with no built note', async () => {
  const dir = await fixture(
    { ...base, main: 'index.js', exports: { '.': './index.js' } },
    { 'index.js': 'export const inject = []\nexport function apply() {}\n' },
  )
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(!rules(report).includes('row/entry'))
    assert.ok(!rules(report).includes('row/entry-built'), 'a checked-in entry is not build output')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
