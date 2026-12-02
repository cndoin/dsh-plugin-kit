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

import { readFile, readdir } from 'node:fs/promises'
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

/**
 * Escape a Service key for use as an object property in generated source.
 * All 109 keys in the current catalog are plain identifiers, but a future one
 * need not be.
 */
function propertyAccess(key) {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`
}

const NOT_PREFIXES = ['dsh', 'deepseek']

/**
 * Suggest which Services a package probably needs, from its name and
 * description. This is a hint generator, not an oracle: the caller prints the
 * candidates and the author decides.
 *
 * @param {{name?: string, description?: string}} manifest
 * @param {{services: Array<{key: string, description: string}>}} catalog
 * @returns {Array<{key: string, description: string, reason: string}>}
 */
export function suggestServices(manifest, catalog) {
  const haystack = `${manifest?.name ?? ''} ${manifest?.description ?? ''}`.toLowerCase()
  const words = new Set(haystack.split(/[^a-z0-9]+/).filter((w) => w.length > 2))
  const suggestions = []

  for (const service of catalog.services) {
    const key = service.key
    const lower = key.toLowerCase()
    let reason = null

    // A direct mention of the Service name is the strongest signal.
    if (words.has(lower)) reason = `the name or description mentions "${lower}"`
    // Multi-word Service keys are camelCase; match the head noun.
    if (!reason) {
      const head = lower.replace(/(tool|tools|manager|controller|service|store|registry|panel|gateway|runtime|engine|provider|probe)$/, '')
      if (head.length > 3 && words.has(head)) reason = `"${head}" appears in the name or description`
    }
    if (reason) suggestions.push({ key, description: service.description, reason })
  }

  return suggestions.sort((a, b) => a.key.localeCompare(b.key))
}

/**
 * Code sketches for the Services a package named. Each entry is a line the
 * author can paste into `apply`, sized to the Service's actual first methods so
 * the sketch compiles against the catalog rather than against a guess.
 *
 * @param {string[]} keys Service keys to sketch.
 * @param {{services: Array<{key: string, methods: string[]}>}} catalog
 * @returns {Array<{service: string, snippet: string}>}
 */
export function sketchFor(keys, catalog) {
  const byKey = new Map(catalog.services.map((s) => [s.key, s]))
  const sketches = []
  for (const key of keys) {
    const service = byKey.get(key)
    if (!service) continue
    const first = (service.methods ?? []).find((m) => /^[a-zA-Z_$][\w$]*$/.test(m))
    const access = `ctx${propertyAccess(key)}`
    if (first) {
      sketches.push({
        service: key,
        snippet: `${access}.${first}(/* … */)  // ${service.description}`,
      })
    } else {
      sketches.push({ service: key, snippet: `${access}  // ${service.description}` })
    }
  }
  return sketches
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
 * Blank out comments while preserving every offset.
 *
 * A JSDoc line that mentions `ctx.tools.register` is not a call, so comments must
 * go before matching. They must go *without shifting the string*: the caller
 * matches against the stripped text and then slices the original, so a shorter
 * result would point at the wrong place. Each removed character is replaced by a
 * space, keeping newlines so line numbers stay correct too.
 *
 * A regular expression cannot do this safely — `//` appears inside string
 * literals such as `'https://…'` — so this walks the source once.
 *
 * @param {string} source - module text.
 * @returns {string} the same length, with comment characters replaced by spaces.
 */
function stripComments(source) {
  const out = [...source]
  let i = 0
  let quote = null
  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]
    if (quote !== null) {
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      i++
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') {
        out[i] = ' '
        i++
      }
      continue
    }
    if (ch === '/' && next === '*') {
      out[i] = ' '
      out[i + 1] = ' '
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] !== '\n' && source[i] !== '\r') out[i] = ' '
        i++
      }
      if (i < source.length) {
        out[i] = ' '
        out[i + 1] = ' '
        i += 2
      }
      continue
    }
    i++
  }
  return out.join('')
}

