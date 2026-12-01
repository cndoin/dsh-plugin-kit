import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectDshVersion, compareCatalog, compareVersions, parseVersion } from '../src/version.js'
import { loadCatalog } from '../src/services.js'

async function withTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dshpk-ver-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('parses a release version', () => {
  assert.deepEqual(parseVersion('0.2.1'), { major: 0, minor: 2, patch: 1, prerelease: [] })
})

test('parses a prerelease version', () => {
  assert.deepEqual(parseVersion('0.2.1-rc.5'), { major: 0, minor: 2, patch: 1, prerelease: ['rc', '5'] })
})

test('a release outranks its own prerelease', () => {
  assert.ok(compareVersions('0.2.1', '0.2.1-rc.5') > 0)
  assert.ok(compareVersions('0.2.1-rc.5', '0.2.1') < 0)
})

test('prerelease numbers compare numerically, not lexically', () => {
  assert.ok(compareVersions('0.2.1-rc.10', '0.2.1-rc.9') > 0, 'rc.10 must beat rc.9')
})

test('minor and patch bump ordering', () => {
  assert.ok(compareVersions('0.3.0', '0.2.9') > 0)
  assert.ok(compareVersions('1.0.0', '0.99.99') > 0)
  assert.equal(compareVersions('0.2.1', '0.2.1'), 0)
})

test('an unparseable version compares as equal rather than throwing', () => {
  assert.equal(compareVersions('not-a-version', '0.2.1'), 0)
  assert.equal(parseVersion(''), null)
})

test('detectDshVersion reads DSH_INSTALL_DIR first', async () => {
  await withTemp(async (root) => {
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'dsh', version: '0.9.9' }))
    const found = await detectDshVersion({ DSH_INSTALL_DIR: root })
    assert.equal(found.version, '0.9.9')
    assert.match(found.source, /DSH_INSTALL_DIR/)
  })
})

test('detectDshVersion falls back to a sibling package in the profile', async () => {
  await withTemp(async (root) => {
    const scope = join(root, 'node_modules', '@deepseek-ai', 'dsh-brand')
    await mkdir(scope, { recursive: true })
    await writeFile(join(scope, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-brand', version: '0.2.1-rc.5' }))
    const found = await detectDshVersion({ DSH_PROFILE_DIR: root })
    assert.equal(found.version, '0.2.1-rc.5')
    assert.match(found.source, /dsh-brand/)
  })
})

test('detectDshVersion reports unknown rather than guessing', async () => {
  const found = await detectDshVersion({})
  assert.equal(found.version, null)
  assert.equal(found.source, null)
})

test('an unknown installed version yields the unknown state, not stale', async () => {
  const verdict = compareCatalog(null, '0.2.1-rc.5')
  assert.equal(verdict.state, 'unknown')
  assert.match(verdict.message, /could not determine/)
})

test('a matching version yields current', () => {
  const verdict = compareCatalog('0.2.1-rc.5', '0.2.1-rc.5')
  assert.equal(verdict.state, 'current')
})

test('a newer install yields stale and says why it matters', () => {
  const verdict = compareCatalog('0.3.0', '0.2.1-rc.5')
  assert.equal(verdict.state, 'stale')
  assert.match(verdict.message, /may exist in your release/)
})

test('an older install yields stale in the other direction', () => {
  const verdict = compareCatalog('0.1.0', '0.2.1-rc.5')
  assert.equal(verdict.state, 'stale')
  assert.match(verdict.message, /may not exist in your release/)
})

test('the shipped catalog records the release it came from', async () => {
  const catalog = await loadCatalog()
  assert.match(catalog.dshVersion, /^\d+\.\d+\.\d+/)
})
