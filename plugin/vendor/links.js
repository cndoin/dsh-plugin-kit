/**
 * Check the repository links in a curated markdown list.
 *
 * This started as a throwaway script: five awesome-lists had entries pointing at
 * repositories that had been deleted or archived, and nothing was re-checking
 * the entries already in them. Dead links are invisible to the maintainer and
 * expensive for the reader, and the check is mechanical.
 *
 * The rule for classifying an entry is the HTTP status, not a heuristic:
 *
 * - 404 or 451 means the repository is gone or blocked; the link is dead.
 * - A repository that resolves but is archived is still reachable, so it is
 *   reported separately rather than as a failure.
 *
 * Anything else (rate limiting, network errors, private repositories) is
 * unknown, and unknown is never reported as broken.
 */

const USER_AGENT = 'dsh-service-check link checker'

/** Extract unique owner/repo pairs from markdown, ignoring non-repository URLs. */
export function extractRepoLinks(markdown) {
  const links = new Set()
  const pattern = /https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/g
  const skipOwners = new Set(['topics', 'sponsors', 'features', 'orgs', 'apps', 'marketplace', 'collections'])
  for (const match of markdown.matchAll(pattern)) {
    const [, owner, repo] = match
    if (skipOwners.has(owner.toLowerCase())) continue
    if (repo.endsWith('.git')) continue
    links.add(`${owner}/${repo}`)
  }
  return [...links].sort()
}

/**
 * @typedef {{owner: string, repo: string, state: 'ok'|'archived'|'gone'|'unknown', status: number|null, detail?: string}} LinkResult
 */

/**
 * Query one repository.
 *
 * @param {string} slug `owner/repo`
 * @param {(url: string) => Promise<{status: number, body: any}>} fetchImpl
 * @returns {Promise<LinkResult>}
 */
export async function checkRepo(slug, fetchImpl = defaultFetch) {
  const [owner, repo] = slug.split('/')
  const url = `https://api.github.com/repos/${owner}/${repo}`
  let response
  try {
    response = await fetchImpl(url)
  } catch (error) {
    // A thrown fetch is a transport problem, not evidence about the repository.
    return { owner, repo, state: 'unknown', status: null, detail: error?.message ?? String(error) }
  }

  const { status, body } = response
  if (status === 404) return { owner, repo, state: 'gone', status }
  if (status === 451) return { owner, repo, state: 'gone', status, detail: 'unavailable for legal reasons' }
  if (status === 403 || status === 429) {
    return { owner, repo, state: 'unknown', status, detail: 'rate limited' }
  }
  if (status >= 200 && status < 300 && body && typeof body === 'object') {
    // A redirect to a different repository means the entry names a slug that is
    // no longer canonical, which is worth reporting but is not a dead link.
    const full = `${body.owner?.login ?? owner}/${body.name ?? repo}`
    if (full.toLowerCase() !== slug.toLowerCase()) {
      return { owner, repo, state: 'ok', status, detail: `redirects to ${full}` }
    }
    if (body.archived) return { owner, repo, state: 'archived', status }
    return { owner, repo, state: 'ok', status }
  }
  return { owner, repo, state: 'unknown', status, detail: `unexpected status ${status}` }
}

async function defaultFetch(url, init) {
  const response = await fetch(url, init)
  let body = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  return { status: response.status, body }
}

/**
 * Check every repository link in a markdown document.
 *
 * @param {string} markdown
 * @param {{fetchImpl?: Function, concurrency?: number, limit?: number, onProgress?: Function}} options
 * @returns {Promise<{checked: number, results: LinkResult[], summary: object}>}
 */
