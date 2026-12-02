#!/usr/bin/env node
/**
 * Audit a list of repositories with `doctor --remote`.
 *
 * Two uses:
 *   - measure the tool against real code, which is how every false positive in
 *     this project was found;
 *   - answer, for a catalogue listing, which entries are actually installable.
 *
 * Input is a file of `<url>` or `<url>\t<label>` lines. Output is a summary plus a
 * JSON file, so a run can be re-read without cloning anything again.
 *
 *   node scripts/audit.mjs sample.tsv
 *   node scripts/audit.mjs sample.tsv --json out.json --concurrency 8
 *
 * Requires `git` on PATH. Each entry costs one shallow clone; a large list is slow
 * and the concurrency is bounded for that reason.
 */

import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { readFileSync } from 'node:fs'

const run = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))
const bin = join(here, '..', 'bin', 'dsh-service-check.js')

function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg.startsWith('--')) {
      const key = arg.slice(2)
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next
        i += 1
      } else {
        flags[key] = true
      }
    } else {
      positional.push(arg)
    }
  }
  return { positional, flags }
}

const { positional, flags } = parseArgs(process.argv.slice(2))
if (positional.length === 0 || flags.help) {
  process.stderr.write(
    'usage: audit.mjs <list> [--json out.json] [--concurrency 6] [--timeout 240000]\n' +
      '  <list> is one URL per line, optionally followed by a tab and a label.\n',
  )
  process.exit(2)
}

const listPath = resolve(positional[0])
const entries = readFileSync(listPath, 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#'))
  .map((line) => {
    const [url, label] = line.split('\t')
    return { url: url.trim(), label: (label ?? url).trim() }
  })

if (entries.length === 0) {
  process.stderr.write(`${listPath}: no entries\n`)
  process.exit(2)
}

const concurrency = Math.max(1, Math.min(Number(flags.concurrency ?? 6), 16))
const timeout = Number(flags.timeout ?? 240_000)

const results = new Array(entries.length)
let cursor = 0
let done = 0

async function worker() {
  while (cursor < entries.length) {
    const i = cursor++
    const entry = entries[i]
    const started = Date.now()
    let stdout = ''
    let stderr = ''
    let code = 0
    try {
      const out = await run(process.execPath, [bin, 'doctor', '--remote', entry.url], {
        timeout,
        maxBuffer: 8 * 1024 * 1024,
      })
      stdout = out.stdout
      stderr = out.stderr
    } catch (error) {
      code = typeof error.code === 'number' ? error.code : 1
      stdout = error.stdout ?? ''
      stderr = error.stderr ?? ''
      if (error.killed) stderr = 'TIMEOUT'
    }
    results[i] = {
      label: entry.label,
      url: entry.url,
      code,
      seconds: Math.round((Date.now() - started) / 100) / 10,
      errors: [...stdout.matchAll(/✖\s+([a-z]+\/[a-z-]+)/g)].map((m) => m[1]),
      warnings: [...stdout.matchAll(/⚠\s+([a-z]+\/[a-z-]+)/g)].map((m) => m[1]),
      crashed: /TypeError|ReferenceError|RangeError|is not defined/.test(stdout + stderr),
      cloneFailed: /could not clone/.test(stderr),
      notBundle: /is not a package at all|has no package\.json/.test(stderr),
    }
    done += 1
    if (flags.quiet !== true) process.stderr.write(done % 10 === 0 ? `${done}` : '.')
  }
}

await Promise.all(Array.from({ length: concurrency }, worker))
if (flags.quiet !== true) process.stderr.write('\n')

const withErrors = results.filter((r) => r.errors.length > 0)
const tally = {}
for (const r of withErrors) for (const e of r.errors) tally[e] = (tally[e] ?? 0) + 1

process.stdout.write(`checked        ${results.length}\n`)
process.stdout.write(`no errors      ${results.length - withErrors.length}\n`)
process.stdout.write(`with errors    ${withErrors.length}\n`)
process.stdout.write(`crashed        ${results.filter((r) => r.crashed).length}\n`)
process.stdout.write(`clone failed   ${results.filter((r) => r.cloneFailed).length}\n`)
process.stdout.write(`not a bundle   ${results.filter((r) => r.notBundle).length}\n`)

if (Object.keys(tally).length > 0) {
  process.stdout.write('\nerror rules:\n')
  for (const [rule, n] of Object.entries(tally).sort((a, b) => b[1] - a[1])) {
    process.stdout.write(`  ${rule.padEnd(28)} ${n}\n`)
  }
  process.stdout.write('\nentries with errors:\n')
  for (const r of withErrors) {
    process.stdout.write(`  ${r.label.padEnd(46)} ${r.errors.join(', ')}\n`)
  }
}

if (typeof flags.json === 'string') {
  const out = resolve(flags.json)
  writeFileSync(out, `${JSON.stringify(results, null, 1)}\n`)
  process.stdout.write(`\nwrote ${out}\n`)
}

// A crash is a bug in this tool, not a finding. Exit 3 so a caller can tell the
// difference from "found problems" (1) and "ran fine" (0).
process.exit(results.some((r) => r.crashed) ? 3 : withErrors.length > 0 ? 1 : 0)
