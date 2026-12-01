/**
 * Copy the CLI sources into the bundle so `plugin/` is self-contained.
 *
 * A DSH bundle is installed as a package on its own, so it cannot import
 * outside its own directory. Duplicating `src/` would normally invite drift,
 * so a test asserts that every vendored file is byte-identical to its source.
 * Run this after changing anything under `src/`.
 */

import { mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const from = join(root, 'src')
const to = join(root, 'plugin', 'vendor')

async function copyTree(source, target) {
  await mkdir(target, { recursive: true })
  const entries = await readdir(source, { withFileTypes: true })
  for (const entry of entries) {
    const s = join(source, entry.name)
    const t = join(target, entry.name)
    if (entry.isDirectory()) {
      await copyTree(s, t)
    } else if (entry.name.endsWith('.js') || entry.name.endsWith('.json')) {
      await writeFile(t, await readFile(s, 'utf8'), 'utf8')
    }
  }
}

await rm(to, { recursive: true, force: true })
await copyTree(from, to)
process.stdout.write(`synced src/ -> plugin/vendor/\n`)