export async function checkMarkdownLinks(markdown, options = {}) {
  const fetchImpl = options.fetchImpl ?? defaultFetch
  const concurrency = Math.max(1, options.concurrency ?? 8)
  const all = extractRepoLinks(markdown)
  const targets = options.limit ? all.slice(0, options.limit) : all

  const results = []
  let cursor = 0
  let done = 0
  async function worker() {
    while (cursor < targets.length) {
      const index = cursor
      cursor += 1
      const result = await checkRepo(targets[index], fetchImpl)
      results[index] = result
      done += 1
      options.onProgress?.(done, targets.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker))

  const summary = {
    checked: results.length,
    found: all.length,
    ok: results.filter((r) => r.state === 'ok').length,
    archived: results.filter((r) => r.state === 'archived').length,
    gone: results.filter((r) => r.state === 'gone').length,
    unknown: results.filter((r) => r.state === 'unknown').length,
  }
  return { checked: results.length, results, summary }
}

/**
 * Produce the lines a maintainer can paste back, keyed by state.
 *
 * @param {LinkResult[]} results
 * @param {(entry: LinkResult) => string} annotate
 */
export function suggestAnnotations(results, annotate = (e) => `（已归档）`) {
  const suggestions = []
  for (const entry of results) {
    if (entry.state === 'archived') {
      suggestions.push({ slug: `${entry.owner}/${entry.repo}`, note: annotate(entry) })
    } else if (entry.state === 'gone') {
      suggestions.push({ slug: `${entry.owner}/${entry.repo}`, note: '（仓库已删除，链接失效）' })
    }
  }
  return suggestions
}

/**
 * Rewrite a markdown document so the affected entries carry their status inline.
 *
 * This is the step every maintainer did by hand after reading the report: open the
 * file, find the line, append a note. It is mechanical, so it belongs here.
 *
 * The rules that matter are about not damaging the list:
 *
 * - Only the line that holds the link is touched. Nothing is inserted above or
 *   below it, so list structure, indentation and surrounding prose survive.
 * - An entry that already carries the note is left alone, which makes the
 *   operation idempotent and lets it run on every push.
 * - An archived repository can revive, so a stale note is removed rather than
 *   accumulated. A dead link cannot revive, so its note stays.
 * - The note goes before a trailing sentence period when there is one, because
 *   `Foo （已归档） .` is wrong in Chinese and awkward in English.
 *
 * @param {string} markdown
 * @param {import('./links.js').LinkResult[]} results
 * @param {{archived?: string, gone?: string}} notes
 * @returns {{text: string, changed: Array<{slug: string, action: 'added'|'removed'}>}}
 */
export function applyLinkAnnotations(markdown, results, notes = {}) {
  const archivedNote = notes.archived ?? '（已归档）'
  const goneNote = notes.gone ?? '（仓库已删除，链接失效）'

  const bySlug = new Map()
  for (const entry of results) {
    const slug = `${entry.owner}/${entry.repo}`
    const info = { slug, note: null }
    if (entry.state === 'archived') info.note = archivedNote
    else if (entry.state === 'gone') info.note = goneNote
    bySlug.set(slug.toLowerCase(), info)
  }

  const changed = []
  const stripTrailing = (line, note) => {
    // Remove an existing "note" plus the whitespace that led into it.
    const index = line.lastIndexOf(note)
    if (index === -1) return null
    const before = line.slice(0, index).replace(/[\s,;，；]+$/u, '')
    return before + line.slice(index + note.length)
  }

  const lines = markdown.split('\n')
  const rewritten = lines.map((line) => {
    let updated = line
    for (const [, info] of bySlug) {
      const needle = `github.com/${info.slug.toLowerCase()}`
      const position = updated.toLowerCase().indexOf(needle)
      if (position === -1) continue

      // A line can name a repository inside a longer path; only rewrite when the
      // slug is the whole repository segment.
      const tail = updated.slice(position + needle.length)
      if (/^[A-Za-z0-9_.-]/.test(tail)) continue

      const hasArchived = updated.includes(archivedNote)
      const hasGone = updated.includes(goneNote)

      if (info.note === null) {
        // Reachable again: drop a stale archived note, but never resurrect a dead one.
        if (hasArchived) {
          const stripped = stripTrailing(updated, archivedNote)
          if (stripped !== null && stripped !== updated) {
            updated = stripped
            changed.push({ slug: info.slug, action: 'removed' })
          }
        }
        continue
      }

      if (updated.includes(info.note)) continue

      // Replace the other note rather than stacking both.
      let base = updated
      if (hasArchived) {
        const stripped = stripTrailing(base, archivedNote)
        if (stripped !== null) base = stripped
      }
      if (hasGone) {
        const stripped = stripTrailing(base, goneNote)
        if (stripped !== null) base = stripped
      }

      const trimmed = base.replace(/\s+$/u, '')
      const trailing = base.slice(trimmed.length)
      // A line usually ends in a sentence period; the note belongs inside it, not after.
      const period = /[.。]$/u.exec(trimmed)
      const body = period ? trimmed.slice(0, -1) : trimmed
      const end = period ? period[0] : ''
      updated = `${body} ${info.note}${end}${trailing}`
      changed.push({ slug: info.slug, action: 'added' })
    }
    return updated
  })

  return { text: rewritten.join('\n'), changed }
}

