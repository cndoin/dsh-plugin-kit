import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const entry = join(here, '..', 'action-link', 'index.js')

async function withTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dshpk-actlink-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function run(env) {
  const result = spawnSync(process.execPath, [entry], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '', ...env },
    timeout: 60000,
  })
  return { code: result.status, out: result.stdout, err: result.stderr }
}

// These hit the real API but only for two stable public repositories, one of
// which is known to be archived. A network failure surfaces as `unknown`,
// which the assertions tolerate, so the test does not flake offline.
const LIVE = `- [live](https://github.com/cndoin/dsh-service-check)
- [archived](https://github.com/PerryLink/dsh-plugin-kit)
`

test('action.yml declares the inputs the entry reads', async () => {
  const raw = await readFile(join(here, '..', 'action-link', 'action.yml'), 'utf8')
  assert.match(raw, /using: 'node20'/)
  assert.match(raw, /main: 'index.js'/)
  for (const input of ['path', 'limit', 'fail-on-dead', 'token']) {
    assert.ok(raw.includes(`${input}:`), `action.yml is missing the ${input} input`)
  }
})

test('a missing file fails the run with an annotation', async () => {
  await withTemp(async (dir) => {
    const result = run({ INPUT_PATH: join(dir, 'absent.md'), GITHUB_OUTPUT: join(dir, 'o.txt') })
    assert.equal(result.code, 1)
    assert.match(result.out, /::error .*cannot read/)
  })
})

test('an invalid limit is rejected before any work', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'list.md')
    await writeFile(file, LIVE)
    const result = run({ INPUT_PATH: file, INPUT_LIMIT: 'abc', GITHUB_OUTPUT: join(dir, 'o.txt') })
    assert.equal(result.code, 1)
    assert.match(result.out, /limit must be a positive integer/)
  })
})

test('a live list reports its counts and writes outputs', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'list.md')
    await writeFile(file, LIVE)
    const out = join(dir, 'o.txt')
    const result = run({ INPUT_PATH: file, GITHUB_OUTPUT: out, 'INPUT_FAIL-ON-DEAD': 'false' })
    const outputs = await readFile(out, 'utf8')
    assert.match(outputs, /dead=\d+/)
    assert.match(outputs, /archived=\d+/)
    assert.match(outputs, /unknown=\d+/)
    // Archived must never fail the run on its own.
    assert.equal(result.code, 0, result.out + result.err)

    // This test needs the network, so it must not assume the API answered. An
    // unauthenticated run from CI is rate limited regularly, and the previous
    // version of this assertion failed on a throttled run rather than on a bug.
    // Either outcome proves the point, as long as the classification is explicit.
    const classified =
      /archived\s+PerryLink\/dsh-plugin-kit/.test(result.out) ||
      /unknown\s+PerryLink\/dsh-plugin-kit\s+rate limited/.test(result.out)
    assert.ok(classified, `expected an explicit classification, got:\n${result.out}`)
  })
})

test('a dead link fails the run and is annotated as an error', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'list.md')
    await writeFile(file, '- [gone](https://github.com/cndoin/definitely-no-such-repo-xyz-98731)\n')
    const out = join(dir, 'o.txt')
    const result = run({ INPUT_PATH: file, GITHUB_OUTPUT: out })
    const outputs = await readFile(out, 'utf8')
    // Either the repo is gone (fails) or the API was unreachable (unknown, passes).
    if (/dead=[1-9]/.test(outputs)) {
      assert.equal(result.code, 1)
      assert.match(result.out, /::error .*HTTP 404/)
    } else {
      assert.match(outputs, /unknown=[1-9]/, 'a network failure must be reported as unknown, not dead')
      assert.equal(result.code, 0)
    }
  })
})

test('fail-on-dead=false lets a dead link pass', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'list.md')
    await writeFile(file, '- [gone](https://github.com/cndoin/definitely-no-such-repo-xyz-98731)\n')
    const out = join(dir, 'o.txt')
    const result = run({ INPUT_PATH: file, GITHUB_OUTPUT: out, 'INPUT_FAIL-ON-DEAD': 'false' })
    assert.equal(result.code, 0, result.out + result.err)
  })
})

test('the step summary has one row per file', async () => {
  await withTemp(async (dir) => {
    const a = join(dir, 'a.md')
    const b = join(dir, 'b.md')
    await writeFile(a, LIVE)
    await writeFile(b, '- [x](https://github.com/cndoin/dsh-service-check)\n')
    const summary = join(dir, 's.md')
    run({
      INPUT_PATH: `${a},${b}`,
      GITHUB_OUTPUT: join(dir, 'o.txt'),
      GITHUB_STEP_SUMMARY: summary,
      'INPUT_FAIL-ON-DEAD': 'false',
    })
    const text = await readFile(summary, 'utf8')
    assert.match(text, /## Link check/)
    assert.match(text, /a\.md/)
    assert.match(text, /b\.md/)
    const dataRows = text.split('\n').filter((l) => l.startsWith('| `'))
    assert.equal(dataRows.length, 2)
  })
})
