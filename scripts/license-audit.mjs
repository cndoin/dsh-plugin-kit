/**
 * Tell apart two things a license scan usually conflates.
 *
 * A repository can fail the licence check in two different ways, and only one of
 * them is what "no license" normally means:
 *
 *   1. Nothing declares a licence anywhere. The default is all-rights-reserved,
 *      so nobody may legally reuse the code.
 *
 *   2. package.json declares a licence, but the repository ships no LICENSE
 *      file. GitHub's API reports `license: null` for this, so a scan reading
 *      only that field files it under "no license declared" — which is wrong
 *      about what the author intended and hides the real defect, which is that
 *      the declaration and the repository disagree.
 *
 * The second case was pointed out by the maintainer of a repository this scan
 * had flagged: the manifest had said BSD-3-Clause since the first commit, with
 * no LICENSE behind it.
 *
 * Usage:
 *   node scripts/license-audit.mjs <file-with-repo-links> [--limit N] [--json out.json]
 *
 * Needs a GitHub token in GITHUB_TOKEN for a useful rate limit.
 */

import { readFile } from 'node:fs/promises'
import { writeFile } from 'node:fs/promises'

const [, , target, ...rest] = process.argv
if (!target) {
  console.error('usage: node scripts/license-audit.mjs <file-with-repo-links> [--limit N] [--json out.json]')
  process.exit(2)
}

const limitIndex = rest.indexOf('--limit')
const limit = limitIndex >= 0 ? Number(rest[limitIndex + 1]) : Infinity
const jsonIndex = rest.indexOf('--json')
const jsonOut = jsonIndex >= 0 ? rest[jsonIndex + 1] : undefined

const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN
if (!token) {
  console.error('license-audit: set GITHUB_TOKEN; unauthenticated runs hit 60 requests an hour')
  process.exit(2)
}

const text = await readFile(target, 'utf8')
const repos = [...new Set([...text.matchAll(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/g)]
  .map((m) => `${m[1]}/${m[2]}`)
  .filter((slug) => !slug.startsWith('topics/') && !slug.includes('/blob/')))]
  .slice(0, limit === Infinity ? undefined : limit)

console.log(`unique repositories: ${repos.length}`)

async function api(path) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`https://api.github.com${path}`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'user-agent': 'dsh-service-check-license-audit',
      },
    })
    if (res.status === 403 || res.status === 429) {
      const reset = Number(res.headers.get('x-ratelimit-reset') ?? 0) * 1000
      const wait = Math.max(1000, reset - Date.now())
      if (wait > 60_000) return { error: rate_limited }
      await new Promise((r) => setTimeout(r, wait))
      continue
    }
    if (res.status === 404) return { gone: true }
    if (!res.ok) return { error: `HTTP ${res.status}` }
    return { data: await res.json() }
  }
  return { error: 'rate_limited' }
}

const results = { absent: [], mismatch: [], ok: [] }

for (const [index, slug] of repos.entries()) {
  const repo = await api(`/repos/${slug}`)
  if (repo.gone) continue
  if (repo.error) {
    console.error(`  ${slug}: ${repo.error}`)
    continue
  }
  const d = repo.data
  if (d.archived && !d.license) {
    // Archived is a separate finding; keep it out of the licence count.
  }

  // What the repository itself declares in its manifest.
  let manifestLicense
  const pkg = await api(`/repos/${slug}/contents/package.json`)
  if (pkg.data && pkg.data.content) {
    try {
      const manifest = JSON.parse(Buffer.from(pkg.data.content, 'base64').toString('utf8'))
      manifestLicense = typeof manifest.license === 'string' ? manifest.license : manifest.license?.type
    } catch {
      // A package.json we cannot parse says nothing about licensing.
    }
  }

  const shipped = d.license?.spdx_id ?? null
  const record = { slug, shipped, manifestLicense, archived: d.archived, stars: d.stargazers_count }

  if (!shipped && manifestLicense) results.mismatch.push(record)
  else if (!shipped && !manifestLicense) results.absent.push(record)
  else results.ok.push(record)

  if ((index + 1) % 25 === 0) console.log(`  ...${index + 1}/${repos.length}`)
}

const summarize = (rows, label) => {
  console.log(`\n${label}: ${rows.length}`)
  for (const r of rows.slice(0, 12)) {
    console.log(`  ${r.slug.padEnd(52)} ${r.manifestLicense ? `says ${r.manifestLicense}` : 'nothing anywhere'}`)
  }
  if (rows.length > 12) console.log(`  ... and ${rows.length - 12} more`)
}

console.log(`\nrepositories checked: ${results.ok.length + results.mismatch.length + results.absent.length}`)
summarize(results.ok, 'LICENSE shipped (fine)')
summarize(results.mismatch, 'manifest declares a licence, no LICENSE file')
summarize(results.absent, 'nothing declares a licence')

if (jsonOut) {
  await writeFile(jsonOut, JSON.stringify(results, null, 2) + '\n')
  console.log(`\nwrote ${jsonOut}`)
}
