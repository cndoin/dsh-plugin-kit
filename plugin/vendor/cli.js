/** Command line surface: `new` and `doctor`. */

import { resolve, dirname } from 'node:path'
import { checkBundle, findBundles, explainNoBundle } from './doctor.js'
import { parseYaml } from './yaml.js'
import { scaffold, PLUGIN_KINDS } from './scaffold.js'
import { isRemoteSpec, cloneRemote, remoteTargetDir, parseRemoteSpec } from './remote.js'
import { TEMPLATES } from './templates/index.js'
import { applyFixes, FIXABLE } from './fix.js'
import { loadCatalog, suggestServices, sketchFor } from './services.js'
import { detectDshVersion, compareCatalog } from './version.js'
import { checkMarkdownLinks, suggestAnnotations, applyLinkAnnotations } from './links.js'
import { buildBaseline, parseBaseline, diffBaseline } from './baseline.js'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ICONS = { error: '\u2716', warn: '\u26a0', info: '\u2139' }
const COLORS = {
  reset: '\u001b[0m',
  red: '\u001b[31m',
  yellow: '\u001b[33m',
  blue: '\u001b[34m',
  dim: '\u001b[2m',
  green: '\u001b[32m',
}

function paint(text, color, enabled) {
  return enabled ? `${COLORS[color]}${text}${COLORS.reset}` : text
}

function useColor() {
  return process.stdout.isTTY && !process.env.NO_COLOR
}

export function formatReport(result, { color = useColor() } = {}) {
  const lines = []
  // Two bundles in one checkout can share a package name — a published copy under
  // `release/npm` and the source at the root, for example. Printing only the name
  // produced a report that contradicted itself:
  //   ✔ @khglobal/dsh-universe: no problems found
  //   @khglobal/dsh-universe
  //     ✖ bundle/patch-missing  patch file "./cordis.patch.yml" does not exist
  // The directory is what tells them apart, so say it whenever they collide.
  const label = result.name ? (result.nameCollides ? `${result.name} (${result.dir})` : result.name) : result.dir
  if (result.diagnostics.length === 0) {
    lines.push(`${paint('\u2714', 'green', color)} ${label}: no problems found`)
    return lines.join('\n')
  }
  lines.push(label)
  const order = { error: 0, warn: 1, info: 2 }
  const sorted = [...result.diagnostics].sort((a, b) => order[a.severity] - order[b.severity])
  for (const item of sorted) {
    const icon = ICONS[item.severity] ?? '-'
    const tint = item.severity === 'error' ? 'red' : item.severity === 'warn' ? 'yellow' : 'blue'
    lines.push(`  ${paint(icon, tint, color)} ${paint(item.rule, 'dim', color)}  ${item.message}`)
    if (item.hint) lines.push(`      ${paint(item.hint, 'dim', color)}`)
  }
  const parts = []
  if (result.summary.errors) parts.push(`${result.summary.errors} error${result.summary.errors === 1 ? '' : 's'}`)
  if (result.summary.warnings) parts.push(`${result.summary.warnings} warning${result.summary.warnings === 1 ? '' : 's'}`)
  if (result.summary.infos) parts.push(`${result.summary.infos} info`)
  lines.push('')
  lines.push(`  ${parts.join(', ')}`)
  return lines.join('\n')
}

const HELP = `dsh-service-check \u2014 scaffold and validate DeepSeek Harness plugins

Usage
  dsh-service-check new <dir> [--kind host|tool|ui] [--template <name>] [--name <pkg>] [--description <text>] [--force]
  dsh-service-check init [dir]            Which Services does this package probably need?
  dsh-service-check services [query]      Browse the Host Service catalog
  dsh-service-check links <file.md>      Check repository links in a curated list
  dsh-service-check doctor [dir] [--json] [--quiet] [--fix] [--strict]
  dsh-service-check doctor --remote <url>  Check a repository without cloning it
  dsh-service-check templates
  dsh-service-check kinds

Options
  --kind        Plugin kind. ${Object.entries(PLUGIN_KINDS).map(([k, v]) => `${k} (${v.label})`).join('; ')}
  --template    Ready-made bundle. One of: ${Object.keys(TEMPLATES).join(', ')}
  --force       Write into an existing directory
  --fix         Repair the mechanical problems, then report the result
  --json        Print the report as JSON
  --quiet       Only exit non-zero on errors
  --strict      Exit non-zero on warnings too. Use this in CI: a mistyped
                ctx.tools.registr() is a warning, so plain doctor passes a plugin
                that will throw when the line runs.
  -h, --help    Show this text
  -v, --version Print the version

Fixes
${Object.entries(FIXABLE).map(([rule, what]) => `  ${rule.padEnd(22)} ${what}`).join('\n')}

Templates
${Object.entries(TEMPLATES).map(([k, v]) => `  ${k.padEnd(12)} ${v.description}`).join('\n')}
`

