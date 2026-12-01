import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const bundleDir = join(root, 'plugin')

async function walk(dir, base = dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(full, base)))
    else out.push(relative(base, full))
  }
  return out
}

test('the bundle is a separate package that declares dsh.bundle', async () => {
  const manifest = JSON.parse(await readFile(join(bundleDir, 'package.json'), 'utf8'))
  assert.equal(manifest.type, 'module')
  assert.ok(manifest.dsh?.bundle?.patch, 'a bundle must declare dsh.bundle.patch')
  // The CLI package must NOT claim to be installable.
  const cli = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(cli.dsh, undefined, 'the CLI is invoked, not mounted; dsh.bundle would be a false claim')
})

test('the bundle patch is valid YAML that inserts one row', async () => {
  const { parseYaml } = await import('../src/yaml.js')
  const doc = parseYaml(await readFile(join(bundleDir, 'cordis.patch.yml'), 'utf8'))
  assert.ok(Array.isArray(doc))
  const insert = doc[0]?.insert
  assert.ok(Array.isArray(insert) && insert.length === 1)
  assert.equal(insert[0].id, 'dsh-service-check-plugin')
  assert.equal(insert[0].name, 'dsh-service-check-plugin')
})

test('the vendored sources are byte-identical to src/', async () => {
  const vendored = await walk(join(bundleDir, 'vendor'))
  assert.ok(vendored.length >= 8, `expected the whole src tree, got ${vendored.length} files`)
  for (const rel of vendored) {
    const a = await readFile(join(bundleDir, 'vendor', rel), 'utf8')
    const b = await readFile(join(root, 'src', rel), 'utf8')
    assert.equal(a, b, `plugin/vendor/${rel} drifted from src/${rel} — run node scripts/sync-plugin.mjs`)
  }
})

test('sync-plugin reproduces the vendored tree exactly', async () => {
  const before = await walk(join(bundleDir, 'vendor'))
  const run = spawnSync(process.execPath, [join(root, 'scripts', 'sync-plugin.mjs')], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  const after = await walk(join(bundleDir, 'vendor'))
  assert.deepEqual(after.sort(), before.sort(), 'sync is not idempotent')
})

test('the bundle entry imports only from its own directory', async () => {
  const source = await readFile(join(bundleDir, 'index.js'), 'utf8')
  const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1])
  for (const spec of imports) {
    assert.ok(
      spec.startsWith('./') || spec.startsWith('node:'),
      `${spec} escapes the bundle; it will fail once installed as a package`,
    )
  }
})

test('the bundle declares the tools it registers', async () => {
  const source = await readFile(join(bundleDir, 'index.js'), 'utf8')
  assert.match(source, /export const inject = \['tools'\]/)
  for (const tool of ['dsh_plugin_check', 'dsh_service_lookup', 'dsh_inject_suggest', 'dsh_catalog_status']) {
    assert.ok(source.includes(`name: '${tool}'`), `index.js does not register ${tool}`)
  }
})

test('the bundle passes its own doctor', async () => {
  const { checkBundle } = await import('../src/doctor.js')
  const { parseYaml } = await import('../src/yaml.js')
  const result = await checkBundle(bundleDir, { parseYaml })
  assert.deepEqual(
    result.diagnostics.filter((d) => d.severity === 'error'),
    [],
    result.diagnostics.map((d) => `${d.rule}: ${d.message}`).join('\n'),
  )
})
