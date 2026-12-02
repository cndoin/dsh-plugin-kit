import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, cp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'

const root = join(dirname(import.meta.dirname), '')

/**
 * Pack the packages and import them from the extracted tarball.
 *
 * This is the coverage that was missing. `plugin/index.js` imports four modules
 * from `./vendor/`, and `vendor` was not in `files`, so the published package
 * threw ERR_MODULE_NOT_FOUND on import. Nothing caught it because every existing
 * test - and `doctor`, and a local `npm install` - reads the source tree, where
 * `vendor/` is right there. Only the packaged artifact is missing it.
 *
 * A directory install hides this too: npm makes a junction to the source tree.
 * The tarball is the only honest subject.
 */
async function packAndExtract(packageDir, name) {
  const work = await mkdtemp(join(tmpdir(), 'dsc-pack-'))
  const tarballs = join(work, 'tgz')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(tarballs, { recursive: true })

  execFileSync('npm', ['pack', '--pack-destination', tarballs], {
    cwd: packageDir,
    stdio: 'pipe',
    shell: process.platform === 'win32',
  })

  const { readdir } = await import('node:fs/promises')
  const [tgz] = (await readdir(tarballs)).filter((f) => f.endsWith('.tgz'))
  assert.ok(tgz, `npm pack produced no tarball for ${name}`)

  const installed = join(work, 'node_modules', name)
  await mkdir(installed, { recursive: true })
  execFileSync('tar', ['-xzf', join(tarballs, tgz), '-C', installed, '--strip-components=1'], { stdio: 'pipe' })

  return { work, installed }
}

test('the plugin tarball imports, not just the source tree', async () => {
  const { work, installed } = await packAndExtract(join(root, 'plugin'), 'dsh-service-check-plugin')
  try {
    // Import by absolute path so this does not depend on the outer node_modules.
    const entry = 'file:///' + join(installed, 'index.js').replace(/\\/g, '/')
    const mod = await import(entry)
    assert.ok(typeof mod.apply === 'function', 'the packed entry must export apply')
    assert.ok(Array.isArray(mod.inject), 'the packed entry must export inject')
    // Module-not-found is the specific failure this guards; any import error fails the test.
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('the plugin tarball contains every module its entry imports', async () => {
  const { work, installed } = await packAndExtract(join(root, 'plugin'), 'dsh-service-check-plugin')
  try {
    const entry = await readFile(join(installed, 'index.js'), 'utf8')
    const relative = [...entry.matchAll(/from\s+'(\.\/[^']+)'/g)].map((m) => m[1])
    assert.ok(relative.length > 0, 'the entry should import at least one relative module')
    const { existsSync } = await import('node:fs')
    for (const spec of relative) {
      const resolved = join(installed, spec)
      assert.ok(existsSync(resolved), `the packed package is missing ${spec} — it would throw ERR_MODULE_NOT_FOUND`)
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('the root tarball imports', async () => {
  const { work, installed } = await packAndExtract(root, 'dsh-service-check')
  try {
    const entry = 'file:///' + join(installed, 'index.js').replace(/\\/g, '/')
    const mod = await import(entry)
    assert.ok(typeof mod.apply === 'function')
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('every tarball publishes the files its manifest advertises', async () => {
  for (const [dir, name] of [
    [root, 'dsh-service-check'],
    [join(root, 'plugin'), 'dsh-service-check-plugin'],
  ]) {
    const { work, installed } = await packAndExtract(dir, name)
    try {
      const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'))
      const { existsSync } = await import('node:fs')
      // Every top-level `files` entry must be in the tarball. A missing one means
      // the manifest promises the registry something the registry will not get.
      for (const entry of manifest.files ?? []) {
        const base = entry.replace(/\/\*.*$/, '').replace(/\/$/, '')
        assert.ok(
          existsSync(join(installed, base)),
          `${name}: "files" lists ${entry} but the tarball has no ${base}`,
        )
      }
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  }
})
