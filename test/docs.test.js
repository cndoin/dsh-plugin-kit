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