/**
 * Tool registrations in a source file, and whether each declares `output`.
 *
 * `ctx.tools.register()` validates the definition before doing anything else:
 *
 *   throw new TypeError(`tool "${name}" must declare output { schema, render, presentationMeta? }`)
 *   -- packages/core/tools/src/entries.ts, assertToolDefinition
 *
 * So a tool without one throws at load and the plugin never mounts. That is a
 * hard failure with a clear message, but it only appears on a running Host; a
 * source check can point at the line first.
 *
 * The scan is deliberately shallow and errs toward silence. Three shapes appear
 * in the community plugins that were run through it, none of which this file can
 * judge:
 *
 *   ctx.tools.register({ ...definition, execute })   spread
 *   ctx.tools.register(createTool(deps))             factory
 *   * `ctx.tools.register` definition.               mention in a doc comment
 *
 * All three were reported as missing output before; every one was a false
 * positive on a plugin that declares it.
 *
 * @param {string} source - module text.
 * @returns {{declaresOutput: boolean, looksLikeTool: boolean}} what was found.
 */
export function inspectToolRegistrations(source) {
  // Strip comments first: a JSDoc line mentioning the call is not a call.
  const code = stripComments(source)
  const anchors = [...code.matchAll(/ctx\.tools\.register\s*\(/g)]
  if (anchors.length === 0) return { looksLikeTool: false, declaresOutput: true }

  let allDeclare = true
  for (const anchor of anchors) {
    // Only one shape is judged: a literal passed straight to register().
    //
    //   register({ name, output, execute })        judged
    //
    // Everything else is skipped, because this file cannot tell a factory whose
    // result declares output from one that does not, and guessing produced four
    // false errors on plugins that were correct:
    //
    //   register(def({ ... }))          a compiler wrapper
    //   register(createTool({ deps }))  a factory: this { is the dependency bag
    //   register(prebuiltVariable)      already built
    const rest = code.slice(anchor.index + anchor[0].length)
    if (!/^\s*\{/.test(rest)) continue

    const open = code.indexOf('{', anchor.index + anchor[0].length)
    if (open === -1) continue
    const close = matchBrace(code, open)
    if (close === -1) continue
    const body = code.slice(open, close)

    // A spread means the definition is assembled elsewhere.
    if (/(?:^|[\n{,;])\s*\.\.\./.test(body)) continue
    if (!/(?:^|[\n{,;])\s*output\s*:/.test(body)) allDeclare = false
  }
  return { looksLikeTool: true, declaresOutput: allDeclare }
}

/**
 * Index of the brace that closes the one at `open`, or -1 when unbalanced.
 * @param {string} text - source to scan.
 * @param {number} open - index of an opening brace.
 * @returns {number} the matching close, or -1.
 */
function matchBrace(text, open) {
  if (open === -1) return -1
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/**
 * Tool registrations that pass `parameters` as a JSON Schema document.
 *
 * The Host does not read `parameters` that way. It reads it as a map of property
 * name to value schema, and each property marks itself required:
 *
 *   parameters: { path: { type: 'string', required: true, description } }
 *
 * A document throws:
 *   JsonSchemaError: unsupported JSON schema: parameters.type must be a value
 *   schema object
 *
 * Passing a top-level `type` or `properties` to `parameters` is therefore an
 * error, and it is one that a source read can see plainly.
 *
 * @param {string} source - module text.
 * @returns {{looksLikeTool: boolean, documentParameters: boolean}} what was found.
 */
export function inspectParameterShape(source) {
  // Two entry points accept a tool definition and they disagree on `parameters`:
  //
  //   defineTool({ parameters })          -> a property map; it compiles the map
  //                                          into a JSON Schema and throws on a
  //                                          document ("must be a value schema
  //                                          object")
  //   ctx.tools.register({ parameters })  -> a JSON Schema document; register()
  //                                          compiles nothing and the request
  //                                          builder sends `parameters` straight
  //                                          through as `input_schema`
  //
  // An earlier version of this check treated every registration as the first form
  // and produced false positives on three real plugins that correctly pass a
  // document to register(). Only a literal handed to `defineTool` is checked.
  const code = stripComments(source)
  // A local `function defineTool(options)` that just forwards `parameters` decides
  // nothing statically: the value it forwards comes from the caller. Skipping the
  // whole file is the same rule the tool-registration check follows — a shape that
  // cannot be read is not reported — and it is what stops `dsh-branch-studio` from
  // being reported in error for a document it never builds here.
  if (/\bfunction\s+(?:defineTool|createTool)\s*\(/.test(code)) {
    return { looksLikeTool: false, documentParameters: false }
  }
  const registrations = [...code.matchAll(/(?:defineTool|createTool|defineContentTool)\s*\(\s*\{/g)]
  if (registrations.length === 0) return { looksLikeTool: false, documentParameters: false }
  let documentParameters = false
  for (const match of registrations) {
    const open = code.indexOf('{', match.index)
    let depth = 0
    let end = -1
    for (let i = open; i < code.length; i++) {
      const ch = source[i]
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    if (end === -1) continue
    const body = code.slice(open, end)
    // `parameters: {` followed by a `type:` or `properties:` key at the top level
    // of that literal. A property map names properties, never `type`.
    const paramsAt = body.search(/(?:^|[\n{,;])\s*parameters\s*:\s*\{/)
    if (paramsAt === -1) continue
    const braceAt = body.indexOf('{', paramsAt)
    let d = 0
    let paramsEnd = -1
    for (let i = braceAt; i < body.length; i++) {
      const ch = body[i]
      if (ch === '{') d++
      else if (ch === '}') {
        d--
        if (d === 0) {
          paramsEnd = i
          break
        }
      }
    }
    if (paramsEnd === -1) continue
    const paramsBody = body.slice(braceAt, paramsEnd)
    // Only the TOP level of the parameters literal counts. A property map is
    //   { who: { type: 'string' } }
    // whose keys are property names; a document is
    //   { type: 'object', properties: {...} }
    // whose keys are schema keywords. Measuring depth separates them: scan the
    // literal at depth 1 only.
    let level = 0
    let topLevel = ''
    for (let i = 1; i < paramsBody.length - 1; i++) {
      const ch = paramsBody[i]
      if (ch === '{' || ch === '[') level++
      else if (ch === '}' || ch === ']') level--
      else if (level === 0) topLevel += ch
    }
    if (/(?:^|[\s,;])properties\s*:/.test(topLevel)) documentParameters = true
    // A property may be *named* `type`: `type: { type: 'string', enum: [...] }`.
    // That is a parameter called "type", and its value is an object. A schema
    // document has `type: 'object'`, whose value is a string. Checking the value
    // separates the two; checking only the key reports the plugin in error.
    const typeValue = topLevel.match(/(?:^|[\s,;])type\s*:\s*(['"`])([^'"`]*)\1/)
    if (typeValue && typeValue[2] === 'object') documentParameters = true
  }
  return { looksLikeTool: true, documentParameters }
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
 * Three outcomes, which the caller must keep apart:
 *
 *   - a file: the entry is there
 *   - null: the manifest declares no entry at all — a real defect
 *   - `built: true` with a path: the manifest declares an entry, but the file is
 *     a build output absent from the checkout
 *
 * The third case used to be reported as the second. A TypeScript plugin that
 * builds to `lib/` and gitignores it is correct: `lib/index.js` exists in the
 * published package and never in the repository. Reporting that as "no entry
 * module resolves" is a hard error on healthy code, which is exactly the class
 * of false positive this project exists to avoid.
 *
 * @param {string} dir Package directory.
 * @param {object} manifest Parsed package.json.
 * @returns {{path: string, built?: boolean}|null} The entry, or null when the
 *   manifest declares none.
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
    if (existsSync(file)) return { path: file }
  }
  const fallback = join(dir, 'index.js')
  if (existsSync(fallback)) return { path: fallback }
  // Nothing on disk. If the manifest names an entry that looks like build
  // output, that is a different situation from declaring none, and the caller
  // says so instead of failing the plugin. Prefer a runtime path over a type
  // declaration: `{ types: "./lib/types/index.d.ts", default: "./lib/index.js" }`
  // lists the .d.ts first, and reporting that as "the entry" is misleading.
  const runtime = candidates.filter((c) => !/\.d\.[cm]?ts$/i.test(c))
  const chosen = runtime[0] ?? candidates[0]
  if (chosen === undefined) return null
  return { path: join(dir, chosen), built: true }
}

export const __testing = { INJECT_RE, CTX_USE_RE, CTX_CALL_RE, CONTEXT_BUILTINS, propertyAccess }
