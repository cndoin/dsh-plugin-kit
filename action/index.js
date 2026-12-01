/**
 * GitHub Action entry point.
 *
 * The action imports the same modules the CLI uses rather than shelling out to
 * it, so the report format and the exit-code policy stay in one place. There is
 * no build step: the repository ships the source the runner executes.
 */

import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checkBundle, findBundles } from '../src/doctor.js'
import { parseYaml } from '../src/yaml.js'

function getInput(name, fallback = '') {
  const value = process.env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`]
  return value === undefined || value === '' ? fallback : value
}

function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT
  if (file) appendFileSync(file, `${name}=${value}\n`, 'utf8')
  else process.stdout.write(`::set-output name=${name}::${value}\n`)
}

function annotation(severity, message, file) {
  const command = severity === 'error' ? 'error' : severity === 'warn' ? 'warning' : 'notice'
  const escaped = String(message).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
  process.stdout.write(`::${command} ${file ? `file=${file}` : ''}::${escaped}\n`)
}

async function run() {
  const target = resolve(getInput('path', '.'))
  const failOnWarning = getInput('fail-on-warning', 'false').toLowerCase() === 'true'
  const wantJson = getInput('json', 'false').toLowerCase() === 'true'

  const bundles = await findBundles(target)
  if (bundles.length === 0) {
    annotation('warn', `No DSH bundle found under ${target}. A bundle declares dsh.bundle.patch in package.json.`)
    setOutput('errors', 0)
    setOutput('warnings', 0)
    return
  }

  const results = []
  for (const bundle of bundles) results.push(await checkBundle(bundle.dir, { parseYaml }))

  let errors = 0
  let warnings = 0
  for (const result of results) {
    errors += result.summary.errors
    warnings += result.summary.warnings
    const label = result.name ?? result.dir
    process.stdout.write(`${label}\n`)
    if (result.diagnostics.length === 0) process.stdout.write('  no problems found\n')
    for (const item of result.diagnostics) {
      process.stdout.write(`  ${item.severity.padEnd(5)} ${item.rule}  ${item.message}\n`)
      annotation(item.severity === 'error' ? 'error' : item.severity === 'warn' ? 'warn' : 'info', `${label}: ${item.message}`, result.dir)
    }
    process.stdout.write('\n')
  }

  if (wantJson) process.stdout.write(`${JSON.stringify(results, null, 2)}\n`)

  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = results
      .map((r) => `| ${r.name ?? r.dir} | ${r.summary.errors} | ${r.summary.warnings} | ${r.ok ? 'pass' : 'fail'} |`)
      .join('\n')
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## DSH plugin doctor\n\n| Bundle | Errors | Warnings | Result |\n| --- | --- | --- | --- |\n${rows}\n\n` +
        `Checked ${bundles.length} bundle(s) under \`${target}\`.\n`,
      'utf8',
    )
  }

  setOutput('errors', errors)
  setOutput('warnings', warnings)
  if (errors > 0 || (failOnWarning && warnings > 0)) process.exitCode = 1
}

run().catch((error) => {
  annotation('error', `dsh-service-check action crashed: ${error?.message ?? error}`)
  process.exitCode = 1
})
