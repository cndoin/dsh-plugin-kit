/**
 * Baseline storage for the link check.
 *
 * A curated list rots slowly, so the useful question on a pull request is not
 * "how many links are broken" but "which of them did this change break". Without
 * a baseline every run reports the same eight historical dead links and the
 * signal is lost.
 *
 * The baseline records what was already known to be broken. Anything broken that
 * is not in it is new. Anything in it that resolves again is reported as fixed
 * and dropped, so the file shrinks instead of accumulating stale entries.
 */

const VERSION = 1

/**
 * @typedef {object} BaselineEntry
 * @property {string} slug `owner/repo`
 * @property {'gone'|'archived'} state
 * @property {string|null} checkedAt ISO timestamp of the observation
 */

/**
 * @param {import('./links.js').LinkResult[]} results
 * @param {string} checkedAt
 * @returns {string} the serialised baseline
 */
export function buildBaseline(results, checkedAt) {
  const entries = []
  for (const result of results) {
    if (result.state !== 'gone' && result.state !== 'archived') continue
    // Keep the owner's casing: this is a file a human reads and diffs.
    entries.push({ slug: `${result.owner}/${result.repo}`, state: result.state, checkedAt })
  }
  entries.sort((a, b) => a.slug.localeCompare(b.slug))
  return `${JSON.stringify({ version: VERSION, entries }, null, 2)}\n`
}

/**
 * Parse a stored baseline.
 *
 * A malformed baseline is an error rather than an empty baseline. Treating it as
 * empty would silently report every known-bad link as newly broken, which is the
 * loudest possible wrong answer.
 *
 * @param {string} text
 */
export function parseBaseline(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(`baseline is not valid JSON: ${error?.message ?? error}`)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('baseline must be a JSON object')
  }
  if (parsed.version !== VERSION) {
    throw new Error(`baseline version ${JSON.stringify(parsed.version)} is not supported; expected ${VERSION}`)
  }
  if (!Array.isArray(parsed.entries)) throw new Error('baseline is missing an entries array')
  const entries = {}
  for (const raw of parsed.entries) {
    if (raw === null || typeof raw !== 'object') throw new Error('baseline entry must be an object')
    if (typeof raw.slug !== 'string' || raw.slug === '') throw new Error('baseline entry is missing a slug')
    if (raw.state !== 'gone' && raw.state !== 'archived') {
      throw new Error(`baseline entry ${raw.slug} has an unknown state ${JSON.stringify(raw.state)}`)
    }
    entries[raw.slug.toLowerCase()] = { slug: raw.slug, state: raw.state, checkedAt: raw.checkedAt ?? null }
  }
  return entries
}

/**
 * Compare a fresh check against a baseline.
 *
 * @param {import('./links.js').LinkResult[]} results
 * @param {Record<string, {slug: string, state: string}>|null} baseline
 * @returns {{added: Array<object>, stillBroken: Array<object>, fixed: Array<object>}}
 */
export function diffBaseline(results, baseline) {
  const known = baseline ?? {}
  const added = []
  const stillBroken = []
  const seen = new Set()

  for (const result of results) {
    if (result.state !== 'gone' && result.state !== 'archived') continue
    const key = `${result.owner}/${result.repo}`.toLowerCase()
    seen.add(key)
    const previous = known[key]
    if (previous === undefined) {
      added.push(result)
    } else if (previous.state !== result.state) {
      // Archived to gone is a regression, not a new entry: the maintainer already
      // knew the repository was unhealthy, but the link now 404s.
      added.push({ ...result, escalatedFrom: previous.state })
    } else {
      stillBroken.push(result)
    }
  }

  const fixed = []
  for (const [key, entry] of Object.entries(known)) {
    if (!seen.has(key)) fixed.push(entry)
  }
  return { added, stillBroken, fixed }
}
