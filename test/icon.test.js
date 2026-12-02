import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { checkBundle, SEVERITY } from '../src/doctor.js'
import { parseYaml } from '../src/yaml.js'

/**
 * An export that points at a file which is not there used to pass silently.
 *
 * Found on this repository: `exports["./icon"]` was declared, `icon.svg` was
 * never created, and `doctor` said "no problems found" - because the rule only
 * checked whether the key existed, not whether it resolved.
 */
async function makeBundle(overrides = {}, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-icon-'))
  const manifest = {
    name: 'icon-fixture',
    version: '0.0.1',
    type: 'module',
    exports: { '.': './index.js', './icon': './icon.svg', './locale/*.json': './locale/*.json' },
    files: ['index.js', 'icon.svg', 'locale'],
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    ...overrides,
  }
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest, null, 2))
  await writeFile(join(dir, 'cordis.patch.yml'), "- insert:\n    - id: icon-fixture\n      name: 'icon-fixture'\n")
  await writeFile(join(dir, 'index.js'), 'export const inject = []\nexport function apply() {}\n')
  if (options.icon !== false) await writeFile(join(dir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  if (options.locale !== false) {
    await rm(join(dir, 'locale'), { recursive: true, force: true })
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(dir, 'locale'), { recursive: true })
    await writeFile(
      join(dir, 'locale', 'en.json'),
      JSON.stringify({ meta: { title: 'Icon fixture', description: 'A fixture.' } }),
    )
  }
  return dir
}

const rules = (report) => report.diagnostics.map((d) => d.rule)

test('a declared icon that does not exist is an error', async () => {
  const dir = await makeBundle({}, { icon: false })
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(rules(report).includes('meta/icon-missing'), `expected meta/icon-missing, got ${rules(report)}`)
    const issue = report.diagnostics.find((d) => d.rule === 'meta/icon-missing')
    assert.equal(issue.severity, SEVERITY.error)
    assert.match(issue.message, /icon\.svg/)
    // A missing icon is fatal for the run, not a warning.
    assert.equal(report.ok, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an icon present in the repository but absent from "files" is a warning', async () => {
  const dir = await makeBundle({ files: ['index.js', 'locale'] })
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(rules(report).includes('meta/icon-unpublished'), `expected meta/icon-unpublished, got ${rules(report)}`)
    const issue = report.diagnostics.find((d) => d.rule === 'meta/icon-unpublished')
    assert.equal(issue.severity, SEVERITY.warn)
    assert.match(issue.hint, /files/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the "files" match is by prefix, as npm publishes it', async () => {
  // npm publishes a directory entry by prefix, so "assets" covers
  // "assets/brand/icon.svg". A plain string compare would report a false warning.
  const dir = await makeBundle({ exports: { '.': './index.js', './icon': './assets/brand/icon.svg' }, files: ['index.js', 'assets'] })
  try {
    await rm(join(dir, 'icon.svg'), { force: true })
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(dir, 'assets', 'brand'), { recursive: true })
    await writeFile(join(dir, 'assets', 'brand', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(!rules(report).includes('meta/icon-missing'), 'a present icon must not be reported missing')
    assert.ok(!rules(report).includes('meta/icon-unpublished'), 'a prefix-covered icon must not be reported unpublished')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('no icon export at all stays a warning, not an error', async () => {
  const dir = await makeBundle({ exports: { '.': './index.js', './locale/*.json': './locale/*.json' }, files: ['index.js', 'locale'] })
  try {
    await rm(join(dir, 'icon.svg'), { force: true })
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(rules(report).includes('meta/icon'), `expected meta/icon, got ${rules(report)}`)
    assert.equal(report.diagnostics.find((d) => d.rule === 'meta/icon').severity, SEVERITY.warn)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('this repository publishes the icon its manifest exports', async () => {
  // The regression that prompted the rule: manifest promised ./icon.svg, the
  // file did not exist, and nobody noticed until a tarball was inspected.
  const root = join(import.meta.dirname, '..')
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.exports['./icon'], './icon.svg')
  assert.ok(manifest.files.includes('icon.svg'), '"files" must publish the icon')
  const report = await checkBundle(root, { parseYaml })
  assert.ok(
    !report.diagnostics.some((d) => d.rule.startsWith('meta/icon')),
    `this package must not trip its own icon rules: ${JSON.stringify(report.diagnostics.filter((d) => d.rule.startsWith('meta/icon')))}`,
  )
})
