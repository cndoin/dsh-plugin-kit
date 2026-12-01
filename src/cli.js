/** Command line surface: `new` and `doctor`. */

import { resolve } from 'node:path'
import { checkBundle, findBundles } from './doctor.js'
import { parseYaml } from './yaml.js'
import { scaffold, PLUGIN_KINDS } from './scaffold.js'
import { TEMPLATES } from './templates/index.js'
import { applyFixes, FIXABLE } from './fix.js'
import { readFile } from 'node:fs/promises'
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
  const label = result.name ?? result.dir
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

const HELP = `dsh-plugin-kit \u2014 scaffold and validate DeepSeek Harness plugins

Usage
  dsh-plugin-kit new <dir> [--kind host|tool|ui] [--template <name>] [--name <pkg>] [--description <text>] [--force]
  dsh-plugin-kit doctor [dir] [--json] [--quiet] [--fix]
  dsh-plugin-kit templates
  dsh-plugin-kit kinds

Options
  --kind        Plugin kind. ${Object.entries(PLUGIN_KINDS).map(([k, v]) => `${k} (${v.label})`).join('; ')}
  --template    Ready-made bundle. One of: ${Object.keys(TEMPLATES).join(', ')}
  --force       Write into an existing directory
  --fix         Repair the mechanical problems, then report the result
  --json        Print the report as JSON
  --quiet       Only exit non-zero on errors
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
      process.stdout.write(`\nNext: npx dsh-plugin-kit doctor ${target}\n`)
      return 0
    } catch (error) {
      process.stderr.write(`error: ${error.message}\n`)
      return 1
    }
  }

  if (command === 'doctor') {
    const target = resolve(positional[1] ?? '.')
    const bundles = await findBundles(target)
    if (bundles.length === 0) {
      process.stderr.write(
        `No DSH bundle found under ${target}.\n` +
          'A bundle is a package whose package.json declares "dsh": { "bundle": { "patch": ... } }.\n',
      )
      return 2
    }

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
      return after.every((r) => r.ok) ? 0 : 1
    }

    const results = []
    for (const bundle of bundles) {
      results.push(await checkBundle(bundle.dir, { parseYaml }))
    }
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(results, null, 2)}\n`)
    } else if (!flags.quiet) {
      process.stdout.write(`${results.map((r) => formatReport(r)).join('\n\n')}\n`)
    }
    return results.every((r) => r.ok) ? 0 : 1
  }

  process.stderr.write(`error: unknown command "${command}"\n\n${HELP}`)
  return 2
}
