import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Documentation that states a number goes stale silently.
 *
 * Two rounds of new rules pushed the real count to 40 while docs still said 38,
 * and README did not list the new rules at all — the two rules that catch a tool
 * which throws at load were undocumented in the document a plugin author reads
 * first. Nothing failed, because nothing compared the two.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (...parts) => readFileSync(join(root, ...parts), 'utf8')

/** Every rule id the checker can emit, read from the sources that emit them. */
function rulesInCode() {
  const ids = new Set()
  for (const file of ['doctor.js', 'services.js']) {
    const source = read('src', file)
    for (const match of source.matchAll(/'([a-z]+\/[a-z-]+)'/g)) ids.add(match[1])
  }
  return [...ids].sort()
}

test('every rule the checker emits is named in the README', () => {
  const readme = read('README.md')
  const missing = rulesInCode().filter((rule) => !readme.includes(rule))
  assert.deepEqual(missing, [], `README does not mention: ${missing.join(', ')}`)
})

test('documented rule counts match the code', () => {
  const count = rulesInCode().length
  for (const file of ['README.md', join('docs', 'PROMOTION.md')]) {
    const text = read(file)
    for (const match of text.matchAll(/(\d+) rules/g)) {
      assert.equal(
        Number(match[1]),
        count,
        `${file} claims ${match[1]} rules, the code emits ${count}`,
      )
    }
  }
})

test('the rule-name table covers every prefix in use', () => {
  const readme = read('README.md')
  const prefixes = new Set(rulesInCode().map((rule) => rule.split('/')[0]))
  const missing = [...prefixes].filter((prefix) => !readme.includes(`\`${prefix}/`))
  assert.deepEqual(missing, [], `README rule table has no row for: ${missing.join(', ')}`)
})

test('the install spec pins the current version', async () => {
  // README told readers to install #v0.15.5 while package.json was at 0.19.2 —
  // 30 commits and all three load-time fixes behind. A user following the
  // documented command got a tool that could not register its own tools.
  const pkg = JSON.parse(read('package.json'))
  const readme = read('README.md')
  const pins = [...readme.matchAll(/dsh-service-check#(v[\d.]+)/g)].map((m) => m[1])
  assert.ok(pins.length > 0, 'README must show a pinned install spec')
  for (const pin of pins) {
    assert.equal(pin, `v${pkg.version}`, `README pins ${pin}, package.json is ${pkg.version}`)
  }
})

test('the README states the npx-from-git form, which needs no install', () => {
  // The first thing a reader tries. It worked all along (npm resolves a git spec)
  // but the README did not say so, and instead opened with a caveat about npx not
  // working - which was only true of the bare registry form.
  const readme = read('README.md').replace(/\r\n/g, '\n')
  assert.match(readme, /npx github:cndoin\/dsh-service-check/, 'the no-install form must be documented')

  const start = readme.indexOf('## Install')
  const end = readme.indexOf('## Commands')
  assert.ok(start !== -1 && end > start, 'README must have an Install section before Commands')
  const install = readme.slice(start, end)

  // The caveat must be scoped to the bare form, not to npx as a whole.
  // Wrapped prose means the phrase spans a newline.
  assert.match(install, /bare `npx dsh-service-check` will not\s+work/)
  assert.ok(
    install.indexOf('npx github:') < install.search(/bare `npx dsh-service-check`/),
    'the working form should come before the caveat about the one that does not',
  )
})

test('no section claims npx does not work at all', () => {
  // The old wording said "npx dsh-service-check will not work", full stop, while
  // `npx github:cndoin/dsh-service-check` runs from an empty directory. A reader
  // who stopped at that sentence never tried the form that works.
  const readme = read('README.md').replace(/\r\n/g, '\n')
  const offending = [/`npx dsh-service-check` will not work —\s*\n\s*the name/]
  for (const pattern of offending) {
    assert.ok(!pattern.test(readme), `README overstates the npx limitation: ${pattern}`)
  }
  // Whatever the wording, the working form must appear somewhere.
  assert.match(readme, /npx github:cndoin\/dsh-service-check/)
})
