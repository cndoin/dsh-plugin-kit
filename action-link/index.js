/**
 * GitHub Action entry point for the link checker.
 *
 * Kept separate from `action/` because the two answer different questions and
 * have different failure semantics: a bundle that fails validation is the
 * author's bug, while a dead link in a curated list is rot that the maintainer
 * did not cause. Sharing one action would force one exit-code policy on both.
 */

import { appendFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { checkMarkdownLinks } from '../src/links.js'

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

/**
 * Fetch with the provided token, so the run is rate limited as an authenticated
 * client rather than per-IP.
 */
function makeFetch(token) {
  return async (url) => {
    const headers = { accept: 'application/vnd.github+json', 'user-agent': 'dsh-service-check-action' }
    if (token) headers.authorization = `Bearer ${token}`
    const response = await fetch(url, { headers })
    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    return { status: response.status, body }
  }
}

async function run() {
  const rawPaths = getInput('path', 'README.md')
  const paths = rawPaths.split(',').map((p) => p.trim()).filter(Boolean)
  const limitText = getInput('limit').trim()
  const limit = limitText ? Number(limitText) : undefined
  const failOnDead = getInput('fail-on-dead', 'true').toLowerCase() === 'true'
  const fetchImpl = makeFetch(getInput('token'))

  if (limitText && (!Number.isInteger(limit) || limit < 1)) {
    annotation('error', `limit must be a positive integer, got "${limitText}"`)
    process.exitCode = 1
    return
  }

  let dead = 0
  let archived = 0
  let unknown = 0
  const rows = []

  for (const relative of paths) {
    const file = resolve(relative)
    let markdown
    try {
      markdown = await readFile(file, 'utf8')
    } catch (error) {
      annotation('error', `cannot read ${relative}: ${error?.message ?? error}`)
      process.exitCode = 1
      continue
    }

    const { results, summary } = await checkMarkdownLinks(markdown, { fetchImpl, limit })
    dead += summary.gone
    archived += summary.archived
    unknown += summary.unknown

    process.stdout.write(`${relative}: ${summary.found} link(s), ${summary.checked} checked\n`)

    for (const r of results) {
      const slug = `${r.owner}/${r.repo}`
      if (r.state === 'gone') {
        process.stdout.write(`  dead      ${slug}  HTTP ${r.status}\n`)
        annotation('error', `${slug} returns HTTP ${r.status}`, relative)
      } else if (r.state === 'archived') {
        process.stdout.write(`  archived  ${slug}\n`)
        annotation('warn', `${slug} is archived`, relative)
      } else if (r.state === 'unknown') {
        process.stdout.write(`  unknown   ${slug}  ${r.detail ?? ''}\n`)
        annotation('notice', `${slug} could not be checked: ${r.detail ?? 'unknown'} — not counted as broken`, relative)
      }
    }

    rows.push(
      `| \`${relative}\` | ${summary.found} | ${summary.ok} | ${summary.archived} | ${summary.gone} | ${summary.unknown} |`,
    )
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    const table =
      '| File | Links | OK | Archived | Dead | Unknown |\n| --- | --- | --- | --- | --- | --- |\n' +
      rows.join('\n') +
      '\n\nUnknown links are rate limits or transport failures. They are never counted as broken.\n'
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Link check\n\n${table}`, 'utf8')
  }

  setOutput('dead', dead)
  setOutput('archived', archived)
  setOutput('unknown', unknown)

  if (failOnDead && dead > 0) process.exitCode = 1
}

run().catch((error) => {
  annotation('error', `link check crashed: ${error?.message ?? error}`)
  process.exitCode = 1
})
