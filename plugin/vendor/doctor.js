/**
 * Rules that a DSH bundle must satisfy.
 *
 * Each rule returns diagnostics rather than throwing, so one run reports every
 * problem in a package instead of stopping at the first one. Severities follow
 * the usual linter convention: `error` means DSH will not load the bundle,
 * `warn` means it loads but behaves worse than the author expects, `info` is a
 * suggestion.
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { checkServices, inspectParameterShape, inspectToolRegistrations, loadCatalog, resolveEntryModule } from './services.js'
import { detectDshVersion, compareCatalog } from './version.js'

export const SEVERITY = { error: 'error', warn: 'warn', info: 'info' }

/**
 * The file path an `exports` subpath resolves to, whatever shape it is written in.
 *
 * Node allows a subpath to be a string or a conditions object:
 *
 *   "./client": "./lib/client.js"
 *   "./client": { "default": "./lib/client.js" }
 *   "./client": { "types": "./lib/client.d.ts", "default": "./lib/client.js" }
 *
 * Passing the object straight to `join()` throws, which is how this worked
 * before: a valid manifest crashed the check instead of being read.
 *
 * @param {unknown} value - the `exports` value for one subpath.
 * @returns {string|null} A package-relative path, or null when no string is reachable.
 */
function exportTarget(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return null
  // Prefer a runtime condition over a type declaration; `types` is listed first
  // by convention but is not the file that gets loaded.
  const order = ['default', 'import', 'require', 'node', 'browser']
  for (const key of order) {
    if (typeof value[key] === 'string') return value[key]
  }
  for (const [key, nested] of Object.entries(value)) {
    if (key === 'types') continue
    const resolved = exportTarget(nested)
    if (resolved) return resolved
  }
  return null
}


/**
 * Whether a module's source exports a plugin entry point: `apply`, or a default.
 *
 * The Loader accepts either — a row loads a module and uses its `apply` export,
 * or its default export when there is one. Trying to prove that statically is
 * a parse of JavaScript done with regular expressions, and it has been wrong
 * repeatedly:
 *
 *   export default someIdentifier      // bundled output: `x as default`
 *   export default { apply }           // an object default
 *   export {\n  apply,\n ...\n}        // multi-line list
 *   export * from './impl.js'          // re-export
 *
 * Each miss failed a working plugin. The check now looks for `apply` as an
 * export in any position, and treats any `default` export as an entry point,
 * which is what the Loader does. A module with neither is still reported.
 *
 * @param {string} source - the module text.
 * @returns {boolean} true when the module exports `apply` or a default.
 */
function exportsApply(source) {
  // `export default ...` in any form, including `X as default` inside a list.
  if (/\bexport\s+default\b/.test(source)) return true
  if (/\bas\s+default\b/.test(source)) return true
  // `export function apply`, `export const apply =`, `export { apply }`,
  // `export { apply as x }`, across newlines.
  if (/\bexport\s+(async\s+)?(function|const|let|var)\s+apply\b/.test(source)) return true
  if (/\bexport\s*\{[\s\S]*?\bapply\b[\s\S]*?\}/.test(source)) return true
  // Re-exports: the implementation is in another file, which is not read here.
  if (/\bexport\s+\*\s+from\b/.test(source)) return true
  // CommonJS.
  if (/\bmodule\.exports\s*=/.test(source)) return true
  if (/\bexports\.apply\s*=/.test(source)) return true
  return false
}

/**
 * Whether a package-relative path is where a build writes, rather than source.
 *
 * A bundle that compiles before publishing points `exports` at its output, so the
 * file is absent from a git checkout and that is not a defect. Treating every
 * absent file that way hid a misspelled client entry; this narrows the exemption
 * to the directories builds actually use.
 *
 * @param {string} target - a package-relative path.
 * @returns {boolean} true when the path is plausibly generated.
 */
