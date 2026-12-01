// Adversarial fixtures: things a real plugin author would plausibly write.
// Each case states what the tool should say. Run manually while hunting bugs.

import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkBundle, findBundles } from '../src/doctor.js'
import { parseYaml } from '../src/yaml.js'

async function fixture(name, files) {
  const dir = await mkdtemp(join(tmpdir(), `adv-${name}-`))
  for (const [path, body] of Object.entries(files)) {
    const full = join(dir, path)
    await mkdir(join(full, '..'), { recursive: true })
    await writeFile(full, body)
  }
  return dir
}

const cases = []

// 1. A monorepo subpackage: the patch lives next to the package, not at the root.
cases.push({
  name: 'monorepo-subpackage',
  files: {
    'packages/my-plugin/package.json': JSON.stringify({
      name: 'my-plugin',
      version: '1.0.0',
      type: 'module',
      description: 'x',
      exports: { './locale/*.json': './locale/*.json', './icon': './icon.svg' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }),
    'packages/my-plugin/cordis.patch.yml': "- insert:\n    - id: my-plugin\n      name: 'my-plugin'\n",
    'packages/my-plugin/index.js': 'export function apply() {}\n',
    'packages/my-plugin/locale/en.json': JSON.stringify({ meta: { title: 'My', description: 'x' } }),
    'packages/my-plugin/icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  },
  want: 'a nested package is found and passes',
})

// 2. CJK title and description, which the docs say are supported.
cases.push({
  name: 'cjk-metadata',
  files: {
    'package.json': JSON.stringify({
      name: 'cjk-plugin',
      version: '1.0.0',
      type: 'module',
      description: '中文描述',
      exports: { './locale/*.json': './locale/*.json', './icon': './icon.svg' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }),
    'cordis.patch.yml': "- insert:\n    - id: cjk-plugin\n      name: 'cjk-plugin'\n",
    'index.js': 'export function apply() {}\n',
    'locale/en.json': JSON.stringify({ meta: { title: '插件', description: '中文描述在这里' } }),
    'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  },
  want: 'a CJK title is not treated as missing',
})

// 3. Two insert operations in one patch, which is legal.
cases.push({
  name: 'two-inserts',
  files: {
    'package.json': JSON.stringify({
      name: 'two',
      version: '1.0.0',
      type: 'module',
      description: 'x',
      exports: { './locale/*.json': './locale/*.json', './icon': './icon.svg' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }),
    'cordis.patch.yml': "- insert:\n    - id: a\n      name: 'a'\n- insert:\n    - id: b\n      name: 'b'\n",
    'index.js': 'export function apply() {}\n',
    'locale/en.json': JSON.stringify({ meta: { title: 'T', description: 'd' } }),
    'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  },
  want: 'two insert operations both read',
})

// 4. dsh.client but no dsh.bundle: the most common rejection reason in the wild.
cases.push({
  name: 'client-only',
  files: {
    'package.json': JSON.stringify({
      name: 'client-only',
      version: '1.0.0',
      type: 'module',
      dsh: { client: { platform: 'web', immediately: true } },
    }),
    'index.js': 'export function apply() {}\n',
  },
  want: 'a client-only package is reported as not a bundle, not as clean',
})

// 5. Empty description, which shows as a blank line in Plugin Manager.
cases.push({
  name: 'empty-description',
  files: {
    'package.json': JSON.stringify({
      name: 'empty-desc',
      version: '1.0.0',
      type: 'module',
      description: '',
      exports: { './locale/*.json': './locale/*.json', './icon': './icon.svg' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }),
    'cordis.patch.yml': "- insert:\n    - id: e\n      name: 'e'\n",
    'index.js': 'export function apply() {}\n',
    'locale/en.json': JSON.stringify({ meta: { title: 'T', description: '' } }),
    'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  },
  want: 'an empty meta.description is caught',
})

for (const c of cases) {
  const dir = await fixture(c.name, c.files)
  try {
    // Scan the way a user would: find bundles first, then check each one.
    const found = await findBundles(dir)
    if (found.length === 0) {
      process.stdout.write(`\n### ${c.name}\n  want: ${c.want}\n  NO BUNDLE FOUND (treated as not a bundle)\n`)
      continue
    }
    for (const bundle of found) {
      const r = await checkBundle(bundle.dir, { parseYaml })
      const errs = r.diagnostics.filter((d) => d.severity === 'error')
      const warns = r.diagnostics.filter((d) => d.severity === 'warn')
      const rel = bundle.dir.slice(dir.length + 1) || '.'
      process.stdout.write(
        `\n### ${c.name} @ ${rel}\n  want: ${c.want}\n  ok=${r.ok} errors=${errs.length} warnings=${warns.length}\n`,
      )
      for (const d of r.diagnostics) process.stdout.write(`    ${d.severity} ${d.rule}: ${d.message}\n`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
