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
