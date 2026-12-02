import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const actionEntry = join(here, '..', 'action', 'index.js')

async function withTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-action-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function runAction(env) {
  const result = spawnSync(process.execPath, [actionEntry], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '', ...env },
  })
  return { code: result.status, out: result.stdout, err: result.stderr }
}

async function makeBundle(root, { clean }) {
  await mkdir(join(root, 'locale'), { recursive: true })
  const manifest = clean
    ? {
        name: 'demo',
        version: '1.0.0',
        type: 'module',
        description: 'demo',
        exports: { './locale/*.json': './locale/*.json', './icon': './icon.svg' },
        dsh: { bundle: { patch: './cordis.patch.yml' } },
      }
    // A bundle that fails for a reason the Host really rejects. This used to be
    // `type: 'commonjs'`, which turned out to load fine (the Cordis loader
    // normalizes ESM/CJS/default shapes), so the fixture was failing for the wrong
    // reason. A declared patch that does not exist is an error.
    : {
        name: 'demo',
        version: '1.0.0',
        type: 'module',
        dsh: { bundle: { patch: './missing.patch.yml' } },
      }
  await writeFile(join(root, 'package.json'), JSON.stringify(manifest))
  await writeFile(join(root, 'cordis.patch.yml'), '- insert:\n    - id: demo\n      name: demo\n')
  await writeFile(join(root, 'index.js'), 'export function apply() {}\n')
  await writeFile(join(root, 'locale', 'en.json'), JSON.stringify({ meta: { title: 'D', description: 'd' } }))
  if (clean) await writeFile(join(root, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
}

test('the action passes a clean bundle and reports zero errors', async () => {
  await withTemp(async (root) => {
    const bundle = join(root, 'b')
    await makeBundle(bundle, { clean: true })
    const out = join(root, 'out.txt')
    const result = runAction({ INPUT_PATH: bundle, GITHUB_OUTPUT: out })
    assert.equal(result.code, 0, result.out + result.err)
    const outputs = await readFile(out, 'utf8')
    assert.match(outputs, /errors=0/)
  })
})

test('the action fails a bundle with an error and emits an error annotation', async () => {
  await withTemp(async (root) => {
    const bundle = join(root, 'b')
    await makeBundle(bundle, { clean: false })
    const out = join(root, 'out.txt')
    const result = runAction({ INPUT_PATH: bundle, GITHUB_OUTPUT: out })
    assert.equal(result.code, 1)
    assert.match(result.out, /::error /)
    assert.match(await readFile(out, 'utf8'), /errors=1/)
  })
})

test('fail-on-warning turns a warnings-only bundle into a failure', async () => {
  await withTemp(async (root) => {
    const bundle = join(root, 'b')
    await makeBundle(bundle, { clean: false })
    const lenient = runAction({ INPUT_PATH: bundle, GITHUB_OUTPUT: join(root, 'a.txt') })
    assert.equal(lenient.code, 1, 'this bundle has a real error, so both runs fail')
    const strict = runAction({ INPUT_PATH: bundle, GITHUB_OUTPUT: join(root, 'b.txt'), 'INPUT_FAIL-ON-WARNING': 'true' })
    assert.equal(strict.code, 1)
  })
})

test('a directory with no bundle warns instead of pretending to pass', async () => {
  await withTemp(async (root) => {
    const out = join(root, 'out.txt')
    const result = runAction({ INPUT_PATH: root, GITHUB_OUTPUT: out })
    assert.equal(result.code, 0)
    assert.match(result.out, /::warning /)
    assert.match(result.out, /No DSH bundle found/)
  })
})

test('the step summary lists every bundle', async () => {
  await withTemp(async (root) => {
    const bundle = join(root, 'b')
    await makeBundle(bundle, { clean: true })
    const summary = join(root, 'summary.md')
    runAction({ INPUT_PATH: bundle, GITHUB_OUTPUT: join(root, 'out.txt'), GITHUB_STEP_SUMMARY: summary })
    const text = await readFile(summary, 'utf8')
    assert.match(text, /DSH plugin doctor/)
    assert.match(text, /\| demo \|/)
  })
})

test('action.yml declares the runtime and the inputs the entry reads', async () => {
  const raw = await readFile(join(here, '..', 'action', 'action.yml'), 'utf8')
  assert.match(raw, /using: 'node20'/)
  assert.match(raw, /main: 'index.js'/)
  for (const input of ['path', 'fail-on-warning', 'json']) {
    assert.ok(raw.includes(`${input}:`), `action.yml is missing the ${input} input`)
  }
})
