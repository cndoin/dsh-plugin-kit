import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { checkBundle } from '../src/doctor.js'
import { parseYaml } from '../src/yaml.js'

/**
 * Three things the DSH patch language allows that this check rejected.
 *
 * Every one of them came from running `doctor` against a real plugin, not from
 * reading the docs:
 *
 *   dsh-pi-tui (25 stars)          dsh.bundle.patch as a six-file array
 *   dsh-pi-tui                     !!js expressions inside the patch
 *   dsh-pi-tui                     { id, disabled } override entries
 *   dsh-claude-desktop-theme (48)  a client entry that is built output
 *
 * The authoritative statements:
 *   - profile.ts `bundlePatchFiles`: "one file, or an ordered list of files"
 *   - profile.ts PROFILE_PATCH_TEMPLATE: "`!!js` expressions allowed"
 *   - plugin-manager/src/patch.ts: `document.add({ id, disabled: !enabled })`
 */

async function fixture(manifest, files = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-patchlab-'))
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

const rules = (report) => report.diagnostics.map((d) => d.rule)
const entry = { 'index.js': 'export const inject = []\nexport function apply() {}\n' }

test('a patch array is valid, not a missing declaration', async () => {
  const dir = await fixture(
    { ...base, dsh: { bundle: { patch: ['./a.yml', './b.yml'] } }, files: ['index.js', 'a.yml', 'b.yml'] },
    {
      ...entry,
      'a.yml': "- insert:\n    - id: fixture\n      name: 'fixture'\n",
      'b.yml': "- insert:\n    - id: extra\n      name: 'fixture'\n",
    },
  )
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(!rules(report).includes('bundle/patch'), 'a list of patch files is a valid declaration')
    assert.ok(!rules(report).includes('bundle/patch-missing'))
    assert.ok(rules(report).includes('bundle/patch-layers'), `expected an info note, got ${rules(report)}`)
    const note = report.diagnostics.find((d) => d.rule === 'bundle/patch-layers')
    assert.equal(note.severity, 'info')
    assert.match(note.message, /2 patch files/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a malformed patch declaration is still an error, and says which', async () => {
  for (const patch of [42, [], ['ok.yml', 7]]) {
    const dir = await fixture({ ...base, dsh: { bundle: { patch } } }, entry)
    try {
      const report = await checkBundle(dir, { parseYaml })
      const issue = report.diagnostics.find((d) => d.rule === 'bundle/patch')
      assert.ok(issue, `patch ${JSON.stringify(patch)} should be reported`)
      assert.equal(issue.severity, 'error')
      assert.equal(report.ok, false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

test('!!js in a patch parses instead of failing the file', async () => {
  const dir = await fixture(base, {
    ...entry,
    'cordis.patch.yml': "- insert:\n    - id: fixture\n      name: 'fixture'\n      disabled: !!js ctx.get('x') !== undefined\n",
  })
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(!rules(report).includes('bundle/patch-syntax'), `!!js must not be a syntax error, got ${rules(report)}`)
    assert.equal(report.ok, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an id-and-overrides entry is valid, not a malformed operation', async () => {
  // The Host writes exactly this shape when a plugin is toggled off.
  const dir = await fixture(base, {
    ...entry,
    'cordis.patch.yml':
      "- insert:\n    - id: fixture\n      name: 'fixture'\n- id: fixture\n  disabled: true\n",
  })
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(!rules(report).includes('bundle/patch-operation'), `override form must be valid, got ${rules(report)}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an operation with neither insert nor id is still reported', async () => {
  const dir = await fixture(base, {
    ...entry,
    'cordis.patch.yml': "- insert:\n    - id: fixture\n      name: 'fixture'\n- disabled: true\n",
  })
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(rules(report).includes('bundle/patch-operation'), `expected the malformed entry to be flagged`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a client entry that is built output is info, not an error', async () => {
  const dir = await fixture(
    {
      ...base,
      exports: { '.': './lib/index.js', './client': './lib/client.js' },
      main: './lib/index.js',
      dsh: {
        bundle: { patch: './cordis.patch.yml' },
        client: { platform: 'web', inject: ['@deepseek-ai/dsh-client-ui-theme'] },
      },
    },
    { 'cordis.patch.yml': "- insert:\n    - id: fixture\n      name: 'fixture'\n" },
  )
  try {
    const report = await checkBundle(dir, { parseYaml })
    assert.ok(!rules(report).includes('client/file'), 'built client output must not be an error')
    assert.ok(rules(report).includes('client/file-built'), `expected client/file-built, got ${rules(report)}`)
    assert.equal(report.ok, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