function isLikelyBuildOutput(target) {
  const first = String(target).replace(/^\.\//, '').split('/')[0]
  return ['dist', 'build', 'lib', 'out', 'esm', 'cjs', '.output'].includes(first)
}

/**
 * Is this path excluded by the package's own .gitignore?
 *
 * A name list cannot cover every project's output layout: `Aeroscis/dsh-run-deck`
 * emits `client/client.js` and says so in .gitignore, and `client` is not a
 * directory anyone would hard-code as build output. The package already states
 * which paths it does not commit, so read that instead of guessing.
 *
 * Only the simple forms matter here — a literal path, a bare directory, or a
 * directory with a trailing slash. Negations are ignored, which errs toward
 * treating a path as generated: the cost of that mistake is one missing error,
 * while the cost of the other is a false error on a correct package.
 *
 * @param {string} dir - the package root.
 * @param {string} target - a package-relative path.
 * @returns {boolean} true when .gitignore excludes it.
 */
function isGitignored(dir, target) {
  const relative = String(target).replace(/^\.\//, '')
  let text
  try {
    text = readFileSync(join(dir, '.gitignore'), 'utf8')
  } catch {
    return false
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#') || line.startsWith('!')) continue
    const pattern = line.replace(/^\//, '').replace(/\/$/, '')
    if (pattern === '') continue
    if (relative === pattern) return true
    if (relative.startsWith(`${pattern}/`)) return true
  }
  return false
}

function diagnostic(severity, rule, message, hint) {
  return hint ? { severity, rule, message, hint } : { severity, rule, message }
}

/**
 * Whether an npm `files` list publishes a given package-relative path.
 *
 * npm matches by prefix, so "locale" publishes locale/en.json and "assets/icon.png"
 * publishes exactly that file. Paths outside the list are dropped from the tarball
 * without any warning, which is how an export can exist in the repository and be
 * absent from the installed package.
 *
 * @param {string[]} files - the manifest's `files` entries
 * @param {string} target - a "./"-prefixed or bare package-relative path
 * @returns {boolean}
 */
function coversPath(files, target) {
  const normalize = (value) => value.replace(/^\.\//, '').replace(/\/+$/, '')
  const wanted = normalize(target)
  return files.some((entry) => {
    const rule = normalize(entry)
    return wanted === rule || wanted.startsWith(`${rule}/`)
  })
}

async function readJson(file) {
  const text = await readFile(file, 'utf8')
  return JSON.parse(text)
}

function isInside(parent, child) {
  const rel = resolve(child).slice(resolve(parent).length)
  return resolve(child).startsWith(resolve(parent)) && (rel === '' || rel.startsWith(sep))
}

/**
 * Locate the package roots to inspect.
 *
 * A directory is a bundle when its package.json declares `dsh.bundle`. Walking a
 * repository finds every bundle it contains, which is what a monorepo of plugins
 * needs — including bundles nested inside another bundle, since a package that
 * ships a `plugin/` or `packages/*` sub-bundle is exactly the shape this project
 * itself has.
 *
 * Nesting a bundle inside a bundle used to stop the walk: the search returned at
 * the first hit, so `doctor` on a monorepo root reported only the outer package
 * and a CI gate exited 0 with a broken inner bundle.
 */
export async function findBundles(root, depth = 0, out = []) {
  if (depth > 6) return out
  const manifestPath = join(root, 'package.json')
  if (existsSync(manifestPath)) {
    try {
      const manifest = await readJson(manifestPath)
      if (manifest?.dsh?.bundle) {
        out.push({ dir: root, manifest })
        // Keep descending: a bundle may contain further bundles. Only the
        // dependency and output directories below are pruned.
      }
    } catch {
      // A broken manifest is reported by the rules once the bundle is chosen.
    }
  }
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue
    // `release/`, `publish/` and `npm/` hold a packed copy of the package that is
    // about to be published. Its package.json repeats `dsh.bundle` and `dsh.client`
    // verbatim, but the files are assembled at pack time, so checking it reports
    // missing patches and client entries that the published tarball does have.
    // `khglobal/dsh-universe` was reported in error exactly this way: the source at
    // the root was clean and `release/npm` claimed the same name and failed.
    if (entry.name === 'release' || entry.name === 'publish') continue
    await findBundles(join(root, entry.name), depth + 1, out)
  }
  return out
}

/**
 * Explain why a directory yielded no bundle.
 *
 * "No bundle found" is the least useful thing to tell someone who thinks they
 * wrote one. The most common near miss is declaring `dsh.client` and assuming
 * that makes the package installable; the second is a manifest that will not
 * parse. Both are worth naming.
 *
 * @param {string} root Directory that was scanned.
 * @returns {Promise<string>} A sentence naming the likely cause.
 */
export async function explainNoBundle(root) {
  const manifestPath = join(root, 'package.json')
  if (!existsSync(manifestPath)) {
    return `${root} has no package.json, so it is not a package at all.`
  }
  let manifest
  try {
    manifest = await readJson(manifestPath)
  } catch (error) {
    return `${manifestPath} is not valid JSON (${error.message}), so it cannot be read as a bundle.`
  }
  if (manifest?.dsh?.client && !manifest?.dsh?.bundle) {
    return (
      `${manifestPath} declares dsh.client but not dsh.bundle. ` +
      'dsh.client only adds browser UI to a package; it does not make the package installable. ' +
      'Add "dsh": { "bundle": { "patch": "./cordis.patch.yml" } } and a matching patch file.'
    )
  }
  if (manifest?.dsh && !manifest.dsh.bundle) {
    return `${manifestPath} has a "dsh" field but no "dsh.bundle", so it is not an installable bundle.`
  }
  if (!manifest?.dsh) {
    return (
      `${manifestPath} has no "dsh" field. A bundle declares ` +
      '"dsh": { "bundle": { "patch": "./cordis.patch.yml" } } in its package.json.'
    )
  }
  return `No package under ${root} declares dsh.bundle.`
}

/**
 * Validate one bundle directory.
 *
 * @param {string} dir Absolute path of the package that owns `cordis.patch.yml`.
 * @param {{ parseYaml: (source: string) => unknown }} io
 * @returns {Promise<{dir: string, name: string|null, diagnostics: object[], summary: object}>}
 */
export async function checkBundle(dir, io) {
  const diagnostics = []
  const manifestPath = join(dir, 'package.json')

  let manifest = null
  try {
    manifest = await readJson(manifestPath)
  } catch (error) {
    diagnostics.push(
      diagnostic(
        SEVERITY.error,
        'manifest/read',
        `package.json is missing or not valid JSON: ${error.message}`,
        'A bundle is a package; DSH reads its manifest before anything else.',
      ),
    )
    return finish(dir, null, diagnostics)
  }

  const name = typeof manifest.name === 'string' ? manifest.name : null

  // --- manifest identity -------------------------------------------------
  if (!name) {
    diagnostics.push(
      diagnostic(SEVERITY.error, 'manifest/name', 'package.json has no "name"', 'DSH resolves patch rows by package name.'),
    )
  } else if (!/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/.test(name)) {
    diagnostics.push(
      diagnostic(SEVERITY.warn, 'manifest/name', `name "${name}" is not a conventional package name`, 'Use lowercase words separated by dashes.'),
    )
  }
  if (!manifest.version) {
    diagnostics.push(diagnostic(SEVERITY.error, 'manifest/version', 'package.json has no "version"'))
  }
  // `"type": "module"` is a good default but NOT a requirement. The Cordis loader
  // normalizes every module shape before applying a plugin:
  //   /** Normalize ESM/CJS/default export shapes before applying a plugin. */
  //   unwrapExports(exports) { ... exports.default ?? exports ... }
  // (cordis-plugin-loader). A CommonJS plugin whose export carries `apply` loads
  // fine, so this is a hint at most. It was an error and produced five false
  // positives in a 200-entry sample, including one plugin that is CJS on purpose.
  if (manifest.type !== 'module') {
    diagnostics.push(
      diagnostic(
        SEVERITY.info,
        'manifest/type',
        `package.json does not declare "type": "module"${manifest.type ? ` (it declares "${manifest.type}")` : ''}`,
        'Not required: the Cordis loader normalizes ESM/CJS/default export shapes. ' +
          'ESM is the common choice because the rest of the Host is ESM, but a ' +
          'CommonJS plugin that exports `apply` loads the same way.',
      ),
    )
  }

  // --- bundle declaration ------------------------------------------------
  // `dsh.bundle.patch` is either one file or an ordered list of files:
  //
  //   const declared = typeof bundle.patch === 'string' ? [bundle.patch] : bundle.patch
  //   if (!Array.isArray(declared) || !declared.every(f => typeof f === 'string'))
  //     throw new Error('dsh.bundle.patch must be a file path or a list of file paths')
  //
  // (deepseek-ai/deepseek-harness, packages/boot/app-boot/src/profile.ts, bundlePatchFiles.)
  // Reading only the string form rejected valid bundles and then crashed on them.
  const declaredPatch = manifest?.dsh?.bundle?.patch
  const patchFiles =
    typeof declaredPatch === 'string'
      ? [declaredPatch]
      : Array.isArray(declaredPatch)
        ? declaredPatch.filter((entry) => typeof entry === 'string')
        : []
  // A list with a non-string in it is malformed, not a shorter valid list: the
  // Host throws on it (`declared.every(file => typeof file === 'string')`), so
  // silently dropping the entry would report a bundle as fine that refuses to load.
  const shapeless =
    declaredPatch !== undefined &&
    !(typeof declaredPatch === 'string') &&
    !(Array.isArray(declaredPatch) && declaredPatch.length > 0 && patchFiles.length === declaredPatch.length)

  if (patchFiles.length === 0 || shapeless) {
    diagnostics.push(
      diagnostic(
        SEVERITY.error,
        'bundle/patch',
        shapeless
          ? 'dsh.bundle.patch is neither a file path nor a list of file paths'
          : 'package.json does not declare dsh.bundle.patch',
        'Without it DSH treats the package as an ordinary dependency, not a bundle.',
      ),
    )
  } else if (patchFiles.length > 1) {
    // Not a problem; recorded because it changes how the layer stack composes
    // and is easy to miss when reading the manifest.
    diagnostics.push(
      diagnostic(
        SEVERITY.info,
        'bundle/patch-layers',
        `bundle declares ${patchFiles.length} patch files, applied in order`,
        'A profile stacks every listed file in the order written.',
      ),
    )
  }

  // --- patch contents ----------------------------------------------------
  const rows = []
  for (const patchRel of patchFiles) {
    const patchPath = join(dir, patchRel)
    if (!existsSync(patchPath)) {
      // A declared patch under a build-output directory is generated, not
      // committed: `SuperWheel/dsh-cliworker-now` lists
      // `./lib/build-complete.patch.yml` and gitignores `lib/`. Reporting that as
      // an error says a checkout is broken when it has simply not been built.
      const generated = isLikelyBuildOutput(patchRel)
      diagnostics.push(
        diagnostic(
          generated ? SEVERITY.info : SEVERITY.error,
          generated ? 'bundle/patch-generated' : 'bundle/patch-missing',
          generated
            ? `patch file "${patchRel}" is not in this checkout (it is build output)`
            : `patch file "${patchRel}" does not exist`,
          generated
            ? 'Under a build directory, so it is produced by the package build. ' +
              'Check the packed output instead of the checkout.'
            : undefined,
        ),
      )
    } else {
      let parsed = null
      try {
        parsed = io.parseYaml(await readFile(patchPath, 'utf8'))
      } catch (error) {
        diagnostics.push(
          diagnostic(
            SEVERITY.error,
            'bundle/patch-syntax',
            `patch is not readable YAML: ${error.message}`,
            'The DSH Loader parses this file strictly; a syntax error aborts the whole profile composition.',
          ),
        )
      }
      if (parsed !== null) {
        if (!Array.isArray(parsed)) {
          diagnostics.push(
            diagnostic(
              SEVERITY.error,
              'bundle/patch-shape',
              'patch must be a YAML sequence',
              'Each item is one Loader operation, for example "- insert: [...]".',
            ),
          )
        } else {
          for (const [index, operation] of parsed.entries()) {
            const keys = Object.keys(operation ?? {})
            // A patch entry is one of:
            //   { insert: [...] }                   add rows
            //   { id, ...overrides }                override an existing entry
            //   { id, ..., remove: true }           drop an entry
            //
            // The override form is not single-key. The Host writes exactly
            // `{ id, disabled }` itself and refuses to write anything else:
            //   document.add({ id, disabled: !enabled })
            // (deepseek-ai/deepseek-harness, packages/boot/plugin-manager/src/patch.ts,
            // writePluginEnabled). Demanding one key rejected the file the Host produces.
            const valid = keys.includes('insert') ? keys.length === 1 : keys.includes('id')
            if (!valid) {
              diagnostics.push(
                diagnostic(
                  SEVERITY.warn,
                  'bundle/patch-operation',
                  `operation ${index + 1} has keys [${keys.join(', ')}]; expected { insert }, or { id, ...overrides }, or { id, ..., remove }`,
                ),
              )
            }
            const inserted = operation?.insert
            if (Array.isArray(inserted)) {
              for (const row of inserted) {
                if (!row || typeof row !== 'object') {
                  diagnostics.push(diagnostic(SEVERITY.error, 'bundle/patch-row', `inserted row is not a mapping`))
                  continue
                }
                rows.push(row)
              }
            }
          }
          if (rows.length === 0) {
            diagnostics.push(
              diagnostic(SEVERITY.warn, 'bundle/patch-empty', 'patch inserts no plugin rows', 'The bundle will install but contribute nothing.'),
            )
          }
        }
      }
    }
  }

  // --- rows --------------------------------------------------------------
  const seenIds = new Set()
  for (const row of rows) {
    const id = row.id
    const rowName = row.name
    if (!id) {
      diagnostics.push(diagnostic(SEVERITY.error, 'row/id', 'a patch row has no "id"', 'Row ids are how DSH overrides a plugin later.'))
    } else if (seenIds.has(id)) {
      diagnostics.push(diagnostic(SEVERITY.error, 'row/id-duplicate', `row id "${id}" appears more than once`))
    } else {
      seenIds.add(id)
    }
    if (!rowName) {
      diagnostics.push(diagnostic(SEVERITY.error, 'row/name', `row "${id ?? '(unnamed)'}" has no "name"`))
      continue
    }
    if (rowName === name) {
      // Declared by this package: its entry point must exist and be ESM.
      const target = await resolveEntry(dir, manifest, rowName)
      if (target === null) {
        diagnostics.push(
          diagnostic(
            SEVERITY.error,
            'row/entry',
            `row "${id}" points at this package but no entry module resolves`,
            'Declare "exports" or "main" in package.json.',
          ),
        )
      } else if (target.built) {
        // The entry is a build output, so this checkout has nothing to read.
        // Not a problem, but say so: it explains why the Service checks below
        // are silent, instead of leaving that as an unexplained gap.
        diagnostics.push(
          diagnostic(
            SEVERITY.info,
            'row/entry-built',
            `row "${id}" resolves to ${relative(dir, target.path).split(sep).join('/')}, which is not in this checkout`,
            'The entry is built output — run the package build to check Service usage.',
          ),
        )
      } else if (!target.esm) {
        diagnostics.push(diagnostic(SEVERITY.error, 'row/entry-esm', `${target.path} does not export apply() or a default class`))
      }
    } else if (rowName.startsWith('.')) {
      // The Loader resolves a relative row name against the composition's
      // baseUrl, which is a supported way to point a row at a file inside the
      // bundle itself:
      //
      //   if (name.startsWith("cordis:")) return builtins[...]
      //   else if (name.startsWith(".")) return await import(__rewriteRelativeImportExtension(
      //     new URL(name, this.ctx.baseUrl).href))
      //   -- @deepseek-ai/cordis-plugin-loader, lib/index.js, import()
      //
      // It resolves to a real file when the package ships that file, and to
      // nothing when it does not. Check the file rather than the shape.
      // A relative name under a build directory points at a file the build
      // produces, not one the checkout carries. `cslkkl/dsh-web-annotator` and
      // `SuperWheel/dsh-cliworker-now` both gitignore `lib/` and list it in
      // `files`, so naming `./lib/...` is correct and the file is simply absent
      // until the package is built. Same reasoning as bundle/patch-generated.
      if (!existsSync(join(dir, rowName))) {
        const generated = isLikelyBuildOutput(rowName)
        diagnostics.push(
          diagnostic(
            generated ? SEVERITY.info : SEVERITY.error,
            generated ? 'row/name-generated' : 'row/name-relative',
            generated
              ? `row name "${rowName}" is build output, not present in this checkout`
              : `row name "${rowName}" is relative but no such file is in the package`,
            generated
              ? 'It resolves once the package is built. A checkout without build output is not broken.'
              : 'A relative row name loads from the composition baseUrl, so the file must ship.',
          ),
        )
      }
    } else if (!isBareSpecifier(rowName)) {
      diagnostics.push(
        diagnostic(SEVERITY.error, 'row/name-shape', `row name "${rowName}" is a path, not a package specifier`),
      )
    }
  }

  // --- client half -------------------------------------------------------
  const client = manifest?.dsh?.client
  if (client) {
    if (client.platform !== 'web') {
      diagnostics.push(diagnostic(SEVERITY.error, 'client/platform', 'dsh.client.platform must be "web"'))
    }
    if (!manifest.exports || !manifest.exports['./client']) {
      diagnostics.push(
        diagnostic(
          SEVERITY.error,
          'client/export',
          'dsh.client is declared but exports["./client"] is missing',
          'The Web page loads the client half through that subpath.',
        ),
      )
    } else if (!existsSync(join(dir, exportTarget(manifest.exports['./client'])))) {
      // Same distinction as row/entry: a client half that builds to `lib/` is
      // absent from the checkout and present in the published package. It is
      // only a defect when the subpath points at nothing that will ever exist.
      //
      // "Will never exist" means the path is not a build output — it is not
      // inside a directory a build would produce, and `files` does not publish
      // it either. Reporting every absent client file as info silently accepted
      // a bundle whose client entry was simply misspelled.
      const target = exportTarget(manifest.exports['./client'])
      const buildOutput = isLikelyBuildOutput(target) || isGitignored(dir, target)
      diagnostics.push(
        buildOutput
          ? diagnostic(
              SEVERITY.info,
              'client/file-built',
              `client entry "${target}" is not in this checkout`,
              'The client half is built output — run the package build to check it.',
            )
          : diagnostic(
              SEVERITY.error,
              'client/file',
              `client entry "${target}" does not exist and is not build output`,
              'exports["./client"] must name a file that ships. A build writes to dist/, build/ or lib/.',
            ),
      )
    } else if (rows.length === 0) {
      diagnostics.push(
        diagnostic(SEVERITY.warn, 'client/no-host-row', 'a client half is declared but the patch inserts no row'),
      )
    }
  }

  // --- display metadata --------------------------------------------------
  // Optional, not expected. Every official bundle -- dsh-base, dsh-web-app,
  // dsh-headless -- ships without a locale export, and 24 of 40 community
  // plugins sampled did the same. As a warning this fired on more than half the
  // ecosystem including the Host's own packages, which makes a "warning" the
  // reader learns to scroll past. It matters only for a bundle that ships locale
  // files at all, and that case is reported separately below.
  if (manifest?.dsh?.bundle && !manifest.exports?.['./locale/*.json']) {
    diagnostics.push(
      diagnostic(
        SEVERITY.info,
        'meta/locale-export',
        'no "./locale/*.json" export',
        'Optional. Plugin Manager shows a localized title and description when a bundle exports locale files; without one it falls back to the package name.',
      ),
    )
  } else if (manifest?.dsh?.bundle) {
    const localeDir = join(dir, 'locale')
    const englishPath = join(localeDir, 'en.json')
    if (!existsSync(englishPath)) {
      diagnostics.push(diagnostic(SEVERITY.warn, 'meta/locale-en', 'locale/en.json is missing'))
    } else {
      try {
        const locale = await readJson(englishPath)
        if (!locale?.meta?.title) {
          diagnostics.push(diagnostic(SEVERITY.warn, 'meta/title', 'locale/en.json has no meta.title'))
        }
        if (!locale?.meta?.description) {
          diagnostics.push(diagnostic(SEVERITY.warn, 'meta/description', 'locale/en.json has no meta.description'))
        }
        if (locale?.meta?.detail) {
          const detailPath = join(dir, locale.meta.detail)
          if (!isInside(dir, detailPath)) {
            diagnostics.push(diagnostic(SEVERITY.error, 'meta/detail-escape', 'meta.detail points outside the package'))
          } else if (!existsSync(detailPath)) {
            diagnostics.push(
              diagnostic(
                SEVERITY.error,
                'meta/detail-missing',
                `meta.detail "${locale.meta.detail}" does not exist`,
                'Plugin Manager shows the failure instead of falling back to the README.',
              ),
            )
          } else {
            const info = await stat(detailPath)
            if (info.size > 1024 * 1024) {
              diagnostics.push(diagnostic(SEVERITY.error, 'meta/detail-size', 'meta.detail exceeds the 1 MiB limit'))
            }
          }
        }
      } catch (error) {
        diagnostics.push(diagnostic(SEVERITY.error, 'meta/locale-json', `locale/en.json is not valid JSON: ${error.message}`))
      }
    }
    const iconExport = manifest.exports?.['./icon']
    if (!iconExport && !manifest.icon) {
      diagnostics.push(
        diagnostic(SEVERITY.warn, 'meta/icon', 'no icon is exported', 'Plugin Manager falls back to generic artwork.'),
      )
    } else if (typeof iconExport === 'string') {
      // An export that points at a file which is not there is worse than no
      // export: the manifest advertises artwork that the published tarball will
      // not contain, and the failure only shows up once someone installs it.
      // `files` is checked too, since npm silently drops anything not listed.
      const target = join(dir, iconExport)
      if (!existsSync(target)) {
        diagnostics.push(
          diagnostic(
            SEVERITY.error,
            'meta/icon-missing',
            `exports["./icon"] points at ${iconExport}, which does not exist`,
            'Add the file, or remove the export so Plugin Manager falls back to generic artwork.',
          ),
        )
      } else if (Array.isArray(manifest.files) && !coversPath(manifest.files, iconExport)) {
        diagnostics.push(
          diagnostic(
            SEVERITY.warn,
            'meta/icon-unpublished',
            `exports["./icon"] is ${iconExport}, but "files" does not publish it`,
            `npm drops anything not listed, so an installed copy has no icon. Add ${iconExport} to "files".`,
          ),
        )
      }
    }
  }

  // --- Service usage against the bundled catalog -------------------------
  const entry = resolveEntryModule(dir, manifest)
  if (entry && !entry.built) {
    // Read separately from the checks. Wrapping both in one try turned an
    // internal error into `service/read: could not read the entry module`, which
    // reads like a missing file and is filed at info — a crash disguised as a
    // note. A genuine read failure is reported here; anything thrown by the
    // checks below propagates, so a bug in this tool is never silent.
    let source
    try {
      source = await readFile(entry.path, 'utf8')
    } catch (error) {
      diagnostics.push(
        diagnostic(SEVERITY.info, 'service/read', `could not read the entry module: ${error.message}`),
      )
      source = null
    }
    if (source !== null) {
      let catalog = null
      try {
        catalog = await loadCatalog()
      } catch (error) {
        diagnostics.push(
          diagnostic(SEVERITY.info, 'service/catalog', `Host Service catalog unavailable: ${error.message}`),
        )
      }
      if (catalog) {
        for (const item of checkServices(source, catalog)) diagnostics.push(item)

        // A tool registration without `output` throws at load:
        //   TypeError: tool "<name>" must declare output { schema, render, presentationMeta? }
        // (packages/core/tools/src/entries.ts). Nothing else here would notice,
        // because the module parses and exports apply() perfectly well.
        const tools = inspectToolRegistrations(source)
        if (tools.looksLikeTool && !tools.declaresOutput) {
          diagnostics.push(
            diagnostic(
              SEVERITY.error,
              'tool/output-missing',
              'ctx.tools.register() is called without an output declaration',
              'The Host throws at load: "must declare output { schema, render, presentationMeta? }". ' +
                'execute() returns the canonical value; output.render projects it to content.',
            ),
          )
        }

        // `defineTool({ parameters })` takes a property map, not a document:
        //   parameters: { path: { type: 'string', required: true } }
        // Passing a document throws at load:
        //   JsonSchemaError: parameters.type must be a value schema object
        //
        // A direct `ctx.tools.register({ parameters })` is the opposite: it wants
        // a document, because register() compiles nothing and the request builder
        // forwards `parameters` as `input_schema`. inspectParameterShape only
        // looks at defineTool calls for exactly that reason.
        const params = inspectParameterShape(source)
        if (params.looksLikeTool && params.documentParameters) {
          diagnostics.push(
            diagnostic(
              SEVERITY.error,
              'tool/parameters-shape',
              'defineTool() received a JSON Schema document where it needs a property map',
              'defineTool maps property name to value schema: { name: { type, required?, description } }. ' +
                'It adds type/properties itself, so a document throws "parameters.type must be a value schema object". ' +
                'A direct ctx.tools.register({...}) is the other way round and is not checked here.',
            ),
          )
        }

        // The catalog is a snapshot. Say so when it does not match the release
        // the author is actually running, instead of letting a stale snapshot
        // look authoritative.
        const installed = await detectDshVersion()
        const verdict = compareCatalog(installed.version, catalog.dshVersion)
        if (verdict.state === 'stale') {
          diagnostics.push(
            diagnostic(
              SEVERITY.info,
              'service/catalog-stale',
              verdict.message,
              'Regenerate the catalog with cordis_inspect_query host/Service.listService.',
            ),
          )
        }
      }
    }
  }

  return finish(dir, name, diagnostics)
}

function finish(dir, name, diagnostics) {
  const summary = {
    errors: diagnostics.filter((d) => d.severity === SEVERITY.error).length,
    warnings: diagnostics.filter((d) => d.severity === SEVERITY.warn).length,
    infos: diagnostics.filter((d) => d.severity === SEVERITY.info).length,
  }
  return { dir, name, diagnostics, summary, ok: summary.errors === 0 }
}

function isBareSpecifier(spec) {
  return !spec.startsWith('.') && !spec.startsWith('/') && !/^[a-zA-Z]:[\\/]/.test(spec)
}

async function resolveEntry(dir, manifest, packageName) {
  const candidates = []
  if (typeof manifest.exports === 'string') candidates.push(manifest.exports)
  else if (manifest.exports && typeof manifest.exports === 'object') {
    const root = manifest.exports['.']
    if (typeof root === 'string') candidates.push(root)
    else if (root && typeof root === 'object') {
      // A conditions object usually lists `types` first. It is not the module
      // that loads, so it must not be taken as the entry: a `.d.ts` exports no
      // `apply`, and treating it as the entry fails a healthy plugin.
      const target = exportTarget(root)
      if (target) candidates.push(target)
      for (const value of Object.values(root)) if (typeof value === 'string') candidates.push(value)
    }
  }
  if (typeof manifest.main === 'string') candidates.push(manifest.main)
  // Prefer a runtime file over a type declaration wherever both were collected.
  candidates.sort((a, b) => Number(/\.d\.[cm]?ts$/i.test(a)) - Number(/\.d\.[cm]?ts$/i.test(b)))
  for (const candidate of candidates) {
    const file = join(dir, candidate)
    if (!existsSync(file)) continue
    let source = ''
    try {
      source = await readFile(file, 'utf8')
    } catch {
      continue
    }
    const esm = exportsApply(source)
    return { path: file, esm }
  }
  if (existsSync(join(dir, 'index.js'))) {
    const source = await readFile(join(dir, 'index.js'), 'utf8')
    const esm = exportsApply(source)
    return { path: join(dir, 'index.js'), esm }
  }
  // The manifest names an entry, but nothing is checked in at that path. For a
  // TypeScript package that builds to `lib/` this is the normal state of the
  // repository: the file exists in the published package only. That is not the
  // same as declaring no entry, and must not be an error.
  const runtime = candidates.filter((c) => !/\.d\.[cm]?ts$/i.test(c))
  const chosen = runtime[0] ?? candidates[0]
  if (chosen === undefined) return null
  return { path: join(dir, chosen), built: true, esm: true }
}

export { basename, dirname, exportsApply as exportsApplyForTest }
