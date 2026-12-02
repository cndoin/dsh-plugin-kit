/**
 * Automatic fixes for the subset of diagnostics that can be repaired without
 * guessing at intent.
 *
 * The rule this module follows: touch declarations, never logic. A fix may add
 * a missing manifest field, fill in display metadata, or remove a reference to
 * a file that does not exist. It will not edit a plugin's runtime source,
 * because changing what a plugin does is the author's decision, not a linter's.
 *
 * Every fix reports what it changed so `doctor --fix` can print an honest list
 * and so a second run has nothing left to do.
 */

import { readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label="Plugin icon">
  <rect x="4" y="4" width="56" height="56" rx="14" fill="#1b6fd6"/>
  <path d="M20 34l8 8 16-18" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`

/** Rules this module can repair, and what it does for each. */
export const FIXABLE = {
  'manifest/type': 'adds "type": "module"',
  'meta/locale-export': 'exports ./locale/*.json',
  'meta/locale-en': 'creates locale/en.json',
  'meta/title': 'fills meta.title from the package name',
  'meta/description': 'fills meta.description from the package description',
  'meta/icon': 'exports ./icon and writes a placeholder icon',
  'meta/detail-missing': 'removes a meta.detail that points at a missing file',
  'meta/detail-escape': 'removes a meta.detail that points outside the package',
}

function titleFrom(name) {
  const bare = name.startsWith('@') ? name.split('/')[1] ?? name : name
  return bare.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase())
}

/**
 * Apply the mechanical fixes a bundle needs.
 *
 * @param {string} dir Package directory.
 * @param {object} manifest Parsed package.json.
 * @param {Array<{rule: string}>} diagnostics Current diagnostics for the bundle.
 * @returns {Promise<{changed: string[], skipped: string[]}>} Human-readable fix descriptions.
 */
export async function applyFixes(dir, manifest, diagnostics) {
  const changed = []
  const skipped = []
  const rules = new Set(diagnostics.map((d) => d.rule))

  const manifestPath = join(dir, 'package.json')
  let manifestTouched = false

  // --- manifest: module type ---------------------------------------------
  if (rules.has('manifest/type')) {
    manifest.type = 'module'
    manifestTouched = true
    changed.push('package.json: set "type": "module"')
  }

  // --- manifest: exports for locale and icon ------------------------------
  if (!manifest.exports || typeof manifest.exports === 'string') {
    // Normalising an unconditional string export would change resolution for
    // anyone importing a specific file; leave that decision to the author.
    if (manifest.exports) {
      skipped.push('package.json: exports is a string, so ./locale and ./icon cannot be added automatically')
    } else {
      manifest.exports = {}
    }
  }

  if (manifest.exports && typeof manifest.exports === 'object') {
    const wantLocale = rules.has('meta/locale-export')
    const wantIcon = rules.has('meta/icon')
    if (wantLocale && !manifest.exports['./locale/*.json']) {
      manifest.exports['./locale/*.json'] = './locale/*.json'
      manifestTouched = true
      changed.push('package.json: added exports["./locale/*.json"]')
    }
    if (wantIcon && !manifest.exports['./icon'] && !manifest.icon) {
      const iconPath = join(dir, 'icon.svg')
      if (!existsSync(iconPath)) {
        await writeFile(iconPath, ICON_SVG, 'utf8')
        changed.push('icon.svg: wrote a placeholder icon')
      }
      manifest.exports['./icon'] = './icon.svg'
      manifestTouched = true
      changed.push('package.json: added exports["./icon"]')
    }
  }

  // --- manifest: files array --------------------------------------------
  if (manifestTouched && Array.isArray(manifest.files)) {
    for (const needed of ['locale/*.json', 'icon.svg']) {
      if (!manifest.files.includes(needed)) {
        manifest.files.push(needed)
        changed.push(`package.json: added "${needed}" to files`)
      }
    }
  }

  if (manifestTouched) {
    // Write beside the target and rename, so an interrupted write cannot leave a
    // truncated package.json. The manifest is the one file whose corruption makes
    // a bundle unloadable, and `--fix` is the command most likely to be run
    // against a working tree someone cares about.
    const temp = `${manifestPath}.dsh-service-check.tmp`
    await writeFile(temp, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    await rename(temp, manifestPath)
  }

  // --- locale -------------------------------------------------------------
  const localeDir = join(dir, 'locale')
  const enPath = join(localeDir, 'en.json')
  const needsLocale = rules.has('meta/title') || rules.has('meta/description') ||
    rules.has('meta/detail-missing') || rules.has('meta/detail-escape')

  if (rules.has('meta/locale-en') || needsLocale) {
    if (!existsSync(localeDir)) await mkdir(localeDir, { recursive: true })
    let locale = {}
    if (existsSync(enPath)) {
      try {
        locale = JSON.parse(await readFile(enPath, 'utf8'))
      } catch {
        skipped.push('locale/en.json: not valid JSON, left untouched')
        locale = null
      }
    } else {
      changed.push('locale/en.json: created')
    }
    if (locale) {
      locale.meta = locale.meta && typeof locale.meta === 'object' ? locale.meta : {}
      if (!locale.meta.title) {
        locale.meta.title = titleFrom(manifest.name ?? 'Plugin')
        changed.push(`locale/en.json: set meta.title to "${locale.meta.title}"`)
      }
      if (!locale.meta.description) {
        locale.meta.description = manifest.description ?? `A DeepSeek Harness plugin.`
        changed.push('locale/en.json: set meta.description')
      }
      if (locale.meta.detail) {
        const detailPath = join(dir, locale.meta.detail)
        const escapes = !detailPath.startsWith(dir)
        if (escapes || !existsSync(detailPath)) {
          const removed = locale.meta.detail
          delete locale.meta.detail
          changed.push(`locale/en.json: removed meta.detail "${removed}" (${escapes ? 'outside the package' : 'file missing'})`)
        }
      }
      await writeFile(enPath, `${JSON.stringify(locale, null, 2)}\n`, 'utf8')
    }
  }

  // --- things a linter must not touch ------------------------------------
  if (rules.has('service/inject-missing') || rules.has('service/unknown-method')) {
    skipped.push('index.js: Service usage needs a source edit, so it is left to the author')
  }
  if (rules.has('row/id-duplicate') || rules.has('row/name-shape') || rules.has('bundle/patch-syntax')) {
    skipped.push('cordis.patch.yml: patch problems change which plugins load, so they are left to the author')
  }

  return { changed, skipped }
}
