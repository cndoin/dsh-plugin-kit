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

test('both packages declare the bundle they ship, and they stay separate', async () => {
  const manifest = JSON.parse(await readFile(join(bundleDir, 'package.json'), 'utf8'))
  assert.equal(manifest.type, 'module')
  assert.ok(manifest.dsh?.bundle?.patch, 'a bundle must declare dsh.bundle.patch')

  // The root package ships a bundle too, so it now declares one. The earlier
  // form of this test asserted the opposite, on the reasoning that the CLI is
  // invoked rather than mounted. That reasoning held while the root had no
  // entry module; now that it has one, refusing to declare it would be the
  // false claim. What still has to hold is that the two packages remain
  // distinct, resolvable, and do not shadow each other.
  const rootManifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(rootManifest.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.notEqual(
    rootManifest.name,
    manifest.name,
    'the root bundle and the standalone plugin must keep distinct package names',
  )
  // Both packages name their patch `./cordis.patch.yml`, because the path is
  // relative to each package root. What must differ is the file it resolves to,
  // so compare the resolved paths rather than the strings.
  const { existsSync } = await import('node:fs')
  const rootPatch = join(root, rootManifest.dsh.bundle.patch)
  const pluginPatch = join(bundleDir, manifest.dsh.bundle.patch)
  assert.ok(existsSync(rootPatch), `the root patch ${rootPatch} must exist`)
  assert.ok(existsSync(pluginPatch), `the plugin patch ${pluginPatch} must exist`)
  assert.notEqual(rootPatch, pluginPatch, 'each package patches from its own file')
  // Same relative-path trap as the patch: both entries are `./index.js` under
  // their own package root. Compare where they resolve, not the strings.
  const rootEntry = join(root, rootManifest.exports['.'])
  const pluginEntry = join(bundleDir, manifest.exports['.'])
  assert.ok(existsSync(rootEntry), `the root entry ${rootEntry} must exist`)
  assert.ok(existsSync(pluginEntry), `the plugin entry ${pluginEntry} must exist`)
  assert.notEqual(rootEntry, pluginEntry, 'each package has its own entry, so installing both does not shadow one')

  // The CLI's library surface must still be reachable under its own subpath,
  // because the bundle entry and the library are not the same module.
  assert.equal(rootManifest.exports['./lib'], './src/index.js')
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