function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg.startsWith('--')) {
      const [key, inline] = arg.slice(2).split('=')
      if (inline !== undefined) {
        flags[key] = inline
        continue
      }
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('-')) {
        flags[key] = next
        i += 1
      } else {
        flags[key] = true
      }
    } else if (arg === '-h') {
      flags.help = true
    } else if (arg === '-v') {
      flags.version = true
    } else {
      positional.push(arg)
    }
  }
  return { positional, flags }
}

export async function main(argv) {
  const { positional, flags } = parseArgs(argv)
  const command = positional[0]

  if (flags.help || command === 'help' || (!command && !flags.version)) {
    process.stdout.write(HELP)
    return 0
  }
  if (flags.version || command === '--version') {
    const { readFile } = await import('node:fs/promises')
    const { join, dirname: dir } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const here = dir(fileURLToPath(import.meta.url))
    const pkg = JSON.parse(await readFile(join(here, '..', 'package.json'), 'utf8'))
    process.stdout.write(`${pkg.version}\n`)
    return 0
  }

  if (command === 'kinds') {
    for (const [key, value] of Object.entries(PLUGIN_KINDS)) {
      process.stdout.write(`${key.padEnd(6)} ${value.label}\n`)
    }
    return 0
  }

  if (command === 'templates') {
    for (const [key, value] of Object.entries(TEMPLATES)) {
      process.stdout.write(`${key.padEnd(12)} ${value.description} [kind: ${value.kind}]\n`)
    }
    return 0
  }

  if (command === 'new') {
    const target = positional[1]
    if (!target) {
      process.stderr.write('error: "new" needs a target directory\n')
      return 2
    }
    try {
      const result = await scaffold(target, {
        kind: flags.kind,
        template: flags.template,
        name: flags.name,
        description: flags.description,
        force: Boolean(flags.force),
      })
      const suffix = result.template ? ` from template "${result.template}"` : ''
      process.stdout.write(`Created ${result.name} (${result.kind}) in ${result.dir}${suffix}\n`)
      for (const file of result.written) process.stdout.write(`  ${file}\n`)
      process.stdout.write(`\nNext: dsh-service-check doctor ${target}\n`)
      return 0
    } catch (error) {
      process.stderr.write(`error: ${error.message}\n`)
      return 1
    }
  }

  if (command === 'init') {
    const target = resolve(positional[1] ?? '.')
    const manifestPath = join(target, 'package.json')
    if (!existsSync(manifestPath)) {
      process.stderr.write(
        `No package.json in ${target}.\n` +
          'Use `dsh-service-check new <dir>` to create a bundle, or `init` inside an existing package.\n',
      )
      return 2
    }
    let manifest
    try {
      manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    } catch (error) {
      process.stderr.write(`error: package.json is not valid JSON: ${error.message}\n`)
      return 1
    }

    const catalog = await loadCatalog()
    const suggestions = suggestServices(manifest, catalog)
    const installed = await detectDshVersion()
    const verdict = compareCatalog(installed.version, catalog.dshVersion)

    if (flags.json) {
      process.stdout.write(
        `${JSON.stringify({ manifest: { name: manifest.name, description: manifest.description }, catalog: { dshVersion: catalog.dshVersion, capturedAt: catalog.capturedAt }, installed, verdict, suggestions }, null, 2)}\n`,
      )
      return 0
    }

    process.stdout.write(`${manifest.name ?? '(unnamed package)'} in ${target}\n`)
    process.stdout.write(
      `  catalog: ${catalog.services.length} Host Services captured from DSH ${catalog.dshVersion} on ${catalog.capturedAt}\n`,
    )
    process.stdout.write(
      `  installed: ${installed.version ?? 'unknown'}${installed.source ? ` (from ${installed.source})` : ''}\n`,
    )
    if (verdict.state === 'stale') process.stdout.write(`  ${paint('\u26a0', 'yellow', useColor())} ${verdict.message}\n`)
    process.stdout.write('\n')

    if (suggestions.length === 0) {
      process.stdout.write('No obvious Service matches in the name or description.\n')
      process.stdout.write(`Browse all ${catalog.services.length} with: dsh-service-check services\n`)
      return 0
    }

    process.stdout.write('This package may need:\n')
    for (const suggestion of suggestions) {
      process.stdout.write(`  ${suggestion.key.padEnd(18)} ${suggestion.description}\n`)
      process.stdout.write(`  ${' '.repeat(18)} ${paint(`matched because ${suggestion.reason}`, 'dim', useColor())}\n`)
    }
    process.stdout.write(
      `\nDeclare them:\n  export const inject = [${suggestions.map((s) => `'${s.key}'`).join(', ')}]\n`,
    )

    const sketches = sketchFor(suggestions.map((s) => s.key), catalog)
    if (sketches.length > 0) {
      process.stdout.write('\nSketch for apply:\n')
      for (const sketch of sketches) process.stdout.write(`  ${sketch.snippet}\n`)
    }
    return 0
  }

  if (command === 'services') {
    const catalog = await loadCatalog()
    const query = positional[1]
    const matched = query
      ? catalog.services.filter(
          (s) => s.key.toLowerCase().includes(query.toLowerCase()) || s.description.toLowerCase().includes(query.toLowerCase()),
        )
      : catalog.services

    if (flags.json) {
      process.stdout.write(`${JSON.stringify(matched, null, 2)}\n`)
      return 0
    }
    if (matched.length === 0) {
      process.stderr.write(`No Service matches "${query}".\n`)
      return 1
    }
    process.stdout.write(`${matched.length} of ${catalog.services.length} Host Services (catalog from DSH ${catalog.dshVersion})\n\n`)
    for (const service of matched) {
      process.stdout.write(`${service.key}\n`)
      process.stdout.write(`  ${service.description}\n`)
      if (service.methods?.length) {
        process.stdout.write(`  ${paint(service.methods.join(', '), 'dim', useColor())}\n`)
      }
      process.stdout.write('\n')
    }
    return 0
  }

  if (command === 'links') {
    const target = positional[1]
    if (!target) {
      process.stderr.write('Usage: dsh-service-check links <file.md> [--limit N] [--json]\n')
      return 2
    }
    const source = resolve(target)
    if (!existsSync(source)) {
      process.stderr.write(`No such file: ${source}\n`)
      return 2
    }
    const markdown = await readFile(source, 'utf8')
    const limit = flags.limit ? Number(flags.limit) : undefined
    if (flags.limit && (!Number.isInteger(limit) || limit < 1)) {
      process.stderr.write('--limit must be a positive integer\n')
      return 2
    }

    const started = Date.now()
    const { results, summary } = await checkMarkdownLinks(markdown, {
      limit,
      onProgress: flags.json
        ? undefined
        : (done, total) => {
            if (done % 25 === 0 || done === total) process.stderr.write(`\rchecked ${done}/${total}`)
          },
    })
    if (!flags.json) process.stderr.write('\r')

    if (flags.json) {
      process.stdout.write(`${JSON.stringify({ summary, results }, null, 2)}\n`)
      return summary.gone > 0 ? 1 : 0
    }

    const broken = results.filter((r) => r.state === 'gone')
    const archived = results.filter((r) => r.state === 'archived')
    const unknown = results.filter((r) => r.state === 'unknown')
    const redirected = results.filter((r) => r.detail && r.detail.startsWith('redirects to'))

    process.stdout.write(`${source}\n`)
    process.stdout.write(
      `  ${summary.found} repository link(s), ${summary.checked} checked in ${((Date.now() - started) / 1000).toFixed(1)}s\n\n`,
    )

    if (broken.length) {
      process.stdout.write(`Dead (${broken.length}):\n`)
      for (const r of broken) process.stdout.write(`  ${paint('✖', 'red', useColor())} ${r.owner}/${r.repo}  HTTP ${r.status}\n`)
      process.stdout.write('\n')
    }
    if (archived.length) {
      process.stdout.write(`Archived (${archived.length}):\n`)
      for (const r of archived) process.stdout.write(`  ${paint('!', 'yellow', useColor())} ${r.owner}/${r.repo}\n`)
      process.stdout.write('\n')
    }
    if (redirected.length) {
      process.stdout.write(`Moved (${redirected.length}):\n`)
      for (const r of redirected) process.stdout.write(`  → ${r.owner}/${r.repo}  ${r.detail}\n`)
      process.stdout.write('\n')
    }
    if (unknown.length) {
      process.stdout.write(`Unknown (${unknown.length}) — not counted as broken:\n`)
      for (const r of unknown) process.stdout.write(`  ? ${r.owner}/${r.repo}  ${r.detail ?? ''}\n`)
      process.stdout.write('\n')
    }

    if (broken.length === 0 && archived.length === 0 && redirected.length === 0) {
      process.stdout.write(`${paint('✔', 'green', useColor())} all ${summary.ok} links resolve\n`)
    } else {
      const notes = suggestAnnotations(results)
      process.stdout.write('Suggested annotations:\n')
      for (const note of notes) process.stdout.write(`  ${note.slug}  ${note.note}\n`)
    }

    if (flags.write) {
      const { text, changed } = applyLinkAnnotations(markdown, results)
      if (changed.length === 0) {
        process.stdout.write(`\nNo annotation changes for ${source}\n`)
      } else {
        await writeFile(source, text, 'utf8')
        process.stdout.write(`\nUpdated ${source}:\n`)
        for (const entry of changed) process.stdout.write(`  ${entry.action === 'added' ? '+' : '-'} ${entry.slug}\n`)
      }
    }

    let newlyBroken = broken.length
    if (flags.baseline) {
      const baselinePath = resolve(flags.baseline)
      let stored = null
      if (existsSync(baselinePath)) {
        stored = parseBaseline(await readFile(baselinePath, 'utf8'))
      }
      const { added, stillBroken, fixed } = diffBaseline(results, stored)
      newlyBroken = added.length

      process.stdout.write(`\nCompared with ${baselinePath}:\n`)
      process.stdout.write(`  ${added.length} new, ${stillBroken.length} known, ${fixed.length} fixed\n`)
      for (const entry of added) {
        const slug = `${entry.owner}/${entry.repo}`
        const from = entry.escalatedFrom ? ` (was ${entry.escalatedFrom})` : ''
        process.stdout.write(`  ${paint('+', 'red', useColor())} ${slug}${from}\n`)
      }
      for (const entry of fixed) process.stdout.write(`  ${paint('-', 'green', useColor())} ${entry.slug} resolves again\n`)

      if (flags['update-baseline']) {
        const next = buildBaseline(results, new Date().toISOString())
        await mkdir(dirname(baselinePath), { recursive: true })
        await writeFile(baselinePath, next, 'utf8')
        process.stdout.write(`  wrote ${baselinePath}\n`)
      }
    }

    return (flags.baseline ? newlyBroken : broken.length) > 0 ? 1 : 0
  }

  if (command === 'doctor') {
    // `doctor --remote <url>` checks a repository without a prior clone. The
    // catalogue lists URLs, so this is the form that answers "is that entry
    // actually installable?" without a manual checkout.
    let remote = null
    let target
    if (flags.remote !== undefined) {
      if (flags.remote === true) {
        process.stderr.write('--remote needs a repository URL, e.g. --remote https://github.com/owner/repo\n')
        return 2
      }
      if (!isRemoteSpec(flags.remote)) {
        process.stderr.write(
          `--remote expects an https or git@ repository URL, not ${JSON.stringify(flags.remote)}\n`,
        )
        return 2
      }
      if (flags.fix) {
        // Editing a throwaway clone would discard the change, so refuse rather
        // than report fixes that cannot be kept.
        process.stderr.write('--fix edits files in place and cannot be used with --remote; clone the repository first\n')
        return 2
      }
      try {
        remote = await cloneRemote(flags.remote)
      } catch (error) {
        process.stderr.write(`could not clone ${flags.remote}: ${error.message}\n`)
        return 2
      }
      const { subPath } = parseRemoteSpec(flags.remote)
      target = remoteTargetDir(remote.dir, subPath)
      if (!flags.quiet) {
        process.stderr.write(`Checking ${flags.remote}${subPath ? ` (${subPath || '.'})` : ''}\n`)
      }
    } else {
      target = resolve(positional[1] ?? '.')
    }

    try {
      const bundles = await findBundles(target)
      if (bundles.length === 0) {
        process.stderr.write(`${await explainNoBundle(target)}\n`)
        return 2
      }
      return await runDoctor(bundles, flags)
    } finally {
      if (remote) await remote.cleanup()
    }
  }

/**
 * Report on already-discovered bundles. Shared by the local and --remote paths
 * so both produce identical output and the same exit code.
 *
 * @param {Array<{dir: string, manifest: object}>} bundles - bundles to check.
 * @param {Record<string, unknown>} flags - parsed CLI flags.
 * @returns {Promise<number>} process exit code.
 */
async function runDoctor(bundles, flags) {
    if (flags.fix) {
      const fixes = []
      for (const bundle of bundles) {
        const changed = []
        const skipped = []
        const name = (await checkBundle(bundle.dir, { parseYaml })).name ?? bundle.dir

        // Fixing one problem can reveal the next: adding the locale export only
        // makes meta.detail reachable once the locale exists, for example.
        // Iterate until a pass changes nothing, with a hard stop so a rule that
        // cannot reach a fixed point cannot loop forever.
        let manifest = null
        try {
          manifest = JSON.parse(await readFile(join(bundle.dir, 'package.json'), 'utf8'))
        } catch {
          fixes.push({ name, changed: [], skipped: ['package.json is unreadable'] })
          continue
        }
        for (let pass = 0; pass < 5; pass += 1) {
          const before = await checkBundle(bundle.dir, { parseYaml })
          const result = await applyFixes(bundle.dir, manifest, before.diagnostics)
          if (result.changed.length === 0) {
            skipped.push(...result.skipped)
            break
          }
          changed.push(...result.changed)
          // Reload: applyFixes writes the manifest, so the in-memory copy can be stale.
          manifest = JSON.parse(await readFile(join(bundle.dir, 'package.json'), 'utf8'))
          if (pass === 4) skipped.push('stopped after 5 passes; some problems remain')
        }
        fixes.push({ name, changed: [...new Set(changed)], skipped: [...new Set(skipped)] })
      }
      if (!flags.quiet) {
        for (const fix of fixes) {
          process.stdout.write(`${fix.name}\n`)
          if (fix.changed.length === 0 && fix.skipped.length === 0) {
            process.stdout.write('  nothing to fix\n')
          }
          for (const line of fix.changed) process.stdout.write(`  ${paint('fixed', 'green', useColor())}  ${line}\n`)
          for (const line of fix.skipped) process.stdout.write(`  ${paint('manual', 'yellow', useColor())} ${line}\n`)
          process.stdout.write('\n')
        }
      }
      // Report against the repaired state so the exit code means "is it clean now".
      const after = []
      for (const bundle of bundles) after.push(await checkBundle(bundle.dir, { parseYaml }))
      if (!flags.quiet) {
        process.stdout.write(`${after.map((r) => formatReport(r)).join('\n\n')}\n`)
      }
      if (flags.strict) {
        return after.every((r) => r.ok && r.summary.warnings === 0) ? 0 : 1
      }
      return after.every((r) => r.ok) ? 0 : 1
    }

    const results = []
    for (const bundle of bundles) {
      results.push(await checkBundle(bundle.dir, { parseYaml }))
    }
    // Mark name collisions so the report can tell same-named bundles apart.
    const seen = new Map()
    for (const r of results) {
      if (!r.name) continue
      seen.set(r.name, (seen.get(r.name) ?? 0) + 1)
    }
    for (const r of results) if (r.name && seen.get(r.name) > 1) r.nameCollides = true
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(results, null, 2)}\n`)
    } else if (!flags.quiet) {
      process.stdout.write(`${results.map((r) => formatReport(r)).join('\n\n')}\n`)
    }
    // `ok` means "no errors". A warning does not fail the gate by default, which
    // is the wrong default for the one thing this tool is for: a mistyped
    // `ctx.tools.registr()` is a warning until the line runs, so a CI job using
    // plain `doctor` passes a plugin that will throw. `--strict` is for the case
    // where "it will load" is not good enough.
    if (flags.strict) {
      return results.every((r) => r.ok && r.summary.warnings === 0) ? 0 : 1
    }
    return results.every((r) => r.ok) ? 0 : 1
}


  process.stderr.write(`error: unknown command "${command}"\n\n${HELP}`)
  return 2
}
