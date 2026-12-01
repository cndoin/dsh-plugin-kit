import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * The root bundle and the standalone plugin must stay behaviourally identical.
 * They exist separately only so the checker can be installed with or without the
 * CLI, so a divergence is a bug in whichever one was edited last.
 */
test('the root package now declares the bundle it ships', async () => {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  // The exports map has to carry what a bundle loader and the locale machinery
  // ask for, or the package installs but cannot be mounted.
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.ok(pkg.exports['./locale/*.json'], 'the locale glob must be exported')
  assert.ok(pkg.files.includes('cordis.patch.yml'), 'cordis.patch.yml must be published')
  assert.ok(pkg.files.includes('icon.svg'))
  assert.ok(pkg.files.includes('locale'))
})

test('the root patch file inserts exactly the root entry', async () => {
  const raw = await readFile(join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(raw, /insert:/)
  assert.match(raw, /id: dsh-service-check/)
  const ids = raw.match(/id:\s*\S+/g) ?? []
  assert.equal(ids.length, 1, 'one insert, one row')
})

test('the root entry registers the same four tools as the standalone plugin', async () => {
  const rootEntry = await readFile(join(root, 'index.js'), 'utf8')
  const pluginEntry = await readFile(join(root, 'plugin', 'index.js'), 'utf8')
  const tools = ['dsh_plugin_check', 'dsh_service_lookup', 'dsh_inject_suggest', 'dsh_catalog_status']
  for (const tool of tools) {
    assert.ok(rootEntry.includes(`name: '${tool}'`), `root index.js does not register ${tool}`)
    assert.ok(pluginEntry.includes(`name: '${tool}'`), `plugin/index.js does not register ${tool}`)
  }
})

test('the root entry declares the tools Service it mounts on', async () => {
  const source = await readFile(join(root, 'index.js'), 'utf8')
  assert.match(source, /export const inject = \['tools'\]/)
})

test('the root entry awaits the async catalog loader', async () => {
  // loadCatalog resolves a promise; reading it synchronously yields an empty
  // object, and every tool then reports "no Services" instead of failing.
  const source = await readFile(join(root, 'index.js'), 'utf8')
  assert.match(source, /await loadCatalog\(\)/)
  assert.match(source, /export async function apply/)
})

test('the locale metadata the doctor asks for is present at the root', async () => {
  const locale = JSON.parse(await readFile(join(root, 'locale', 'en.json'), 'utf8'))
  assert.ok(locale.meta?.title, 'meta.title is required')
  assert.ok(locale.meta?.description, 'meta.description is required')
  // meta.detail is a path, not prose; the doctor rejects prose there.
  assert.equal(locale.meta.detail, undefined)
})
