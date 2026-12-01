/**
 * Check a plugin's declared dependencies against the Host Service catalog.
 *
 * A bundle declares the Services it needs through `export const inject = [...]`,
 * and reaches them as `ctx.<service>`. Nothing validates those names: a typo, or
 * a Service that was renamed between releases, produces a plugin that loads and
 * then does nothing.
 *
 * The catalog in `catalog/dsh-host-services.json` was captured from a live
 * Harness. It is a snapshot, so a name that is absent is reported as a warning
 * rather than an error: the user may be running a newer release than the
 * snapshot.
 */

import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

let cache = null

/**
 * Load the bundled Host Service catalog.
 *
 * @returns {Promise<{keys: Set<string>, services: Array<{key: string, description: string, methods: string[]}>, capturedAt: string}>}
 */
export async function loadCatalog() {
  if (cache) return cache
  const here = dirname(fileURLToPath(import.meta.url))
  const raw = await readFile(join(here, 'catalog', 'dsh-host-services.json'), 'utf8')
  const parsed = JSON.parse(raw)
  cache = {
    keys: new Set(parsed.services.map((s) => s.key)),
    services: parsed.services,
    capturedAt: parsed.capturedAt,
    platform: parsed.platform,
    dshVersion: parsed.dshVersion ?? null,
  }
  return cache
}

const INJECT_RE = /export\s+const\s+inject\s*=\s*(\[[^\]]*\])/
const CTX_USE_RE = /\bctx\.([A-Za-z_$][\w$]*)/g
const CTX_CALL_RE = /\bctx\.([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*[(<]/g

/** Cordis context members that every plugin has; they are not Host Services. */
const CONTEXT_BUILTINS = new Set([
  'effect', 'on', 'emit', 'bail', 'parallel', 'serial', 'waterfall',
  'logger', 'log', 'scope', 'plugin', 'loader', 'root', 'fiber', 'reflect',
  'get', 'set', 'mixins', 'services', 'intercept', 'extend', 'isolate',
])

/**
 * Extract the Service names a plugin declares and the ones it actually uses.
 *
 * @param {string} source Plugin entry module source.
 */
export function extractServiceUsage(source) {
  const declared = []
  const match = source.match(INJECT_RE)
  if (match) {
    for (const item of match[1].matchAll(/['"`]([^'"`]+)['"`]/g)) declared.push(item[1])
  }
  const used = new Set()
  for (const item of source.matchAll(CTX_USE_RE)) used.add(item[1])
  return { declared, used: [...used].filter((name) => !CONTEXT_BUILTINS.has(name)) }
}

/**
 * Extract `ctx.<service>.<method>` pairs, for checking against the catalog's
 * recorded method names.
 *
 * @param {string} source Plugin entry module source.
 */
export function extractServiceCalls(source) {
  const calls = []
  for (const item of source.matchAll(CTX_CALL_RE)) {
    const [, service, method] = item
    if (CONTEXT_BUILTINS.has(service)) continue
    calls.push({ service, method })
  }
  return calls
}

/**
 * Compare a plugin's Service usage against the catalog.
 *
 * @param {string} source Plugin entry module source.
 * @param {{keys: Set<string>}} catalog Result of {@link loadCatalog}.
 * @returns {Array<{severity: string, rule: string, message: string, hint?: string}>}
 */
export function checkServices(source, catalog) {
  const diagnostics = []
  const { declared, used } = extractServiceUsage(source)

  for (const name of declared) {
    if (!catalog.keys.has(name)) {
      diagnostics.push({
        severity: 'warn',
        rule: 'service/inject-unknown',
        message: `inject declares "${name}", which is not a Host Service in the bundled catalog`,
        hint: 'Either it is a typo, or it was added in a DSH release newer than this catalog snapshot.',
      })
    }
  }

  const declaredSet = new Set(declared)
  for (const name of used) {
    if (declaredSet.has(name)) continue
    if (catalog.keys.has(name)) {
      diagnostics.push({
        severity: 'warn',
        rule: 'service/inject-missing',
        message: `ctx.${name} is used but not listed in inject`,
        hint: `Add export const inject = ['${name}'] so Cordis resolves the dependency before apply runs.`,
      })
    }
  }

  // Method-level check. Only applies to Services the catalog recorded methods
  // for; a Service whose method list is empty carries no claim either way.
  const byKey = new Map(catalog.services.map((s) => [s.key, s]))
  const reported = new Set()
  for (const { service, method } of extractServiceCalls(source)) {
    const entry = byKey.get(service)
    if (!entry || !entry.methods || entry.methods.length === 0) continue
    if (entry.methods.includes(method)) continue
    const key = `${service}.${method}`
    if (reported.has(key)) continue
    reported.add(key)
    // A leading capital usually means a property, not a method call we can judge.
    if (/^[A-Z]/.test(method)) continue
    diagnostics.push({
      severity: 'warn',
      rule: 'service/unknown-method',
      message: `ctx.${service}.${method}() is not a method the catalog records for "${service}"`,
      hint: `Recorded methods: ${entry.methods.slice(0, 8).join(', ')}${entry.methods.length > 8 ? ', …' : ''}. A typo here fails only when the line runs.`,
    })
  }

  return diagnostics
}

/**
 * Locate the entry module a bundle row points at.
 *
 * @param {string} dir Package directory.
 * @param {object} manifest Parsed package.json.
 * @returns {string|null} Absolute path, or null when nothing resolves.
 */
export function resolveEntryModule(dir, manifest) {
  const candidates = []
  const exp = manifest?.exports
  if (typeof exp === 'string') candidates.push(exp)
  else if (exp && typeof exp === 'object') {
    const root = exp['.']
    if (typeof root === 'string') candidates.push(root)
    else if (root && typeof root === 'object') {
      for (const value of Object.values(root)) if (typeof value === 'string') candidates.push(value)
    }
  }
  if (typeof manifest?.main === 'string') candidates.push(manifest.main)
  for (const candidate of candidates) {
    const file = join(dir, candidate)
    if (existsSync(file)) return file
  }
  const fallback = join(dir, 'index.js')
  return existsSync(fallback) ? fallback : null
}

export const __testing = { INJECT_RE, CTX_USE_RE, CTX_CALL_RE, CONTEXT_BUILTINS }
